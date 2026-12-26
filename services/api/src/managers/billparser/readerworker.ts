/**
 * The bill reader's worker thread, started by readerpool.ts: runs the readers of ocr.ts,
 * one call per message, and answers with the result, or with the error as it was thrown.
 */
import { errorForMessage, fromMessage } from './readerpool.js';
import { parentPort } from 'worker_threads';
import { readersHere } from './ocr.js';

const readers: Record<string, (...args: any[]) => Promise<unknown>> =
  readersHere;

parentPort!.on('message', async (m: any) => {
  const { id, op, args } = m || {};
  try {
    const value = await readers[op](...(fromMessage(args) as unknown[]));
    parentPort!.postMessage({ id, ok: true, value });
  } catch (err) {
    parentPort!.postMessage({ id, ok: false, error: errorForMessage(err) });
  }
});
parentPort!.postMessage({ ready: true });
