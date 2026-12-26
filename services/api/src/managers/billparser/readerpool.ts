/**
 * The bill reader's worker thread (PHOTO-1). Reading a picture — decode, text detection,
 * recognition of every line, the rasterising of a scanned PDF — is seconds to a minute of
 * synchronous WASM. On the main thread the whole api answered nothing for that time (on
 * the NAS a request waited 60 s and came back 504; the Telegram poller reads in the same
 * process). So the readers of ocr.ts run in ONE long-lived worker, started at the first
 * reading (the models load once, inside it), given one reading at a time in the order
 * they arrive.
 *
 * The main thread reads only where no worker can run at all: when the FIRST worker of the
 * process cannot start, every reading of the process is done in place, as before this
 * change (one session, on the main thread). Once a worker has been ready, the main thread
 * never reads: a second reading session beside a worker's would double the reader's memory
 * (some 300 MB each) in a container with a fixed limit, and a reading in place freezes
 * the app. A reading the worker cannot finish then:
 *   - the worker stopped during it: it is given ONCE to a new worker; if that one stops
 *     too, or cannot start, the reading fails;
 *   - the worker did not answer within the limit: it is ended and the reading fails (a
 *     picture that wedged one worker would wedge the next);
 * and a failed reading rejects as today's does when the reader gives up (a plain Error,
 * no Greek of its own), so every door says what it says today. An ended worker's exit is
 * awaited before anything else reads, so two readers do not run at the same time; but for
 * at most EXIT_LIMIT_MS: a worker that never exits must not stop every later reading
 * until a restart, so after that the pool goes on with a new worker, and two readers exist
 * for as long as the old one lingers (accepted: the alternative is that nothing is read
 * again). An error
 * the reader throws (a corrupt file, a picture too large) is not the worker's failure: it
 * is thrown to the caller as the reader threw it.
 */
import { logger, ServiceError } from '@microrealestate/common';
import { pathToFileURL } from 'url';
import { Worker, workerData } from 'worker_threads';
import { createRequire } from 'module';

export type ReaderOp =
  | 'ocrImage'
  | 'ocrImageWithBoxes'
  | 'recropAndOcr'
  | 'rasterizePdfToImages';

const READER_MARK = 'mreBillReader';
// Inside the reader's own worker a reader is done in place, never handed on.
const IN_READER = Boolean(workerData && workerData[READER_MARK]);

// One call of ocr.ts is one picture (or one page of a scanned PDF); an honest reading on
// the NAS takes about a minute. What each timer can do: this one runs on the MAIN thread
// and ends the worker (Worker.terminate stops its JavaScript and WASM at their next check;
// a native call in progress delays the exit until it returns, and the next reading waits
// for that exit, at most EXIT_LIMIT_MS). The reader's own 120 s timer (ocr.ts, OCR_RECOGNIZE_TIMEOUT_MS) runs on
// the worker's thread, so it cannot fire while a recognition runs: it only answers once
// the thread is free again. Against the gateway's 300 s for a picture of the window: a start
// takes half a second (60 s is its limit) and an exit a fraction of one (30 s is its limit),
// so a reading given up on answers after some 212 s; only with both at their limits would
// the three add up to the 300. A reading given once to a new worker starts its 210 s anew:
// stopped late and then not answered, it outlasts the gateway (the window then shows the
// gateway's error; the bot's reading is not behind the gateway).
const READ_LIMIT_MS = 210_000;
// Starting is loading the reader's modules (the models load at the first reading): half a
// second compiled, seconds when TypeScript is compiled on the fly.
const START_LIMIT_MS = 60_000;
// An ended worker exits within milliseconds unless a native call holds it (until the call
// returns); past this, it is taken as gone.
const EXIT_LIMIT_MS = 30_000;

const settings: {
  entry?: string;
  readMs: number;
  startMs: number;
  exitMs: number;
} = {
  readMs: READ_LIMIT_MS,
  startMs: START_LIMIT_MS,
  exitMs: EXIT_LIMIT_MS
};
let current: Worker | null = null;
let ready: Promise<Worker> | null = null;
// A worker has been ready in this process: from then on the main thread never reads.
let everReady = false;
// The first worker of the process could not start: every reading is done in place.
let inPlace = false;
let busy = false;
let chain: Promise<unknown> = Promise.resolve();
let seq = 0;
const counts = { inWorker: 0, inline: 0, starts: 0, retried: 0, failed: 0 };
const exitOf = new WeakMap<Worker, Promise<void>>();
const stoppedOnPurpose = new WeakSet<Worker>();
const logged = new Set<string>();

function logOnce(cause: string, text: string) {
  if (logged.has(cause)) return;
  logged.add(cause);
  logger.warn(`bill reader: ${text}`);
}

/**
 * Do one reading in the worker (or, when the first worker could not start, in place with
 * `inline`). Readings are queued here, one at a time: the worker is never given a second
 * before the first is answered, retried or failed.
 */
export function readOffThread<T>(
  op: ReaderOp,
  args: unknown[],
  inline: () => Promise<T>
): Promise<T> {
  if (IN_READER) return inline();
  const run = chain.then(() => readOne(op, args, inline));
  chain = run.catch(() => undefined);
  return run;
}

async function readOne<T>(
  op: ReaderOp,
  args: unknown[],
  inline: () => Promise<T>
): Promise<T> {
  if (inPlace) {
    counts.inline++;
    return inline();
  }
  for (let attempt = 1; ; attempt++) {
    let worker: Worker;
    try {
      worker = await startedWorker();
    } catch (err: any) {
      if (!everReady) {
        inPlace = true;
        logger.warn(
          `bill reader: the worker did not start (${err?.message || err}); every reading of this process is done on the main thread`
        );
        counts.inline++;
        return inline();
      }
      throw failed(
        'start',
        `the reader's worker did not start (${err?.message || err})`
      );
    }
    const answer = await ask(worker, op, args);
    if ('lost' in answer) {
      if (answer.lost === 'stopped' && attempt === 1) {
        if (!answer.onPurpose) {
          logOnce(
            'stopped',
            `${answer.text}; the reading is given to a new worker`
          );
        }
        counts.retried++;
        continue;
      }
      throw failed(answer.lost, answer.text);
    }
    counts.inWorker++;
    if (answer.ok) return fromMessage(answer.value) as T;
    throw errorFromMessage(answer.error);
  }
}

// A reading the worker could not finish rejects as today's reading does when the reader
// gives up on a recognition: a plain Error with an English line, which every door turns
// into its own Greek (the window «Μη αναγνώσιμο», the bot's «Η ανάλυση απέτυχε απρόσμενα»).
function failed(cause: string, text: string): Error {
  counts.failed++;
  logOnce(`failed-${cause}`, `${text}; the reading failed`);
  return new Error(`OCR reading failed: ${text}`);
}

type Answer =
  | { ok: true; value: unknown }
  | { ok: false; error: MessageError }
  | { lost: 'stopped' | 'silent' | 'send'; text: string; onPurpose?: boolean };

function ask(worker: Worker, op: ReaderOp, args: unknown[]): Promise<Answer> {
  return new Promise((resolve) => {
    const id = ++seq;
    const limit = settings.readMs;
    let settled = false;
    const done = (answer: Answer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.off('message', onMessage);
      worker.off('exit', onExit);
      busy = false;
      // Idle, the worker must not keep the process alive (a script, jest, the shutdown).
      worker.unref();
      resolve(answer);
    };
    const onMessage = (m: any) => {
      if (m && m.id === id)
        done(
          m.ok ? { ok: true, value: m.value } : { ok: false, error: m.error }
        );
    };
    const onExit = (code: number) => {
      done({
        lost: 'stopped',
        onPurpose: stoppedOnPurpose.has(worker),
        text: `the reader's worker stopped during a reading (exit code ${code})`
      });
    };
    const timer = setTimeout(() => {
      settled = true; // nothing but the exit settles it now
      worker.off('message', onMessage);
      worker.off('exit', onExit);
      // Ended, and its exit awaited before the reading fails (and so before the next).
      void endWorker(worker).then(() => {
        busy = false;
        resolve({
          lost: 'silent',
          text: `the reader's worker did not answer within ${limit} ms and was ended`
        });
      });
    }, limit);
    timer.unref();
    worker.on('message', onMessage);
    worker.once('exit', onExit);
    busy = true;
    // While a reading is on its way, the process waits for its answer.
    worker.ref();
    if (worker.threadId === -1) {
      // It stopped between two readings and its exit is not told yet: wait for it.
      void exitOf.get(worker)?.then(() => onExit(-1));
      return;
    }
    try {
      const { values, transfer } = toMessage(args);
      worker.postMessage({ id, op, args: values }, transfer);
    } catch (err: any) {
      done({
        lost: 'send',
        text: `a reading could not be sent to the reader's worker (${err?.name})`
      });
    }
  });
}

/** Ends a worker and answers when it has exited, or after EXIT_LIMIT_MS if it does not. */
function endWorker(worker: Worker): Promise<void> {
  forget(worker);
  void worker.terminate();
  const exited = exitOf.get(worker) ?? Promise.resolve();
  const limit = settings.exitMs;
  let timer: NodeJS.Timeout | undefined;
  const lingers = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      logger.error(
        `bill reader: an ended worker did not exit within ${Math.round(limit / 1000)} s; reading goes on with a new worker`
      );
      resolve();
    }, limit);
    timer.unref();
  });
  return Promise.race([exited, lingers]).finally(() => clearTimeout(timer));
}

function startedWorker(): Promise<Worker> {
  if (ready) return ready;
  const started = Date.now();
  logger.debug('bill reader: a worker is starting');
  const worker = spawn();
  counts.starts++;
  current = worker;
  exitOf.set(worker, new Promise((r) => worker.once('exit', () => r())));
  // A worker's 'error' with no listener would be thrown on the main thread.
  worker.on('error', () => undefined);
  worker.on('exit', () => forget(worker));
  ready = new Promise<Worker>((resolve, reject) => {
    let failedToStart = false;
    const fail = (why: string) => {
      if (failedToStart) return;
      failedToStart = true;
      clearTimeout(timer);
      worker.off('message', onReady);
      // Its exit is awaited before the reading goes on (in place, or failed).
      void endWorker(worker).then(() => reject(new Error(why)));
    };
    const onReady = (m: any) => {
      if (m?.ready) {
        clearTimeout(timer);
        worker.off('message', onReady);
        worker.off('error', onError);
        worker.off('exit', onExit);
        everReady = true;
        logger.info(
          `bill reader: worker thread ${worker.threadId} ready in ${Date.now() - started} ms`
        );
        resolve(worker);
      } else if (m?.startError) {
        fail(String(m.startError));
      }
    };
    const onError = (err: any) => fail(err?.code || err?.name || 'error');
    const onExit = (code: number) => fail(`exit code ${code}`);
    const timer = setTimeout(
      () => fail(`no answer within ${Math.round(settings.startMs / 1000)} s`),
      settings.startMs
    );
    worker.on('message', onReady);
    worker.once('error', onError);
    worker.once('exit', onExit);
  });
  return ready;
}

function forget(worker: Worker) {
  if (current === worker) {
    current = null;
    ready = null;
  }
}

function spawn(): Worker {
  const options = { workerData: { [READER_MARK]: true } };
  const own = new URL(
    import.meta.url.endsWith('.ts') ? './readerworker.ts' : './readerworker.js',
    import.meta.url
  );
  const entry = settings.entry ? pathToFileURL(settings.entry) : own;
  if (!entry.pathname.endsWith('.ts')) return new Worker(entry, options);
  // TypeScript run directly (the lab's sandbox under tsx, and jest): a worker starts with no
  // TypeScript loader — tsx 3 registers its hooks on the main thread only — so it registers
  // tsx's hooks itself before loading the reader. The compiled image runs readerworker.js.
  const tsx = pathToFileURL(
    createRequire(import.meta.url).resolve('tsx/esm')
  ).href;
  const code = `
    const { register } = require('node:module');
    const { MessageChannel, parentPort } = require('node:worker_threads');
    const { port1, port2 } = new MessageChannel();
    port1.unref();
    register(${JSON.stringify(tsx)}, { data: { port: port2 }, transferList: [port2] });
    import(${JSON.stringify(entry.href)}).catch((e) =>
      parentPort.postMessage({ startError: (e && (e.code || e.name)) || 'error' })
    );`;
  return new Worker(code, { ...options, eval: true });
}

/**
 * Ends the worker (the tests; the api's shutdown ends it with the process). A reading on
 * its way is given once to a new worker, as for any worker that stops.
 */
export async function stopReader(): Promise<void> {
  const worker = current;
  if (!worker) return;
  stoppedOnPurpose.add(worker);
  await endWorker(worker);
}

/** For the tests: the worker now, whether a reading is on its way, the counts. */
export function readerStatus() {
  return { worker: current, busy, inPlace, ...counts };
}

/**
 * For the tests: the next worker's file and limits (none: the reader's own), and unless
 * `fresh: false` the process taken as new (no worker ready yet, not in place, logs anew).
 */
export function configureReaderForTest(
  o: {
    entry?: string;
    readMs?: number;
    startMs?: number;
    exitMs?: number;
    fresh?: boolean;
  } = {}
): void {
  settings.entry = o.entry;
  settings.readMs = o.readMs ?? READ_LIMIT_MS;
  settings.startMs = o.startMs ?? START_LIMIT_MS;
  settings.exitMs = o.exitMs ?? EXIT_LIMIT_MS;
  if (o.fresh !== false) {
    // A worker still alive is this «process»'s ready worker; none: nothing was ready yet.
    everReady = current !== null;
    inPlace = false;
    logged.clear();
  }
}

// Across the thread a Buffer arrives as a plain Uint8Array: it is made a Buffer again on
// each side. An argument is copied into its own memory and that memory moved (a Buffer can
// be a window on a larger shared pool, which must neither be copied whole nor taken away).
export function toMessage(args: unknown[]): {
  values: unknown[];
  transfer: ArrayBuffer[];
} {
  const transfer: ArrayBuffer[] = [];
  const values = args.map((a) => {
    if (!(a instanceof Uint8Array)) return a;
    const copy = new Uint8Array(a);
    transfer.push(copy.buffer);
    return copy;
  });
  return { values, transfer };
}

export function fromMessage(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(fromMessage);
  if (v instanceof Uint8Array && !Buffer.isBuffer(v)) {
    return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
  }
  return v;
}

export interface MessageError {
  message: string;
  name?: string;
  stack?: string;
  serviceError: boolean;
  props: Record<string, unknown>;
}

// An error crosses as its message, its kind and its own plain fields (a refusal's
// statusCode and `el`), and is thrown on the main thread as the same kind of error.
export function errorForMessage(err: any): MessageError {
  const props: Record<string, unknown> = {};
  if (err && typeof err === 'object') {
    for (const [k, v] of Object.entries(err)) {
      if (v === null || ['string', 'number', 'boolean'].includes(typeof v))
        props[k] = v;
    }
  }
  return {
    message: err instanceof Error ? err.message : String(err),
    name: err?.name,
    stack: err?.stack,
    serviceError: err instanceof ServiceError,
    props
  };
}

const STANDARD_ERRORS = [
  'TypeError',
  'RangeError',
  'SyntaxError',
  'ReferenceError'
];

function errorFromMessage(e: MessageError): Error {
  const Kind: ErrorConstructor =
    (e.name &&
      STANDARD_ERRORS.includes(e.name) &&
      (globalThis as any)[e.name]) ||
    Error;
  const err: any = e.serviceError
    ? new ServiceError(e.message, Number(e.props.statusCode))
    : new Kind(e.message);
  Object.assign(err, e.props);
  if (e.name && !e.serviceError) err.name = e.name;
  if (e.stack) err.stack = e.stack;
  return err;
}
