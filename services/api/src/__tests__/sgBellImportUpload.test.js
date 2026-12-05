/* eslint-env node, jest */
/**
 * A bill file above the 15 MB limit (wording sheet 4, row 11), through the real router,
 * the real multer and the shared error handler: the import window and the receipts window
 * get the sentence of the sheet, marked as Greek of the api, with the 413 they had. Any
 * other upload error is passed on as it was; the rate limit, the batch cap and the
 * too-many-files sentences are untouched.
 */
import { jest } from '@jest/globals';
import http from 'http';

const real = await import('@microrealestate/common');
const pass = () => (_req, _res, next) => next();
jest.unstable_mockModule('@microrealestate/common', () => ({
  ...real,
  Service: {
    getInstance: () => ({
      envConfig: { getValues: () => ({ ACCESS_TOKEN_SECRET: 'test-secret' }) }
    })
  },
  Middlewares: {
    ...real.Middlewares,
    needAccessToken: pass,
    checkOrganization: pass,
    notRoles: pass
  }
}));

const { default: routes } = await import('../routes.js');
const { default: express } = await import('express');

const SENTENCE = 'Ένα από τα αρχεία είναι πολύ μεγάλο για ανέβασμα (πάνω από 15 MB).';
const MB = 1024 * 1024;

let server;
let base;
beforeAll(async () => {
  const app = express();
  app.use((req, _res, next) => {
    req.realm = { _id: 'sg-realm' };
    req.user = { email: 'sg@example.test', role: 'administrator' };
    next();
  });
  app.use(routes());
  app.use(real.Middlewares.errorHandler);
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}/api/v2`;
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

async function upload(route, parts) {
  const form = new FormData();
  for (const { name, bytes, type, filename } of parts) {
    form.append(
      name,
      new Blob([bytes], { type: type || 'application/pdf' }),
      filename || 'SG-bill.pdf'
    );
  }
  const res = await fetch(`${base}${route}`, { method: 'POST', body: form });
  const text = await res.text();
  try {
    return { status: res.status, body: JSON.parse(text) };
  } catch {
    throw new Error(`${res.status}: ${text.replace(/\s+/g, ' ').slice(0, 600)}`);
  }
}

const bigPdf = (mb) => Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(mb * MB)]);

describe('a file above 15 MB', () => {
  it('the import window: the sentence of the sheet, marked, 413', async () => {
    const { status, body } = await upload('/bills/parse', [
      { name: 'bills', bytes: bigPdf(16) }
    ]);
    expect(status).toBe(413);
    expect(body).toMatchObject({ status: 413, message: SENTENCE, el: true });
  }, 60000);

  it('the receipts window: the same sentence (same 15 MB, same situation)', async () => {
    const { status, body } = await upload('/bills/payment-receipt', [
      { name: 'bills', bytes: bigPdf(16) }
    ]);
    expect(status).toBe(413);
    expect(body).toMatchObject({ status: 413, message: SENTENCE, el: true });
  }, 60000);

  it('one big file among small ones is the one that is reported', async () => {
    const { status, body } = await upload('/bills/parse', [
      { name: 'bills', bytes: Buffer.from('%PDF-1.4 small') },
      { name: 'bills', bytes: bigPdf(16) }
    ]);
    expect(status).toBe(413);
    expect(body.message).toBe(SENTENCE);
  }, 60000);
});

describe('everything else on those routes is as it was', () => {
  it('too many files: its own sentence, 422', async () => {
    const parts = Array.from({ length: 21 }, () => ({
      name: 'bills',
      bytes: Buffer.from('%PDF-1.4 small')
    }));
    const { status, body } = await upload('/bills/parse', parts);
    expect(status).toBe(422);
    expect(body).toMatchObject({
      message: 'Ανεβάσατε πάρα πολλά αρχεία μαζί. Ανεβάστε λιγότερα τη φορά.',
      el: true
    });
  });

  it('a type that is not a bill: its own sentence, 422', async () => {
    const { status, body } = await upload('/bills/parse', [
      { name: 'bills', bytes: Buffer.from('text'), type: 'text/plain', filename: 'x.txt' }
    ]);
    expect(status).toBe(422);
    expect(body.message).toBe('Γίνονται δεκτά μόνο αρχεία PDF, JPG, PNG ή WEBP.');
  });

  it('a file under the limit is not refused for its size (the content check answers)', async () => {
    const { status, body } = await upload('/bills/parse', [
      { name: 'bills', bytes: Buffer.from('not a pdf at all') }
    ]);
    expect(status).toBe(422);
    expect(body.message).toContain('δεν είναι PDF, JPG, PNG ή WEBP');
  });

  it('the attach-source route is not changed: multer\'s own text and status', async () => {
    const { status, body } = await upload('/bills/b0000000000000000000000a/attach-source', [
      { name: 'source', bytes: bigPdf(16) }
    ]);
    expect(status).toBe(413);
    expect(body.message).not.toBe(SENTENCE);
    expect(body.el).toBeUndefined();
  }, 60000);
});
