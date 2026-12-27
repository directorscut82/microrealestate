/* eslint-env node, jest */
/**
 * Every route of every service goes through the shared `asyncWrapper`. It used to call
 * `.catch` on whatever the handler returned: a handler that is not async returns nothing, so
 * every such request answered (200) and THEN logged «Cannot read properties of undefined
 * (reading 'catch')», and the error handler, run for that TypeError, logged «Cannot set
 * headers after they are sent to the client». `GET /realms` and `GET /realms/:id` are two
 * such handlers, asked for on every page of the landlord's app.
 *
 * The wrapper takes a handler of either kind:
 *   - async: exactly as before — its rejection goes to `next`;
 *   - one that returns nothing (or anything that is not a promise): nothing more is done;
 *   - one that throws: its error goes to `next`, as express itself sends it.
 * The handler is called in the same turn (it reads the request / sets a header at once).
 *
 * The real wrapper and error handler are used — from the BUILT @microrealestate/common
 * (services/common/dist, what the services load), with stand-in req/res/next and with a
 * small express app.
 */
import express from 'express';
import request from 'supertest';
import { Middlewares, ServiceError } from '@microrealestate/common';

const { asyncWrapper, errorHandler } = Middlewares;

// let every pending promise callback run (a rejection reaches `next` a few microtasks later)
const settle = () => new Promise((resolve) => setImmediate(resolve));

function standIn() {
  const calls = [];
  const next = (...args) => {
    calls.push(args);
  };
  return { req: { params: {} }, res: {}, next, calls };
}

describe('the wrapper with stand-in req / res / next', () => {
  it('a handler that is not async and returns nothing: nothing more is done', async () => {
    const { req, res, next, calls } = standIn();
    let ran = 0;
    expect(() =>
      asyncWrapper((rq, rs) => {
        ran++;
        rs.sent = true;
      })(req, res, next)
    ).not.toThrow();
    await settle();
    expect(ran).toBe(1);
    expect(res.sent).toBe(true);
    expect(calls).toEqual([]);
  });

  it('a handler that is not async and returns a value that is not a promise: nothing more is done', async () => {
    const { req, res, next, calls } = standIn();
    const answered = { json: true };
    expect(() => asyncWrapper(() => answered)(req, res, next)).not.toThrow();
    await settle();
    expect(calls).toEqual([]);
  });

  it('a handler that is not async and throws: its error goes to next, once, in the same turn', () => {
    const { req, res, next, calls } = standIn();
    const error = new ServiceError('landlord not found', 404);
    expect(() =>
      asyncWrapper(() => {
        throw error;
      })(req, res, next)
    ).not.toThrow();
    expect(calls).toEqual([[error]]);
  });

  it('an async handler that rejects: its error goes to next, once', async () => {
    const { req, res, next, calls } = standIn();
    const error = new ServiceError('missing fields', 422);
    asyncWrapper(async () => {
      throw error;
    })(req, res, next);
    await settle();
    expect(calls).toEqual([[error]]);
  });

  it('an async handler that resolves: next is not called, and the wrapper returns the promise as before', async () => {
    const { req, res, next, calls } = standIn();
    const returned = asyncWrapper(async () => 'done')(req, res, next);
    expect(returned).toBeInstanceOf(Promise);
    await returned;
    await settle();
    expect(calls).toEqual([]);
  });

  it('an async handler that rejects: the promise the wrapper returns settles after next has the error', async () => {
    const { req, res, next, calls } = standIn();
    const error = new Error('boom');
    const returned = asyncWrapper(async () => {
      throw error;
    })(req, res, next);
    await expect(returned).resolves.toBeUndefined();
    expect(calls).toEqual([[error]]);
  });

  it('the handler gets the same req, res and next, and runs in the same turn (both kinds)', () => {
    const { req, res, next } = standIn();
    const seen = [];
    asyncWrapper((...args) => {
      seen.push(['plain', ...args]);
    })(req, res, next);
    asyncWrapper(async (...args) => {
      seen.push(['async', ...args]);
    })(req, res, next);
    // nothing awaited yet: both handlers have already run, with the very arguments given
    expect(seen).toEqual([
      ['plain', req, res, next],
      ['async', req, res, next]
    ]);
  });
});

describe('the wrapper in an express app with the shared error handler', () => {
  let handled;
  let app;
  // A request that is never answered (an error lost on its way to the error handler) must
  // fail in seconds and leave no open connection behind: jest would otherwise wait forever.
  const get = (urlPath) => request(app).get(urlPath).timeout(3000);

  beforeEach(() => {
    handled = [];
    app = express();
    app.get(
      '/plain',
      asyncWrapper((req, res) => {
        res.json({ kind: 'plain' });
      })
    );
    app.get(
      '/plain-throws',
      asyncWrapper(() => {
        throw new ServiceError('landlord not found', 404);
      })
    );
    app.get(
      '/plain-next',
      asyncWrapper((req, res, next) => {
        next(new ServiceError('organization not found', 404));
      })
    );
    app.get(
      '/async',
      asyncWrapper(async (req, res) => {
        res.json({ kind: 'async' });
      })
    );
    app.get(
      '/async-rejects',
      asyncWrapper(async () => {
        throw new ServiceError('missing fields', 422);
      })
    );
    app.get(
      '/async-answers-then-rejects',
      asyncWrapper(async (req, res) => {
        res.json({ kind: 'answered' });
        throw new Error('after the answer');
      })
    );
    app.get(
      '/async-next',
      asyncWrapper(async (req, res, next) => {
        next(new ServiceError('organization not found', 404));
      })
    );
    app.use((error, req, res, next) => {
      handled.push(error.message);
      return errorHandler(error, req, res, next);
    });
  });

  it('a handler that is not async answers 200 and the error handler does not run', async () => {
    const r = await get('/plain');
    expect([r.status, r.body]).toEqual([200, { kind: 'plain' }]);
    await settle();
    expect(handled).toEqual([]);
  });

  it('a handler that is not async and throws: its status and body, the error handler once', async () => {
    const r = await get('/plain-throws');
    expect([r.status, r.body]).toEqual([404, { status: 404, message: 'landlord not found' }]);
    await settle();
    expect(handled).toEqual(['landlord not found']);
  });

  it('a handler that is not async and calls next(err) itself: its status and body, the error handler once', async () => {
    const r = await get('/plain-next');
    expect([r.status, r.body]).toEqual([404, { status: 404, message: 'organization not found' }]);
    await settle();
    expect(handled).toEqual(['organization not found']);
  });

  it('an async handler that answers: 200 and the error handler does not run', async () => {
    const r = await get('/async');
    expect([r.status, r.body]).toEqual([200, { kind: 'async' }]);
    await settle();
    expect(handled).toEqual([]);
  });

  it('an async handler that rejects: its status and body, the error handler once', async () => {
    const r = await get('/async-rejects');
    expect([r.status, r.body]).toEqual([422, { status: 422, message: 'missing fields' }]);
    await settle();
    expect(handled).toEqual(['missing fields']);
  });

  it('an async handler that answers and then rejects: the answer, once; the error handler once', async () => {
    const r = await get('/async-answers-then-rejects');
    expect([r.status, r.body]).toEqual([200, { kind: 'answered' }]);
    await settle();
    expect(handled).toEqual(['after the answer']);
  });

  it('an async handler that calls next(err) itself: its status and body, the error handler once', async () => {
    const r = await get('/async-next');
    expect([r.status, r.body]).toEqual([404, { status: 404, message: 'organization not found' }]);
    await settle();
    expect(handled).toEqual(['organization not found']);
  });
});
