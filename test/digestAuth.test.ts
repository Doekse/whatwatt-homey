import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDigestHeader, parseDigestChallenge } from '../lib/local/digestAuth';
import { createAuthenticatedFetch } from '../lib/local/authentication';
import { startDeviceServer } from './helpers/device-server';

test('buildDigestHeader matches the RFC 2617 section 3.5 test vector', () => {
  const challenge = parseDigestChallenge(
    'Digest realm="testrealm@host.com", qop="auth,auth-int", '
    + 'nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", opaque="5ccc069c403ebaf9f0171e9517f40e41"',
  );
  assert.ok(challenge);
  const header = buildDigestHeader({
    username: 'Mufasa',
    password: 'Circle Of Life',
    method: 'GET',
    uri: '/dir/index.html',
    challenge,
    nonceCount: 1,
    cnonce: '0a4f113b',
  });
  assert.match(header, /response="6629fae49393a05397450978507c4ef1"/);
  assert.match(header, /nc=00000001/);
  assert.match(header, /opaque="5ccc069c403ebaf9f0171e9517f40e41"/);
});

test('parseDigestChallenge rejects non-Digest and incomplete headers', () => {
  assert.equal(parseDigestChallenge(null), null);
  assert.equal(parseDigestChallenge('Basic realm="x"'), null);
  assert.equal(parseDigestChallenge('Digest realm="x"'), null);
});

test('Digest fetch reuses the challenge: first call needs a retry, later calls do not', async () => {
  const server = await startDeviceServer({ auth: 'digest', password: 'pw' });
  try {
    const fetchFn = createAuthenticatedFetch('', 'pw', 'digest');
    const url = `http://127.0.0.1:${server.port}/api/v1/system`;
    assert.equal((await fetchFn(url)).status, 200);
    assert.equal(server.state.requests.length, 2);
    assert.equal((await fetchFn(url)).status, 200);
    assert.equal(server.state.requests.length, 3);
    // Distinct nonce counts: the third request is nc=00000002.
    assert.match(server.state.authHeaders[2], /nc=00000002/);
  } finally {
    await server.close();
  }
});

test('Digest fetch returns 401 once for a wrong password instead of looping', async () => {
  const server = await startDeviceServer({ auth: 'digest', password: 'pw' });
  try {
    const fetchFn = createAuthenticatedFetch('', 'wrong', 'digest');
    const res = await fetchFn(`http://127.0.0.1:${server.port}/api/v1/system`);
    assert.equal(res.status, 401);
    assert.equal(server.state.requests.length, 2);
  } finally {
    await server.close();
  }
});
