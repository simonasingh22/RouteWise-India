const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const requestOriginGuard = require('../middleware/requestOriginGuard');

const runGuard = (request) =>
  new Promise((resolve) => {
    requestOriginGuard(request, {}, (error) => resolve(error || null));
  });

const request = ({ method = 'POST', origin, referer, cookie = false, authorization } = {}) => {
  const headers = {};
  if (origin !== undefined) headers.origin = origin;
  if (referer !== undefined) headers.referer = referer;
  if (authorization !== undefined) headers.authorization = authorization;
  return {
    method,
    headers,
    cookies: cookie ? { jwt: 'session' } : {},
    get(name) {
      return headers[name];
    },
  };
};

describe('Request origin guard', () => {
  it('allows unsafe requests from the configured frontend origin', async (t) => {
    const previousOrigin = process.env.CLIENT_URL;
    process.env.CLIENT_URL = 'https://routewise.example/';
    t.after(() => {
      if (previousOrigin === undefined) delete process.env.CLIENT_URL;
      else process.env.CLIENT_URL = previousOrigin;
    });

    assert.equal(
      await runGuard(request({ origin: 'https://routewise.example' })),
      null
    );
  });

  it('rejects unsafe cross-origin requests even when CORS would only hide the response', async (t) => {
    const previousOrigin = process.env.CLIENT_URL;
    process.env.CLIENT_URL = 'https://routewise.example';
    t.after(() => {
      if (previousOrigin === undefined) delete process.env.CLIENT_URL;
      else process.env.CLIENT_URL = previousOrigin;
    });

    const error = await runGuard(
      request({ origin: 'https://attacker.example', cookie: true })
    );
    assert.equal(error.statusCode, 403);
  });

  it('uses the Referer origin when Origin is absent and rejects unverifiable cookie-authenticated mutations', async (t) => {
    const previousOrigin = process.env.CLIENT_URL;
    process.env.CLIENT_URL = 'https://routewise.example';
    t.after(() => {
      if (previousOrigin === undefined) delete process.env.CLIENT_URL;
      else process.env.CLIENT_URL = previousOrigin;
    });

    assert.equal(
      await runGuard(
        request({
          referer: 'https://routewise.example/my-bookings',
          cookie: true,
        })
      ),
      null
    );
    assert.equal(
      (await runGuard(request({ cookie: true }))).statusCode,
      403
    );
  });

  it('keeps safe reads and originless non-cookie API clients compatible', async (t) => {
    const previousOrigin = process.env.CLIENT_URL;
    process.env.CLIENT_URL = 'https://routewise.example';
    t.after(() => {
      if (previousOrigin === undefined) delete process.env.CLIENT_URL;
      else process.env.CLIENT_URL = previousOrigin;
    });

    assert.equal(
      await runGuard(request({ method: 'GET', origin: 'https://attacker.example' })),
      null
    );
    assert.equal(await runGuard(request()), null);
    assert.equal(
      await runGuard(
        request({
          origin: 'https://api-client.example',
          authorization: 'Bearer explicit-token',
        })
      ),
      null
    );
  });
});
