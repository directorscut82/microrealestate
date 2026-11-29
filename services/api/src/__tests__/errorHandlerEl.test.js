/* eslint-env node, jest */
/**
 * The shared error handler says which refusals the server wrote in Greek: the body of an
 * error that carries `el === true` (the own property, strictly the boolean) carries
 * `el: true` beside `status` and `message`. Every other body is what it always was.
 *
 * It lives here, not beside url.test.js in services/common: that package's jest config
 * cannot load (module.exports in a "type": "module" package), and the gate runs a defect
 * planted in services/common against the api's tests only. The real handler is used —
 * from the built @microrealestate/common.
 */
import { Middlewares, ServiceError } from '@microrealestate/common';

function answer(error) {
  const res = {
    statusCode: undefined,
    body: undefined,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    }
  };
  Middlewares.errorHandler(error, {}, res, () => {});
  return res;
}

const marked = (error) => Object.assign(error, { el: true });

describe('the error body of a refusal written in Greek', () => {
  it('carries el: true beside status and message', () => {
    const res = answer(marked(new ServiceError('Κείμενο.', 422)));
    expect(res.statusCode).toBe(422);
    expect(res.body).toStrictEqual({
      status: 422,
      message: 'Κείμενο.',
      el: true
    });
  });

  it('keeps its own status whatever it is', () => {
    const res = answer(marked(new ServiceError('Κείμενο.', 404)));
    expect(res.statusCode).toBe(404);
    expect(res.body).toStrictEqual({
      status: 404,
      message: 'Κείμενο.',
      el: true
    });
  });
});

describe('every other error answers exactly as it did before', () => {
  it('a ServiceError that is not marked has no el key', () => {
    const res = answer(new ServiceError('surface must be at most 100000', 422));
    expect(res.statusCode).toBe(422);
    expect(res.body).toStrictEqual({
      status: 422,
      message: 'surface must be at most 100000'
    });
    expect('el' in res.body).toBe(false);
  });

  it('an English refusal that quotes Greek input has no el key', () => {
    const res = answer(new ServiceError('Invalid category: Α', 422));
    expect(res.body).toStrictEqual({
      status: 422,
      message: 'Invalid category: Α'
    });
  });

  it('a plain Error is a 500 with no el key', () => {
    const res = answer(new Error('boom'));
    expect(res.statusCode).toBe(500);
    expect(res.body).toStrictEqual({ status: 500, message: 'boom' });
  });

  it('a MulterError is a 413 or a 422 with no el key', () => {
    const tooBig = Object.assign(new Error('File too large'), {
      name: 'MulterError',
      code: 'LIMIT_FILE_SIZE'
    });
    const unexpected = Object.assign(new Error('Unexpected field'), {
      name: 'MulterError',
      code: 'LIMIT_UNEXPECTED_FILE'
    });
    expect(answer(tooBig).body).toStrictEqual({
      status: 413,
      message: 'File too large'
    });
    expect(answer(unexpected).body).toStrictEqual({
      status: 422,
      message: 'Unexpected field'
    });
  });

  it('a duplicate-key error is a 409 with the sanitized message and no el key', () => {
    const res = answer(
      Object.assign(new Error('E11000 duplicate key error collection: x'), {
        code: 11000
      })
    );
    expect(res.statusCode).toBe(409);
    expect(res.body).toStrictEqual({
      status: 409,
      message: 'Duplicate resource: a record with this identifier already exists'
    });
  });

  it('an error that only carries a status has no el key', () => {
    const res = answer(Object.assign(new Error('too big'), { status: 413 }));
    expect(res.body).toStrictEqual({ status: 413, message: 'too big' });
  });
});

describe('only the boolean true marks, and only as an own property', () => {
  it.each([
    ['the string "true"', 'true'],
    ['the number 1', 1],
    ['an object', {}],
    ['false', false],
    ['null', null]
  ])('el set to %s leaves the body without el', (_name, value) => {
    const res = answer(Object.assign(new ServiceError('Κείμενο.', 422), { el: value }));
    expect(res.body).toStrictEqual({ status: 422, message: 'Κείμενο.' });
    const plain = answer(Object.assign(new Error('boom'), { el: value }));
    expect(plain.body).toStrictEqual({ status: 500, message: 'boom' });
  });

  it('an el inherited from a prototype is not the error carrying it', () => {
    class Inherited extends ServiceError {}
    Inherited.prototype.el = true;
    const res = answer(new Inherited('Κείμενο.', 422));
    expect(res.body).toStrictEqual({ status: 422, message: 'Κείμενο.' });
  });
});
