/* eslint-env node, jest */
/**
 * PHOTO-1. Reading a picture of a bill is seconds to a minute of synchronous work; on the
 * api's main thread the whole app answered nothing for that time (on the NAS a request
 * waited 60 s and came back 504). The readers of billparser/ocr.ts now run in ONE
 * long-lived worker thread, one reading at a time. The main thread reads only when the
 * FIRST worker of the process cannot start; once a worker has been ready, a reading it
 * cannot finish is given once to a new worker, or fails as a failed reading does today.
 *
 * The REAL reader on small invented pictures (drawn here from SVG text: invented names and
 * round figures only). `readersHere` is the reader run in place, on the main thread of the
 * test: what every caller got before this change, so «the same answer» is compared with it.
 * Stand-in workers (files written to a temporary folder) play a worker that never answers,
 * dies, never gets ready, or counts how many readings it is given at once.
 */
import { jest } from '@jest/globals';
import { spawn } from 'child_process';
import fs from 'fs';
import { createRequire } from 'module';
import os from 'os';
import path from 'path';
import sharp from 'sharp';
import { fileURLToPath, pathToFileURL } from 'url';

const { logger, ServiceError } = await import('@microrealestate/common');
const ocr = await import('../managers/billparser/ocr.js');
const { parseBillPdf } = await import('../managers/billparser/index.js');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OCR_TS = path.resolve(HERE, '../managers/billparser/ocr.ts');
const API_DIR = path.resolve(HERE, '../..');
const pool = () => import('../managers/billparser/readerpool.js');

const LINES = [
  'ΔΟΚΙΜΗ ΑΛΦΑ',
  'ΟΔΟΣ ΑΛΦΑ 1, 10000 ΑΘΗΝΑ',
  'ΑΡΙΘΜΟΣ ΠΑΡΟΧΗΣ 999000001',
  'ΠΟΣΟ ΠΛΗΡΩΜΗΣ 100,00',
  'ΕΞΟΦΛΗΣΗ ΕΩΣ 20/12/2026',
  'ΠΕΡΙΟΔΟΣ 01/11/2026 - 30/11/2026',
  'ΠΑΓΙΟ 50,00 ΚΑΤΑΝΑΛΩΣΗ 30,00 ΦΠΑ 20,00'
];

/** An invented page: `n` lines of the text above, black on white. */
async function picture(n, { width = 900, size = 26, format = 'png' } = {}) {
  const step = Math.round(size * 1.8);
  const height = step * (n + 1);
  const rows = Array.from({ length: n }, (_, i) => {
    const text = `${LINES[i % LINES.length]}${i >= LINES.length ? ` ${i}` : ''}`;
    return `<text x="24" y="${step * (i + 1)}" font-family="Arial" font-size="${size}" fill="#000">${text}</text>`;
  }).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#fff"/>${rows}</svg>`;
  const img = sharp(Buffer.from(svg)).flatten({ background: '#fff' });
  return format === 'jpeg'
    ? img.jpeg({ quality: 90 }).toBuffer()
    : img.png().toBuffer();
}

/** A one-page PDF with no text layer: the JPEG as the whole page (a scanner's export). */
function scannedPdf(jpeg, widthPx, heightPx) {
  const w = widthPx / 2;
  const h = heightPx / 2;
  const content = Buffer.from(`q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`);
  const objects = [
    Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'),
    Buffer.from('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'),
    Buffer.from(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`
    ),
    Buffer.concat([
      Buffer.from(
        `<< /Type /XObject /Subtype /Image /Width ${widthPx} /Height ${heightPx} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`
      ),
      jpeg,
      Buffer.from('\nendstream')
    ]),
    Buffer.concat([
      Buffer.from(`<< /Length ${content.length} >>\nstream\n`),
      content,
      Buffer.from('\nendstream')
    ])
  ];
  const parts = [Buffer.from('%PDF-1.4\n')];
  const offsets = [];
  let at = parts[0].length;
  objects.forEach((body, i) => {
    const obj = Buffer.concat([
      Buffer.from(`${i + 1} 0 obj\n`),
      body,
      Buffer.from('\nendobj\n')
    ]);
    offsets.push(at);
    parts.push(obj);
    at += obj.length;
  });
  const xref = [
    'xref',
    `0 ${objects.length + 1}`,
    '0000000000 65535 f ',
    ...offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n `),
    'trailer',
    `<< /Size ${objects.length + 1} /Root 1 0 R >>`,
    'startxref',
    String(at),
    '%%EOF'
  ].join('\n');
  parts.push(Buffer.from(xref + '\n'));
  return Buffer.concat(parts);
}

/** What a reading threw, as the caller sees it. */
async function failure(promise) {
  try {
    await promise;
  } catch (err) {
    return {
      class: err?.constructor?.name,
      isServiceError: err instanceof ServiceError,
      message: err?.message,
      statusCode: err?.statusCode,
      el: err?.el
    };
  }
  return 'no error';
}

/** The longest a 25 ms timer of the main thread was late while `fn` ran, and how long it ran. */
async function lateness(fn) {
  let late = 0;
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    late = Math.max(late, now - last - 25);
    last = now;
  }, 25);
  const t0 = performance.now();
  const value = await fn();
  const ms = performance.now() - t0;
  // One more tick: a main thread blocked to the very end shows its lateness only here.
  await new Promise((r) => setTimeout(r, 60));
  clearInterval(timer);
  return { late, ms, value };
}

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'readerWorker-'));
/** A stand-in worker file: `body` runs inside it, with `parentPort` in scope. */
function fakeWorker(name, body) {
  const file = path.join(TMP, `${name}.mjs`);
  fs.writeFileSync(
    file,
    `import { parentPort } from 'worker_threads';\n${body}\n`
  );
  return file;
}
const NEVER_ANSWERS = fakeWorker(
  'never-answers',
  "parentPort.postMessage({ ready: true }); parentPort.on('message', () => {});"
);
const DIES_ON_A_READING = fakeWorker(
  'dies',
  `parentPort.postMessage({ ready: true });
   parentPort.on('message', () => setImmediate(() => { throw new Error('a stand-in worker dies'); }));`
);
// Dies on its first reading (it leaves a mark), answers in the worker that replaces it.
const DIES_ONCE = fakeWorker(
  'dies-once',
  `import fs from 'fs';
   const mark = ${JSON.stringify(path.join(TMP, 'died-once'))};
   parentPort.postMessage({ ready: true });
   parentPort.on('message', ({ id }) => {
     if (!fs.existsSync(mark)) { fs.writeFileSync(mark, ''); setImmediate(() => { throw new Error('dies once'); }); }
     else parentPort.postMessage({ id, ok: true, value: 'read by the new worker' });
   });`
);
// Blocked in a native call (a child process) and never answers: Worker.terminate cannot
// stop it before that call returns, so its exit comes about 3 s after it is ended.
const STUBBORN = fakeWorker(
  'stubborn',
  `import { execFileSync } from 'child_process';
   parentPort.postMessage({ ready: true });
   parentPort.on('message', () => { execFileSync('/bin/sleep', ['3']); });`
);
// The same, held for 8 s: an ended worker whose exit does not come within the (shortened) limit.
const LINGERS = fakeWorker(
  'lingers',
  `import { execFileSync } from 'child_process';
   parentPort.postMessage({ ready: true });
   parentPort.on('message', () => { execFileSync('/bin/sleep', ['8']); });`
);
const NEVER_READY = fakeWorker('never-ready', 'setInterval(() => {}, 1000);');
// Answers after 150 ms with how many readings it held at that moment and its own count.
const COUNTS = fakeWorker(
  'counts',
  `let active = 0, most = 0, n = 0;
   parentPort.postMessage({ ready: true });
   parentPort.on('message', ({ id }) => {
     active++; most = Math.max(most, active); const order = ++n;
     setTimeout(() => { active--; parentPort.postMessage({ id, ok: true, value: { most, order } }); }, 150);
   });`
);
const MISSING = path.join(TMP, 'no-such-worker.mjs');

const warnings = () => warn.mock.calls.map((c) => String(c[0]));
let warn;
let pics;

beforeAll(async () => {
  pics = {
    small: await picture(4),
    page: await picture(12),
    long: await picture(30),
    jpeg: await picture(10, { format: 'jpeg' })
  };
  const meta = await sharp(pics.jpeg).metadata();
  pics.scanned = scannedPdf(pics.jpeg, meta.width, meta.height);
}, 60000);

beforeEach(async () => {
  warn = jest.spyOn(logger, 'warn');
  (await pool()).configureReaderForTest();
});

afterEach(() => warn.mockRestore());

afterAll(async () => {
  (await pool()).configureReaderForTest();
  await (await pool()).stopReader();
  fs.rmSync(TMP, { recursive: true, force: true });
});

describe('PHOTO-1: one worker reads, the main thread stays free', () => {
  it('a reading asked while the worker is starting, and one behind it: both answered, by one new worker', async () => {
    const { stopReader, readerStatus } = await pool();
    await stopReader();
    expect(readerStatus().worker).toBeNull();
    const before = readerStatus();
    const [a, b] = await Promise.all([
      ocr.ocrImage(pics.small),
      ocr.ocrImage(pics.page)
    ]);
    expect(a).toBe(await ocr.readersHere.ocrImage(pics.small));
    expect(b).toBe(await ocr.readersHere.ocrImage(pics.page));
    expect(a).toContain('ΔΟΚΙΜΗ ΑΛΦΑ');
    const after = readerStatus();
    expect(after.inWorker - before.inWorker).toBe(2);
    expect(after.inline - before.inline).toBe(0);
    expect(after.worker).not.toBeNull();
    expect(warnings()).toEqual([]);
  }, 180000);

  it('the main thread is never late by a second while a picture is read (it is, by the whole reading, when read in place)', async () => {
    await ocr.ocrImage(pics.small); // the worker and its models are up
    const inWorker = await lateness(() => ocr.ocrImage(pics.long));
    const inPlace = await lateness(() => ocr.readersHere.ocrImage(pics.long));
    expect(inWorker.value).toBe(inPlace.value);
    // In place the main thread is blocked for (nearly) the whole reading: the measure is sound.
    expect(inPlace.late).toBeGreaterThan(inPlace.ms / 2);
    expect(inWorker.late).toBeLessThan(1000);
    expect(inWorker.late).toBeLessThan(inWorker.ms / 4);
  }, 180000);

  it('many readings, one worker: the same thread answers every one', async () => {
    const { readerStatus } = await pool();
    await ocr.ocrImage(pics.small);
    const thread = readerStatus().worker.threadId;
    for (let i = 0; i < 4; i++) {
      expect(await ocr.ocrImage(pics.small)).toContain('ΔΟΚΙΜΗ ΑΛΦΑ');
    }
    expect(readerStatus().worker.threadId).toBe(thread);
  }, 180000);
});

describe('PHOTO-1: the same answers as the reader in place', () => {
  it('ocrImage, ocrImageWithBoxes and recropAndOcr: identical, field by field', async () => {
    for (const pic of [pics.small, pics.page, pics.jpeg]) {
      expect(await ocr.ocrImage(pic)).toBe(await ocr.readersHere.ocrImage(pic));
      const boxed = await ocr.ocrImageWithBoxes(pic);
      expect(boxed).toEqual(await ocr.readersHere.ocrImageWithBoxes(pic));
      expect(boxed.lines.length).toBeGreaterThan(3);
      const line = boxed.lines[2];
      expect(await ocr.recropAndOcr(pic, line)).toBe(
        await ocr.readersHere.recropAndOcr(pic, line)
      );
    }
  }, 240000);

  it('a scanned PDF: the same page pictures (Buffers), and the same parse', async () => {
    const pages = await ocr.rasterizePdfToImages(pics.scanned);
    const here = await ocr.readersHere.rasterizePdfToImages(pics.scanned);
    expect(pages).toHaveLength(1);
    expect(Buffer.isBuffer(pages[0])).toBe(true);
    expect(pages[0].equals(here[0])).toBe(true);

    const viaWorker = await parseBillPdf(pics.scanned);
    expect(viaWorker.textSource).toBe('pdf-ocr');
    expect(viaWorker.rawText).toContain('ΔΟΚΙΜΗ ΑΛΦΑ');
    const photo = await parseBillPdf(pics.page);
    const { configureReaderForTest, readerStatus } = await pool();
    await (await pool()).stopReader();
    configureReaderForTest({ entry: MISSING }); // a new process whose worker cannot start: F1
    const inline0 = readerStatus().inline;
    expect(await parseBillPdf(pics.scanned)).toEqual(viaWorker);
    expect(await parseBillPdf(pics.page)).toEqual(photo);
    expect(readerStatus().inline - inline0).toBe(3); // rasterise + its page, the photo
  }, 240000);

  it('a reading that throws fails that reading only, with the very error the reader in place throws', async () => {
    const { readerStatus } = await pool();
    const empty = Buffer.alloc(0);
    const text = Buffer.from('ΔΟΚΙΜΗ ΑΛΦΑ: this is not a picture\n');
    const tiny = await sharp({
      create: { width: 1, height: 1, channels: 3, background: '#fff' }
    })
      .png()
      .toBuffer();
    const huge = await sharp({
      create: { width: 8000, height: 5000, channels: 3, background: '#fff' }
    })
      .jpeg()
      .toBuffer();
    await ocr.ocrImage(pics.small);
    const thread = readerStatus().worker.threadId;
    const inline0 = readerStatus().inline;
    for (const bad of [empty, text, huge]) {
      const got = await failure(ocr.ocrImage(bad));
      expect(got).not.toBe('no error');
      expect(got).toEqual(await failure(ocr.readersHere.ocrImage(bad)));
      expect(await failure(ocr.ocrImageWithBoxes(bad))).toEqual(
        await failure(ocr.readersHere.ocrImageWithBoxes(bad))
      );
    }
    // The picture of 40 MP: the Greek refusal, marked, 422, a ServiceError as before.
    expect(await failure(ocr.ocrImage(huge))).toEqual({
      class: 'ServiceError',
      isServiceError: true,
      message:
        'Η φωτογραφία είναι πολύ μεγάλη για ανάγνωση (40 MP, έως 30 MP). Μειώστε την ανάλυση και δοκιμάστε ξανά.',
      statusCode: 422,
      el: true
    });
    expect(await failure(ocr.rasterizePdfToImages(text))).toEqual(
      await failure(ocr.readersHere.rasterizePdfToImages(text))
    );
    expect(await ocr.ocrImage(tiny)).toBe(await ocr.readersHere.ocrImage(tiny));
    // ...and the worker that refused them is the one that reads the next picture.
    expect(await ocr.ocrImage(pics.small)).toContain('ΔΟΚΙΜΗ ΑΛΦΑ');
    expect(readerStatus().worker.threadId).toBe(thread);
    expect(readerStatus().inline).toBe(inline0);
    expect(warnings()).toEqual([]);
  }, 240000);
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Waits until `fn()` is true (polls every 50 ms), or fails after `ms`. */
async function until(fn, ms = 60000) {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error('condition not met in time');
    await sleep(50);
  }
}
const failedShape = (text) => ({
  class: 'Error',
  isServiceError: false,
  message: expect.stringMatching(new RegExp(`^OCR reading failed: .*${text}`)),
  statusCode: undefined,
  el: undefined
});
const billReaderWarnings = () =>
  warnings().filter((w) => /bill reader/.test(w));

describe('PHOTO-1: once a worker was ready, the main thread never reads (F2, F3, F4)', () => {
  it('F2a: the worker killed in the middle of a real reading: the reading given ONCE to a new worker, the same answer, the app alive, nothing in place', async () => {
    const { readerStatus } = await pool();
    await ocr.ocrImage(pics.small);
    const first = readerStatus().worker;
    const before = readerStatus();
    const reading = ocr.ocrImage(pics.long);
    await sleep(300);
    expect(readerStatus().busy).toBe(true);
    const run = await lateness(async () => {
      await first.terminate();
      return reading;
    });
    expect(run.value).toBe(await ocr.readersHere.ocrImage(pics.long));
    expect(run.late).toBeLessThan(1000);
    const after = readerStatus();
    expect(after.inline - before.inline).toBe(0);
    expect(after.retried - before.retried).toBe(1);
    expect(after.starts - before.starts).toBe(1);
    expect(after.worker).not.toBe(first);
    expect(billReaderWarnings()).toEqual([
      expect.stringMatching(/stopped during a reading.*given to a new worker/)
    ]);
    expect(await ocr.ocrImage(pics.small)).toContain('ΔΟΚΙΜΗ ΑΛΦΑ');
    expect(readerStatus().worker).toBe(after.worker);
  }, 240000);

  it('F2a: a worker that dies once: the new worker answers', async () => {
    const { configureReaderForTest, stopReader, readerStatus } = await pool();
    await stopReader();
    configureReaderForTest({ entry: DIES_ONCE });
    const before = readerStatus();
    expect(await ocr.ocrImage(Buffer.from('x'))).toBe('read by the new worker');
    const after = readerStatus();
    expect([
      after.starts - before.starts,
      after.retried - before.retried
    ]).toEqual([2, 1]);
    expect([
      after.inline - before.inline,
      after.failed - before.failed
    ]).toEqual([0, 0]);
  }, 60000);

  it('F2a: a worker that dies on every reading: given once to a new one, then the reading FAILS as today’s failed reading does (a plain Error)', async () => {
    const { configureReaderForTest, stopReader, readerStatus } = await pool();
    await stopReader();
    configureReaderForTest({ entry: DIES_ON_A_READING });
    const before = readerStatus();
    expect(await failure(ocr.ocrImage(pics.small))).toEqual(
      failedShape('stopped')
    );
    const after = readerStatus();
    expect([
      after.starts - before.starts,
      after.retried - before.retried
    ]).toEqual([2, 1]);
    expect([
      after.inline - before.inline,
      after.failed - before.failed
    ]).toEqual([0, 1]);
    // two failures in a row, then a good picture: the queue is not poisoned
    expect(await failure(ocr.ocrImage(pics.small))).toEqual(
      failedShape('stopped')
    );
    // every failure leaves its own lines, the second as the first (S3 b)
    const stopped = expect.stringMatching(
      /stopped during a reading.*given to a new worker/
    );
    const failedLine = expect.stringMatching(
      /stopped during a reading.*the reading failed/
    );
    expect(billReaderWarnings()).toEqual([
      stopped,
      failedLine,
      stopped,
      failedLine
    ]);
    configureReaderForTest({ fresh: false });
    expect(await ocr.ocrImage(pics.small)).toBe(
      await ocr.readersHere.ocrImage(pics.small)
    );
    expect(readerStatus().inline - before.inline).toBe(0);
  }, 240000);

  it('F2a: the new worker cannot start (an earlier one was ready): the reading FAILS, nothing in place', async () => {
    const { configureReaderForTest, stopReader, readerStatus } = await pool();
    await stopReader();
    configureReaderForTest();
    await ocr.ocrImage(pics.small); // a worker was ready in this process
    const first = readerStatus().worker;
    configureReaderForTest({ entry: MISSING, fresh: false });
    const before = readerStatus();
    const reading = failure(ocr.ocrImage(pics.long));
    await sleep(300);
    await first.terminate();
    expect(await reading).toEqual(failedShape('did not start'));
    const after = readerStatus();
    expect([after.inline - before.inline, after.inPlace]).toEqual([0, false]);
    configureReaderForTest({ fresh: false });
    expect(await ocr.ocrImage(pics.small)).toContain('ΔΟΚΙΜΗ ΑΛΦΑ');
    expect(readerStatus().inline - before.inline).toBe(0);
  }, 240000);

  it('F2b: a worker that does not answer within the limit: ended, its exit awaited, the reading FAILS, no retry; the app alive; twice, then a good picture', async () => {
    const { configureReaderForTest, stopReader, readerStatus } = await pool();
    await stopReader();
    configureReaderForTest({ entry: NEVER_ANSWERS, readMs: 1500 });
    const before = readerStatus();
    for (let i = 0; i < 2; i++) {
      const events = [];
      const reading = ocr.ocrImage(pics.small);
      await until(() => readerStatus().busy);
      const w = readerStatus().worker;
      w.once('exit', () => events.push('exit'));
      const run = await lateness(() =>
        failure(reading).then((f) => (events.push('failed'), f))
      );
      expect(run.value).toEqual(failedShape('did not answer within 1500 ms'));
      expect(events).toEqual(['exit', 'failed']);
      expect(run.late).toBeLessThan(1000);
    }
    const after = readerStatus();
    expect([
      after.starts - before.starts,
      after.retried - before.retried
    ]).toEqual([2, 0]);
    expect([
      after.inline - before.inline,
      after.failed - before.failed
    ]).toEqual([0, 2]);
    // each failed reading logged, not once per process (S3 b)
    expect(billReaderWarnings()).toEqual([
      expect.stringMatching(/did not answer.*the reading failed/),
      expect.stringMatching(/did not answer.*the reading failed/)
    ]);
    configureReaderForTest({ fresh: false });
    expect(await ocr.ocrImage(pics.small)).toBe(
      await ocr.readersHere.ocrImage(pics.small)
    );
    expect(readerStatus().inline - before.inline).toBe(0);
  }, 240000);

  it('F3: an ended worker whose exit is slow (in a native call): the next worker starts only after that exit, and a reading asked meanwhile waits for it', async () => {
    const { configureReaderForTest, stopReader, readerStatus } = await pool();
    await stopReader();
    configureReaderForTest({ entry: STUBBORN, readMs: 500 });
    const events = [];
    const debug = jest.spyOn(logger, 'debug').mockImplementation((m) => {
      if (/a worker is starting/.test(String(m))) events.push('start');
    });
    try {
      const a = failure(ocr.ocrImage(Buffer.from('x')));
      await until(() => readerStatus().busy);
      const old = readerStatus().worker;
      old.once('exit', () => events.push('old exit'));
      events.length = 0;
      configureReaderForTest({ fresh: false }); // the next worker is the real reader
      const b = ocr.ocrImage(pics.small); // asked while the old worker's exit is awaited
      expect(await a).toEqual(failedShape('did not answer within 500 ms'));
      expect(await b).toContain('ΔΟΚΙΜΗ ΑΛΦΑ');
      expect(events).toEqual(['old exit', 'start']);
    } finally {
      debug.mockRestore();
    }
  }, 240000);

  it('an ended worker that does not exit within the limit: the reading fails after limit + wait, ONE error line, the next reading is read by a new worker', async () => {
    const { configureReaderForTest, stopReader, readerStatus } = await pool();
    await stopReader();
    configureReaderForTest({ entry: LINGERS, readMs: 500, exitMs: 1000 });
    const error = jest.spyOn(logger, 'error');
    try {
      const inline0 = readerStatus().inline;
      const t0 = Date.now();
      const a = failure(ocr.ocrImage(Buffer.from('x')));
      await until(() => readerStatus().busy);
      const old = readerStatus().worker;
      configureReaderForTest({ exitMs: 1000, fresh: false }); // the next worker is the real reader
      expect(await a).toEqual(failedShape('did not answer within 500 ms'));
      expect(Date.now() - t0).toBeGreaterThanOrEqual(1500);
      expect(old.threadId).not.toBe(-1); // it has not exited yet
      expect(await ocr.ocrImage(pics.small)).toContain('ΔΟΚΙΜΗ ΑΛΦΑ');
      expect(readerStatus().worker).not.toBe(old);
      expect(readerStatus().inline).toBe(inline0);
      const lines = error.mock.calls
        .map((c) => String(c[0]))
        .filter((l) => /bill reader/.test(l));
      expect(lines).toEqual([
        'bill reader: an ended worker did not exit within 1 s; reading goes on with a new worker'
      ]);
    } finally {
      error.mockRestore();
    }
  }, 240000);

  it('a worker that stops BETWEEN two readings: the next is read by a new worker, no retry used', async () => {
    const { readerStatus } = await pool();
    await ocr.ocrImage(pics.small);
    const w = readerStatus().worker;
    const before = readerStatus();
    await w.terminate();
    expect(await ocr.ocrImage(pics.small)).toContain('ΔΟΚΙΜΗ ΑΛΦΑ');
    const after = readerStatus();
    expect(after.worker).not.toBe(w);
    expect([
      after.retried - before.retried,
      after.inline - before.inline
    ]).toEqual([0, 0]);
  }, 240000);

  it('the worker dies while the queue holds three: all three answered, in order, by the new worker', async () => {
    const { readerStatus } = await pool();
    await ocr.ocrImage(pics.small);
    const w = readerStatus().worker;
    const before = readerStatus();
    const three = [pics.long, pics.small, pics.page].map((p) =>
      ocr.ocrImage(p)
    );
    await sleep(300);
    await w.terminate();
    const answers = await Promise.all(three);
    for (const [i, p] of [pics.long, pics.small, pics.page].entries()) {
      expect(answers[i]).toBe(await ocr.readersHere.ocrImage(p));
    }
    const after = readerStatus();
    expect([
      after.retried - before.retried,
      after.inline - before.inline
    ]).toEqual([1, 0]);
  }, 240000);

  it('stopReader during a retry: that reading FAILS; the next is read by a new worker', async () => {
    const { stopReader, readerStatus } = await pool();
    await ocr.ocrImage(pics.small);
    const first = readerStatus().worker;
    const inline0 = readerStatus().inline;
    const reading = failure(ocr.ocrImage(pics.long));
    await sleep(300);
    await first.terminate();
    await until(
      () =>
        readerStatus().worker &&
        readerStatus().worker !== first &&
        readerStatus().busy,
      120000
    );
    await stopReader();
    expect(await reading).toEqual(failedShape('stopped'));
    expect(await ocr.ocrImage(pics.small)).toContain('ΔΟΚΙΜΗ ΑΛΦΑ');
    expect(readerStatus().inline).toBe(inline0);
  }, 240000);
});

describe('PHOTO-1: where no worker can run at all, the process reads in place (F1)', () => {
  it('the first worker cannot start (its file missing): every reading in place with the same answers, ONE warning, no worker tried again', async () => {
    const { configureReaderForTest, stopReader, readerStatus } = await pool();
    await stopReader();
    configureReaderForTest({ entry: MISSING });
    const before = readerStatus();
    expect(await ocr.ocrImage(pics.small)).toBe(
      await ocr.readersHere.ocrImage(pics.small)
    );
    expect(await ocr.ocrImage(pics.page)).toBe(
      await ocr.readersHere.ocrImage(pics.page)
    );
    configureReaderForTest({ fresh: false }); // even with a good file, this process does not try again
    expect(await ocr.ocrImage(pics.small)).toBe(
      await ocr.readersHere.ocrImage(pics.small)
    );
    const after = readerStatus();
    expect([
      after.inline - before.inline,
      after.starts - before.starts,
      after.inPlace
    ]).toEqual([3, 1, true]);
    const logged = billReaderWarnings();
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatch(
      /did not start.*every reading of this process is done on the main thread/
    );
    expect(logged[0]).not.toContain(MISSING); // no path of the machine's in the log line
  }, 240000);

  it('the first worker never gets ready within the start limit: ended (its exit awaited), then in place', async () => {
    const { configureReaderForTest, stopReader, readerStatus } = await pool();
    await stopReader();
    configureReaderForTest({ entry: NEVER_READY, startMs: 1500 });
    const events = [];
    const reading = ocr
      .ocrImage(pics.small)
      .then((t) => (events.push('answered'), t));
    await until(() => readerStatus().worker);
    readerStatus().worker.once('exit', () => events.push('exit'));
    expect(await reading).toBe(await ocr.readersHere.ocrImage(pics.small));
    expect(events).toEqual(['exit', 'answered']);
    expect(readerStatus().inPlace).toBe(true);
    expect(billReaderWarnings()).toEqual([
      expect.stringMatching(/did not start \(no answer within 2 s\)/)
    ]);
  }, 240000);
});

describe('PHOTO-1: one reading at a time, in the order they arrive', () => {
  it('four readings asked at once: the worker is never given two, and answers them in order', async () => {
    const { configureReaderForTest, stopReader } = await pool();
    await stopReader();
    configureReaderForTest({ entry: COUNTS });
    const answers = await Promise.all(
      [1, 2, 3, 4].map(() => ocr.ocrImage(Buffer.from('x')))
    );
    expect(answers).toEqual([1, 2, 3, 4].map((order) => ({ most: 1, order })));
  }, 60000);

  it('the window and the bot at once, with the real reader: both answered, both by the worker', async () => {
    const { stopReader, readerStatus } = await pool();
    await stopReader();
    await ocr.ocrImage(pics.small);
    const before = readerStatus();
    const [a, b] = await Promise.all([
      parseBillPdf(pics.page),
      ocr.ocrImage(pics.jpeg)
    ]);
    expect(a.rawText).toBe(await ocr.readersHere.ocrImage(pics.page));
    expect(b).toBe(await ocr.readersHere.ocrImage(pics.jpeg));
    expect(readerStatus().inWorker - before.inWorker).toBe(2);
    expect(readerStatus().inline - before.inline).toBe(0);
  }, 240000);
});

describe('PHOTO-1: the worker ends with the process', () => {
  it('stopReader ends the worker; a reading asked during it is given to a new worker', async () => {
    const { stopReader, readerStatus } = await pool();
    await ocr.ocrImage(pics.small);
    const w = readerStatus().worker;
    const before = readerStatus();
    const exited = new Promise((r) => w.once('exit', r));
    const reading = ocr.ocrImage(pics.page);
    await new Promise((r) => setTimeout(r, 200));
    await stopReader();
    await exited;
    expect(w.threadId).toBe(-1);
    expect(await reading).toBe(await ocr.readersHere.ocrImage(pics.page));
    expect(readerStatus().retried - before.retried).toBe(1);
    expect(readerStatus().inline - before.inline).toBe(0);
    expect(warnings().filter((w2) => /bill reader/.test(w2))).toEqual([]);
    await stopReader();
    expect(readerStatus().worker).toBeNull();
  }, 240000);

  it('a process that reads a picture through the worker gets its answer, then ends by itself', async () => {
    const pic = path.join(TMP, 'page.png');
    fs.writeFileSync(pic, pics.small);
    const script = path.join(TMP, 'reads-and-ends.mjs');
    fs.writeFileSync(
      script,
      `import fs from 'fs';
       const { ocrImage } = await import(${JSON.stringify(pathToFileURL(OCR_TS).href)});
       const text = await ocrImage(fs.readFileSync(${JSON.stringify(pic)}));
       console.log('TEXT ' + JSON.stringify(text));`
    );
    // tsx's own hooks loaded into ONE process: its CLI would start the script in a second
    // process, which a kill of the first leaves running (and holding this run open).
    const require = createRequire(import.meta.url);
    const child = spawn(
      process.execPath,
      [
        '--require',
        require.resolve('tsx/preflight'),
        '--import',
        pathToFileURL(require.resolve('tsx')).href,
        script
      ],
      {
        cwd: API_DIR,
        env: { ...process.env, LOGGER_LEVEL: 'info' }
      }
    );
    let out = '';
    // Two limits: the answer within 150 s (a first reading loads the models), then the end
    // within 10 s of it. A process held open by its idle worker fails here in seconds, not
    // at the run's own limit (S3 a).
    let ended;
    const code = await new Promise((resolve) => {
      let limit = setTimeout(() => {
        child.kill('SIGKILL');
        resolve('no answer after 150 s');
      }, 150000);
      const onData = (d) => {
        out += d;
        if (!ended && /TEXT /.test(out)) {
          ended = true;
          clearTimeout(limit);
          limit = setTimeout(() => {
            child.kill('SIGKILL');
            resolve('still running 10 s after its answer');
          }, 10000);
        }
      };
      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      child.on('exit', (c) => {
        clearTimeout(limit);
        resolve(c);
      });
    });
    expect([code, out]).toEqual([
      0,
      expect.stringContaining('TEXT "ΔΟΚΙΜΗ ΑΛΦΑ')
    ]);
    expect(out).toMatch(/bill reader: worker thread \d+ ready/);
    expect(out).not.toMatch(/did not start|did not answer|stopped during/);
  }, 180000);
});
