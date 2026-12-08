import test from 'node:test';
import assert from 'node:assert/strict';
import type PairSession from 'homey/lib/PairSession';
import { createDevice, createDriver, DEFAULT_CAPABILITIES } from './helpers/homey-stub';
import WhatWattDevice from '../lib/WhatWattDevice';
import WhatWattDriver, { formatDeviceName } from '../lib/WhatWattDriver';
import refreshDeviceIP from '../lib/common/ipRefresh';
import { startDeviceServer, waitFor } from './helpers/device-server';

/** Records handlers and views like a Homey PairSession. */
function fakeSession() {
  const handlers: Record<string, (...args: any[]) => Promise<any>> = {};
  const views: string[] = [];
  const session = {
    handlers,
    views,
    setHandler: (name: string, fn: (...args: any[]) => Promise<any>) => { handlers[name] = fn; },
    showView: async (id: string) => { views.push(id); },
  };
  return Object.assign(session, { asPairSession: () => session as unknown as PairSession });
}

const discovery = (extra?: Record<string, unknown>) => ({
  a: {
    id: 'ABC123', name: 'whatwatt Go ABC123 WebUI', address: '127.0.0.1', port: 8080, ...extra,
  },
});

test('formatDeviceName strips the WebUI suffix and falls back to the id tail', () => {
  assert.equal(formatDeviceName({ id: 'ABC123', name: 'Meter WebUI' }), 'Meter');
  assert.equal(formatDeviceName({ id: 'ABCDEF123456' }), 'whatwatt Go 123456');
  assert.equal(formatDeviceName({}), 'whatwatt Go ');
  assert.equal(formatDeviceName(null), 'whatwatt Go');
});

test('onPairListDevices turns discovery results into device objects', async () => {
  const driver = createDriver(WhatWattDriver, { discoveryResults: discovery() });
  assert.deepEqual(await driver.onPairListDevices(), [{
    name: 'whatwatt Go ABC123',
    data: { id: 'ABC123' },
    store: { address: '127.0.0.1', port: 8080 },
    settings: {},
  }]);
  const noPort = createDriver(WhatWattDriver, { discoveryResults: discovery({ port: undefined }) });
  assert.equal((await noPort.onPairListDevices())[0].store.port, 80);
});

test('pairing skips the password view when the device is open', async () => {
  const server = await startDeviceServer({});
  const driver = createDriver(WhatWattDriver, { discoveryResults: discovery({ port: server.port }) });
  const session = fakeSession();
  try {
    await driver.onPair(session.asPairSession());
    await session.handlers.showView('loading');
    assert.deepEqual(session.views, ['add_whatwatt_devices']);
    await session.handlers.showView('add_whatwatt_devices');
    assert.equal(driver.homey.settings.get('password_ABC123'), null);
  } finally {
    await server.close();
  }
});

test('pairing asks for the password when the device is protected, then stores it', async () => {
  const server = await startDeviceServer({ auth: 'digest', password: 'pw' });
  const driver = createDriver(WhatWattDriver, { discoveryResults: discovery({ port: server.port }) });
  const session = fakeSession();
  try {
    await driver.onPair(session.asPairSession());
    await session.handlers.showView('loading');
    assert.deepEqual(session.views, ['pair_password']);

    assert.deepEqual(await session.handlers.test_password(), { success: false, message: 'Password is incorrect or connection failed' });
    await session.handlers.password_entered({ password: '  pw ' });
    assert.deepEqual(await session.handlers.test_password(), { success: true });

    assert.equal(driver.homey.settings.get('password_ABC123'), null);
    await session.handlers.showView('add_whatwatt_devices');
    assert.equal(driver.homey.settings.get('password_ABC123'), 'pw');
  } finally {
    await server.close();
  }
});

test('pairing test_password needs a selected device', async () => {
  const driver = createDriver(WhatWattDriver);
  const session = fakeSession();
  await driver.onPair(session.asPairSession());
  assert.deepEqual(await session.handlers.test_password(), { success: false, message: 'No device selected' });
  await session.handlers.showView('loading');
  assert.deepEqual(session.views, []);
});

test('pairing falls back to the password view when the device is unreachable', async () => {
  const driver = createDriver(WhatWattDriver, { discoveryResults: discovery({ port: 1 }) });
  const session = fakeSession();
  await driver.onPair(session.asPairSession());
  await session.handlers.showView('loading');
  assert.deepEqual(session.views, ['pair_password']);
});

test('refreshDeviceIP reports and persists a changed address', async () => {
  const driver = createDriver(WhatWattDriver, { discoveryResults: discovery({ address: '10.0.0.9', port: 81 }) });
  const device = createDevice(WhatWattDevice, { driver, store: { address: '10.0.0.5', port: 80 } });
  assert.deepEqual(await refreshDeviceIP(device, driver), {
    success: true, ipUpdated: true, connectionHost: '10.0.0.9', connectionPort: 81, found: true,
  });
  assert.deepEqual(device.store, { address: '10.0.0.9', port: 81 });
});

test('refreshDeviceIP keeps the stored address when nothing changed or nothing was found', async () => {
  const same = createDriver(WhatWattDriver, { discoveryResults: discovery({ address: '10.0.0.5', port: 80 }) });
  const device = createDevice(WhatWattDevice, { driver: same, store: { address: '10.0.0.5' } });
  assert.deepEqual(await refreshDeviceIP(device, same), {
    success: true, ipUpdated: false, connectionHost: '10.0.0.5', connectionPort: 80, found: true,
  });

  const none = createDriver(WhatWattDriver);
  const other = createDevice(WhatWattDevice, { driver: none, store: { address: '10.0.0.5', port: 8080 } });
  assert.deepEqual(await refreshDeviceIP(other, none), {
    success: true, ipUpdated: false, connectionHost: '10.0.0.5', connectionPort: 8080, found: false,
  });
});

test('refreshDeviceIP returns a failure result when discovery throws', async () => {
  const driver = createDriver(WhatWattDriver);
  driver.getDiscoveryStrategy = () => { throw new Error('boom'); };
  const device = createDevice(WhatWattDevice, { driver, store: { address: '10.0.0.5' } });
  assert.deepEqual(await refreshDeviceIP(device, driver), {
    success: false, error: 'boom', connectionHost: '10.0.0.5', connectionPort: 80, found: false,
  });
});

test('repair sets up a protected device again and restarts the stream', async () => {
  const server = await startDeviceServer({
    auth: 'digest', password: 'pw', liveChunks: ['event: live\ndata: {"V_P1":228}\n\n'],
  });
  const driver = createDriver(WhatWattDriver, {
    discoveryResults: discovery({ port: server.port }),
  });
  // Stored port is stale; repair must find the new one via discovery.
  const device = createDevice(WhatWattDevice, {
    driver,
    homey: driver.homey,
    store: { address: '127.0.0.1', port: 1 },
    settings: { timeout: 2000 },
    capabilities: [],
  });
  const session = fakeSession();
  try {
    await driver.onRepair(session.asPairSession(), device);

    assert.deepEqual(await session.handlers.repair_device(), { success: false, message: 'Password is incorrect or connection failed' });
    assert.equal(driver.homey.settings.get('password_ABC123'), null);

    await session.handlers.password_entered({ password: 'pw' });
    assert.deepEqual(await session.handlers.repair_device(), { success: true, message: 'Device repaired successfully' });

    assert.equal(driver.homey.settings.get('password_ABC123'), 'pw');
    assert.equal(device.store.port, server.port);
    assert.equal(device.getSetting('_setupCompleted'), true);
    assert.equal(device.getSetting('device_firmware'), '1.10.0');
    assert.deepEqual([...device.capabilities].sort(), [...DEFAULT_CAPABILITIES].sort());
    assert.equal(device.getCapabilityValue('measure_power'), 1250);

    await waitFor(() => device.getCapabilityValue('measure_voltage') === 228);
    assert.equal(device.availability?.available, true);
  } finally {
    await device.onUninit();
    await server.close();
  }
});

test('repair with an empty password removes the stored password', async () => {
  const server = await startDeviceServer({});
  const driver = createDriver(WhatWattDriver);
  const device = createDevice(WhatWattDevice, {
    driver, homey: driver.homey, store: { address: '127.0.0.1', port: server.port }, settings: { timeout: 2000 },
  });
  await driver.homey.settings.set('password_ABC123', 'old');
  const session = fakeSession();
  try {
    await driver.onRepair(session.asPairSession(), device);
    const result = await session.handlers.repair_device();
    assert.equal(result.success, true);
    assert.equal(driver.homey.settings.get('password_ABC123'), null);
  } finally {
    await device.onUninit();
    await server.close();
  }
});

test('repair reuses the stream: an existing one is stopped before the new one starts', async () => {
  const server = await startDeviceServer({ liveChunks: [] });
  const driver = createDriver(WhatWattDriver);
  const device = createDevice(WhatWattDevice, {
    driver, homey: driver.homey, store: { address: '127.0.0.1', port: server.port }, settings: { timeout: 2000 },
  });
  const session = fakeSession();
  try {
    await device.onInit();
    await waitFor(() => server.state.liveConnections === 1);
    const first = device['eventStream'];
    await driver.onRepair(session.asPairSession(), device);
    await session.handlers.repair_device();
    await waitFor(() => server.state.liveConnections === 2);
    assert.notEqual(device['eventStream'], first);
    assert.equal(first?.['isConnected'], false);
  } finally {
    await device.onUninit();
    await server.close();
  }
});
