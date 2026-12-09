const assert = require('node:assert/strict');
const { after, it } = require('node:test');

const originalMongoUri = process.env.MONGO_URI;
const originalJwtSecret = process.env.JWT_SECRET;
const atlasTestUri = 'mongodb+srv://test-user:test-password@cluster0.example.mongodb.net/busbooking_staging';

process.env.MONGO_URI = atlasTestUri;
process.env.JWT_SECRET = 'startup-test-jwt-secret-0123456789';

const mongoose = require('mongoose');
const connectDB = require('../config/db');

assert.equal(mongoose.get('autoIndex'), false);
assert.equal(mongoose.get('autoCreate'), false);

const app = require('../server');

function restoreEnvironmentVariable(name, value) {
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
}

after(() => {
  restoreEnvironmentVariable('MONGO_URI', originalMongoUri);
  restoreEnvironmentVariable('JWT_SECRET', originalJwtSecret);
});

it('disables Atlas auto-creation and auto-indexing and uses strict TLS', async (t) => {
  let connectionOptions;
  t.mock.method(mongoose, 'connect', async (_uri, options) => {
    connectionOptions = options;
    return { connection: { host: 'mocked-atlas' } };
  });
  t.mock.method(console, 'log', () => {});

  await connectDB();

  assert.equal(connectionOptions.autoIndex, false);
  assert.equal(connectionOptions.autoCreate, false);
  assert.equal(connectionOptions.tls, true);
  assert.equal(connectionOptions.tlsAllowInvalidCertificates, false);
  assert.equal(connectionOptions.tlsAllowInvalidHostnames, false);
});

it('waits for the database connection before listening', async (t) => {
  let resolveConnection;
  let listenCalls = 0;
  const pendingConnection = new Promise((resolve) => {
    resolveConnection = resolve;
  });

  t.mock.method(mongoose, 'connect', () => pendingConnection);
  t.mock.method(console, 'log', () => {});
  const expectedServer = {};
  t.mock.method(app, 'listen', () => {
    listenCalls += 1;
    return expectedServer;
  });

  const start = app.startServer();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(listenCalls, 0);

  resolveConnection({ connection: { host: 'mocked-atlas' } });
  assert.equal(await start, expectedServer);
  assert.equal(listenCalls, 1);
});

it('does not listen when the database connection fails', async (t) => {
  let listenCalls = 0;
  const connectionError = new Error('mock database connection failure');

  t.mock.method(mongoose, 'connect', async () => {
    throw connectionError;
  });
  t.mock.method(console, 'error', () => {});
  t.mock.method(app, 'listen', () => {
    listenCalls += 1;
    return {};
  });

  await assert.rejects(app.startServer(), { message: connectionError.message });
  assert.equal(listenCalls, 0);
});

it('preserves auto-creation and auto-indexing for local MongoDB URIs', async (t) => {
  const dbModulePath = require.resolve('../config/db');
  const atlasUri = process.env.MONGO_URI;
  let connectionOptions;

  try {
    process.env.MONGO_URI = 'mongodb://127.0.0.1:27017/routewise_local';
    delete require.cache[dbModulePath];
    const localConnectDB = require('../config/db');
    assert.equal(mongoose.get('autoIndex'), true);
    assert.equal(mongoose.get('autoCreate'), true);

    t.mock.method(mongoose, 'connect', async (_uri, options) => {
      connectionOptions = options;
      return { connection: { host: 'localhost' } };
    });
    t.mock.method(console, 'log', () => {});
    await localConnectDB();

    assert.equal(connectionOptions.autoIndex, true);
    assert.equal(connectionOptions.autoCreate, true);
    assert.equal(Object.hasOwn(connectionOptions, 'tls'), false);
  } finally {
    process.env.MONGO_URI = atlasUri;
    delete require.cache[dbModulePath];
    require('../config/db');
  }
});
