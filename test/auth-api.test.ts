import test from 'node:test';
import assert from 'node:assert/strict';
import { detectAuthScheme, resolveFetch } from '../lib/local/authentication';
import WhatWattApi from '../lib/local/api';
import type { WhatWattError } from '../lib/common/types';
import { startDeviceServer, SYSTEM, type DeviceServerOptions } from './helpers/device-server';

async function withServer(
  opts: DeviceServerOptions,
  fn: (server: Awaited<ReturnType<typeof startDeviceServer>>) => Promise<void>,
) {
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
    const api = new WhatWattApi({ host: '127.0.0.1', port: s.port });
    assert.deepEqual(await api.getSystemInfo(), SYSTEM);
    assert.deepEqual(s.state.requests, ['GET /api/v1/system']);
  });
});

test('API with a password against an open device sends plain requests', async () => {
  await withServer({}, async (s) => {
    const api = new WhatWattApi({ host: '127.0.0.1', port: s.port, password: 'pw' });
    assert.deepEqual(await api.getSystemInfo(), SYSTEM);
    // Probe plus the real request, both unauthenticated.
    assert.deepEqual(s.state.requests, ['GET /api/v1/system', 'GET /api/v1/system']);
  });
});

test('API authenticates with Basic using an empty username', async () => {
  await withServer({ auth: 'basic', password: 'pw' }, async (s) => {
    const api = new WhatWattApi({ host: '127.0.0.1', port: s.port, password: 'pw' });
    assert.deepEqual(await api.getSystemInfo(), SYSTEM);
    assert.equal(s.state.authHeaders.slice(-1)[0], `Basic ${Buffer.from(':pw').toString('base64')}`);
  });
});

test('API authenticates with Digest using an empty username', async () => {
  await withServer({ auth: 'digest', password: 'pw' }, async (s) => {
    const api = new WhatWattApi({ host: '127.0.0.1', port: s.port, password: 'pw' });
    assert.deepEqual(await api.getSystemInfo(), SYSTEM);
    assert.ok(s.state.authHeaders.slice(-1)[0].startsWith('Digest '));
  });
});

test('API maps a wrong password to an unauthorized error', async () => {
  await withServer({ auth: 'digest', password: 'pw' }, async (s) => {
    const api = new WhatWattApi({ host: '127.0.0.1', port: s.port, password: 'wrong' });
    await assert.rejects(api.getSystemInfo(), (err: WhatWattError) => {
      assert.equal(err.isUnauthorized, true);
      assert.equal(err.statusCode, 401);
      assert.equal(err.message, 'Failed to get system info: Unauthorized - Check credentials');
      return true;
    });
  });
});

test('API maps other failures to descriptive errors', async () => {
  await withServer({}, async (s) => {
    const api = new WhatWattApi({ host: '127.0.0.1', port: s.port });
    await assert.rejects(api['apiCall']('/missing', 'Oops'), {
      message: 'Oops: Endpoint not found or disabled',
    });
  });
  const api = new WhatWattApi({ host: '127.0.0.1', port: 1, timeout: 2000 });
  await assert.rejects(api.getReport(), /Failed to get meter report: .+/);
});

test('API requires a host', () => {
  assert.throws(() => new WhatWattApi({} as never), /Host is required/);
});

test('testDeviceConnection resolves true/false instead of throwing', async () => {
  await withServer({ auth: 'digest', password: 'pw' }, async (s) => {
    const cfg = { host: '127.0.0.1', port: s.port };
    assert.equal(await WhatWattApi.testDeviceConnection(cfg, 'pw'), true);
    assert.equal(await WhatWattApi.testDeviceConnection(cfg, 'wrong'), false);
    assert.equal(await WhatWattApi.testDeviceConnection(cfg, ''), false);
  });
  assert.equal(await WhatWattApi.testDeviceConnection({ host: '127.0.0.1', port: 1 }, '', 2000), false);
});

test('resolveFetch uses plain fetch without a password or when the device is open', async () => {
  const base = {
    host: '127.0.0.1', https: false, authScheme: 'auto' as const, timeout: 2000,
  };
  await withServer({}, async (s) => {
    const open = await resolveFetch({ ...base, port: s.port, password: 'pw' });
    assert.equal(open.fetchFn, fetch);
    assert.equal(open.scheme, null);
    // No password: never probes, so an unreachable port is fine.
    assert.equal((await resolveFetch({ ...base, port: 1 })).fetchFn, fetch);
  });
});

test('resolveFetch picks an authenticated fetch for a protected device', async () => {
  await withServer({ auth: 'basic', password: 'pw' }, async (s) => {
    const r = await resolveFetch({
      host: '127.0.0.1', port: s.port, https: false, password: 'pw', authScheme: 'auto', timeout: 2000,
    });
    assert.equal(r.scheme, 'basic');
    assert.notEqual(r.fetchFn, fetch);
  });
});

test('testDeviceConnection honours the https option', async () => {
  await withServer({}, async (s) => {
    const cfg = { host: '127.0.0.1', port: s.port };
    assert.equal(await WhatWattApi.testDeviceConnection(cfg, '', 2000), true);
    assert.equal(await WhatWattApi.testDeviceConnection({ ...cfg, https: false }, '', 2000), true);
    // The test server only speaks plain HTTP, so an https attempt must fail.
    assert.equal(await WhatWattApi.testDeviceConnection({ ...cfg, https: true }, '', 2000), false);
  });
});
