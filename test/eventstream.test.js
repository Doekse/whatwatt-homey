'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const WhatwattEventStream = require('../lib/eventstream');
const { startDeviceServer, waitFor } = require('./helpers/device-server');

/** Homey timer fake that records scheduled timeouts instead of running them. */
function fakeHomey() {
  const timeouts = [];
  return {
    timeouts,
    setTimeout: (fn, delay) => { timeouts.push({ fn, delay }); return timeouts.length; },
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
  };
}

function createStream(port, homey, extra = {}) {
  const calls = {
    data: [], connect: 0, error: [], disconnect: 0,
  };
  const stream = new WhatwattEventStream({
    homey,
    host: '127.0.0.1',
    port,
    onData: (d) => calls.data.push(d),
    onConnect: () => { calls.connect++; },
    onError: (e) => calls.error.push(e),
    onDisconnect: () => { calls.disconnect++; },
    ...extra,
  });
  return { stream, calls };
}

test('delivers live events split across chunks and ignores other events', async () => {
  const server = await startDeviceServer({
    liveChunks: [
      'event: live\ndata: {"P_In":1.5,',
      '"P_Out":0.5}\n\nevent: other\ndata: {"x":1}\n\n',
      'event: live\ndata: not-json\n\nevent: live\ndata: {"V_P1":230}\n\n',
    ],
  });
  const { stream, calls } = createStream(server.port, fakeHomey());
  try {
    stream.start();
    await waitFor(() => calls.data.length === 2);
    assert.deepEqual(calls.data, [{ P_In: 1.5, P_Out: 0.5 }, { V_P1: 230 }]);
    assert.equal(calls.connect, 1);
    assert.equal(stream.isStreamConnected(), true);
  } finally {
    stream.stop();
    await server.close();
  }
  assert.equal(calls.disconnect, 1);
  assert.equal(stream.isStreamConnected(), false);
});

test('authenticates the stream with Digest when a password is set', async () => {
  const server = await startDeviceServer({
    auth: 'digest', password: 'pw', liveChunks: ['event: live\ndata: {"V_P1":1}\n\n'],
  });
  const { stream, calls } = createStream(server.port, fakeHomey(), { password: 'pw' });
  try {
    stream.start();
    await waitFor(() => calls.data.length === 1);
    assert.equal(server.state.liveConnections, 1);
  } finally {
    stream.stop();
    await server.close();
  }
});

test('a 401 reports an unauthorized error and schedules a reconnect', async () => {
  const server = await startDeviceServer({ auth: 'digest', password: 'pw' });
  const homey = fakeHomey();
  const { stream, calls } = createStream(server.port, homey, { password: 'wrong' });
  try {
    await stream.start();
    assert.equal(calls.error.length, 1);
    assert.equal(calls.error[0].isUnauthorized, true);
    assert.equal(calls.connect, 0);
    assert.deepEqual(homey.timeouts.map((t) => t.delay), [5000]);
  } finally {
    await server.close();
  }
});

test('connection failures back off linearly up to 5x and stop after 10 attempts', async () => {
  const homey = fakeHomey();
  const { stream, calls } = createStream(1, homey);
  for (let i = 0; i < 12; i++) {
    await stream.start();
    const pending = homey.timeouts.at(-1);
    if (pending) stream.reconnectTimer = null;
  }
  assert.equal(calls.error.length, 12);
  assert.deepEqual(homey.timeouts.map((t) => t.delay), [
    5000, 10000, 15000, 20000, 25000, 25000, 25000, 25000, 25000, 25000,
  ]);
});

test('updateSettings restarts only when connection settings change', async () => {
  const server = await startDeviceServer({});
  const { stream } = createStream(server.port, fakeHomey(), { username: undefined, password: undefined });
  let starts = 0;
  stream.start = async () => { starts++; };
  try {
    stream.updateSettings({
      host: '127.0.0.1', port: server.port, https: false, username: undefined, password: undefined,
    });
    assert.equal(starts, 0);
    stream.updateSettings({
      host: '127.0.0.1', port: server.port, https: false, username: '', password: 'new',
    });
    assert.equal(starts, 1);
    assert.equal(stream.password, 'new');
  } finally {
    await server.close();
  }
});

test('getStatus reports the live URL', () => {
  const { stream } = createStream(8080, fakeHomey());
  assert.deepEqual(stream.getStatus(), {
    connected: false, readyState: 0, reconnectAttempts: 0, url: 'http://127.0.0.1:8080/api/v1/live',
  });
});
