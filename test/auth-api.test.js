'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { detectAuthScheme } = require('../lib/authentication');
const WhatwattAPI = require('../lib/whatwattapi');
const { startDeviceServer, SYSTEM } = require('./helpers/device-server');

async function withServer(opts, fn) {
  const server = await startDeviceServer(opts);
  try {
    await fn(server);
  } finally {
    await server.close();
  }
}

test('detectAuthScheme returns null when the probe succeeds without auth', async () => {
  await withServer({}, async (s) => {
    assert.equal(await detectAuthScheme('127.0.0.1', s.port), null);
  });
});

test('detectAuthScheme reads Basic from the WWW-Authenticate header', async () => {
  await withServer({ auth: 'basic', password: 'pw' }, async (s) => {
    assert.equal(await detectAuthScheme('127.0.0.1', s.port), 'basic');
  });
});

test('detectAuthScheme reads Digest from the WWW-Authenticate header', async () => {
  await withServer({ auth: 'digest', password: 'pw' }, async (s) => {
    assert.equal(await detectAuthScheme('127.0.0.1', s.port), 'digest');
  });
});

test('detectAuthScheme falls back to digest for an unknown scheme', async () => {
  await withServer({ auth: 'Bearer realm="x"', password: 'pw' }, async (s) => {
    assert.equal(await detectAuthScheme('127.0.0.1', s.port), 'digest');
  });
});

test('detectAuthScheme rejects when the host is unreachable', async () => {
  await assert.rejects(detectAuthScheme('127.0.0.1', 1, false, 2000));
});

test('API without a password never probes and sends no auth header', async () => {
  await withServer({}, async (s) => {
    const api = new WhatwattAPI({ host: '127.0.0.1', port: s.port });
    assert.deepEqual(await api.getSystemInfo(), SYSTEM);
    assert.deepEqual(s.state.requests, ['GET /api/v1/system']);
  });
});

test('API with a password against an open device sends plain requests', async () => {
  await withServer({}, async (s) => {
    const api = new WhatwattAPI({ host: '127.0.0.1', port: s.port, password: 'pw' });
    assert.deepEqual(await api.getSystemInfo(), SYSTEM);
    // Probe plus the real request, both unauthenticated.
    assert.deepEqual(s.state.requests, ['GET /api/v1/system', 'GET /api/v1/system']);
  });
});

test('API authenticates with Basic using an empty username', async () => {
  await withServer({ auth: 'basic', password: 'pw' }, async (s) => {
    const api = new WhatwattAPI({ host: '127.0.0.1', port: s.port, password: 'pw' });
    assert.deepEqual(await api.getSystemInfo(), SYSTEM);
    assert.equal(s.state.authHeaders.at(-1), `Basic ${Buffer.from(':pw').toString('base64')}`);
  });
});

test('API authenticates with Digest using an empty username', async () => {
  await withServer({ auth: 'digest', password: 'pw' }, async (s) => {
    const api = new WhatwattAPI({ host: '127.0.0.1', port: s.port, password: 'pw' });
    assert.deepEqual(await api.getSystemInfo(), SYSTEM);
    assert.ok(s.state.authHeaders.at(-1).startsWith('Digest '));
  });
});

test('API maps a wrong password to an unauthorized error', async () => {
  await withServer({ auth: 'digest', password: 'pw' }, async (s) => {
    const api = new WhatwattAPI({ host: '127.0.0.1', port: s.port, password: 'wrong' });
    await assert.rejects(api.getSystemInfo(), (err) => {
      assert.equal(err.isUnauthorized, true);
      assert.equal(err.statusCode, 401);
      assert.equal(err.message, 'Failed to get system info: Unauthorized - Check credentials');
      return true;
    });
  });
});

test('API maps other failures to descriptive errors', async () => {
  await withServer({}, async (s) => {
    const api = new WhatwattAPI({ host: '127.0.0.1', port: s.port });
    await assert.rejects(api._apiCall('GET', '/missing', undefined, 'Oops'), {
      message: 'Oops: Endpoint not found or disabled',
    });
  });
  const api = new WhatwattAPI({ host: '127.0.0.1', port: 1, timeout: 2000 });
  await assert.rejects(api.getReport(), /Failed to get meter report: .+/);
});

test('API requires a host', () => {
  assert.throws(() => new WhatwattAPI({}), /Host is required/);
});

test('testDeviceConnection resolves true/false instead of throwing', async () => {
  await withServer({ auth: 'digest', password: 'pw' }, async (s) => {
    const cfg = { host: '127.0.0.1', port: s.port };
    assert.equal(await WhatwattAPI.testDeviceConnection(cfg, 'pw'), true);
    assert.equal(await WhatwattAPI.testDeviceConnection(cfg, 'wrong'), false);
    assert.equal(await WhatwattAPI.testDeviceConnection(cfg, ''), false);
  });
  assert.equal(await WhatwattAPI.testDeviceConnection({ host: '127.0.0.1', port: 1 }, '', 2000), false);
});
