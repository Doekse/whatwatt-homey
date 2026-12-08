import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDevice, createDriver, DEFAULT_CAPABILITIES, type StubInit,
} from './helpers/homey-stub';
import WhatWattDevice from '../lib/WhatWattDevice';
import WhatWattDriver from '../lib/WhatWattDriver';
import type { LiveData } from '../lib/common/types';
import { startDeviceServer, waitFor, SYSTEM } from './helpers/device-server';

const LIVE: LiveData = {
  P_In: 1.5,
  P_Out: 0.25,
  P_P1_In: 0.5,
  P_P2_In: 0.5,
  P_P3_In: 0.5,
  P_P1_Out: 0.125,
  P_P2_Out: 0.125,
  P_P3_Out: 0,
  V_P1: 230,
  V_P2: 231,
  V_P3: 232,
  I_P1: 1,
  I_P2: 2,
  I_P3: 3,
  E_In: 100,
  E_Out: 10,
  E_In_T1: 60,
  E_In_T2: 40,
  E_Out_T1: 6,
  E_Out_T2: 4,
  rP_In: 0.3,
  rP_Out: 0.1,
  PF: 0.98,
};

function newDevice(init: StubInit = {}) {
  const driver = createDriver(WhatWattDriver);
  return createDevice(WhatWattDevice, {
    driver, store: { address: '127.0.0.1', port: 1 }, settings: { timeout: 2000 }, ...init,
  });
}

test('live data maps to capabilities (SSE values are kW and converted to W)', async () => {
  const device = newDevice({ settings: { _setupCompleted: true } });
  await device['onLiveData'](LIVE);
  assert.deepEqual(device.capabilityValues, {
    measure_power: 1250,
    'measure_power.phase1': 375,
    'measure_power.phase2': 375,
    'measure_power.phase3': 500,
    measure_voltage: 230,
    'measure_voltage.phase2': 231,
    'measure_voltage.phase3': 232,
    measure_current: 1,
    'measure_current.phase2': 2,
    'measure_current.phase3': 3,
    meter_power: 100,
    'meter_power.exported': 10,
    'meter_power.imported_tariff1': 60,
    'meter_power.imported_tariff2': 40,
    'meter_power.exported_tariff1': 6,
    'meter_power.exported_tariff2': 4,
    measure_power_reactive_in: 300,
    measure_power_reactive_out: 100,
    measure_power_factor: 0.98,
  });
});

test('live data adds a missing capability when data first appears', async () => {
  const device = newDevice({ settings: { _setupCompleted: true }, capabilities: [] });
  await device['onLiveData']({ V_P2: 231 });
  assert.deepEqual([...device.capabilities], ['measure_voltage.phase2']);
});

test('live data is ignored until setup has completed', async () => {
  const device = newDevice();
  await device['onLiveData'](LIVE);
  assert.deepEqual(device.capabilityValues, {});
});

test('live data is ignored for a deleted device', async () => {
  const device = newDevice({ settings: { _setupCompleted: true } });
  await device.onDeleted();
  await device['onLiveData'](LIVE);
  assert.deepEqual(device.capabilityValues, {});
});

test('live data without power fields writes no power values', async () => {
  const device = newDevice({ settings: { _setupCompleted: true } });
  await device['onLiveData']({});
  assert.deepEqual(device.capabilityValues, {});
});

test('setup keeps the power capabilities even when the report has no power fields', async () => {
  const server = await startDeviceServer({ report: { report: {} } });
  const device = newDevice({ store: { address: '127.0.0.1', port: server.port } });
  try {
    await device['syncCapabilities']();
    for (const id of ['measure_power', 'measure_power.phase1', 'measure_power.phase2', 'measure_power.phase3']) {
      assert.ok(device.capabilities.has(id), id);
      assert.equal(device.capabilityValues[id], 0);
    }
  } finally {
    await server.close();
  }
});

test('setup reads the REST report and fills every capability', async () => {
  const server = await startDeviceServer({});
  const device = newDevice({ store: { address: '127.0.0.1', port: server.port } });
  try {
    await device['syncCapabilities']();
    assert.equal(device.capabilityValues.measure_power, 1250);
    assert.equal(device.capabilityValues.measure_voltage, 230);
    assert.equal(device.capabilityValues['meter_power.exported_tariff2'], 4);
    assert.equal(device.capabilityValues.measure_power_factor, 0.98);
    assert.equal(device.getSetting('_setupCompleted'), true);
    assert.deepEqual([...device.capabilities].sort(), [...DEFAULT_CAPABILITIES].sort());
  } finally {
    await server.close();
  }
});

test('meter information from /system is written to device settings', async () => {
  const server = await startDeviceServer({});
  const device = newDevice({ store: { address: '127.0.0.1', port: server.port } });
  try {
    await device['syncInfo']();
    assert.deepEqual(device.settings, {
      timeout: 2000,
      device_id: SYSTEM.device?.id,
      device_model: 'whatwatt Go',
      device_firmware: '1.10.0',
      meter_interface: 'MEP',
      meter_id: 'M1',
      meter_manufacturer: 'ACME',
      meter_type: '3ph',
      meter_model: 'X1',
      meter_protocol: 'DLMS',
      meter_protocol_version: '1.0',
      meter_report_interval: '1 second(s)',
    });
  } finally {
    await server.close();
  }
});

test('onInit marks the device unavailable when it is unreachable', async () => {
  const device = newDevice();
  await device.onInit();
  assert.deepEqual(device.availability, {
    available: false, reason: 'Device unreachable - check network connection and IP address',
  });
});

test('onInit recovers when discovery reports a new address, and persists it', async () => {
  const server = await startDeviceServer({ liveChunks: ['event: live\ndata: {"V_P1":230}\n\n'] });
  const driver = createDriver(WhatWattDriver, {
    discoveryResults: { a: { id: 'ABC123', address: '127.0.0.1', port: server.port } },
  });
  const device = newDevice({ driver, settings: { _setupCompleted: true, timeout: 2000 } });
  try {
    await device.onInit();
    await waitFor(() => device.capabilityValues.measure_voltage === 230);
    assert.equal(device.store.port, server.port);
    assert.equal(device.store.address, '127.0.0.1');
    assert.equal(device.availability?.available, true);
  } finally {
    await device.onUninit();
    await server.close();
  }
});

test('onInit connects the stream when the device is reachable', async () => {
  const server = await startDeviceServer({
    auth: 'digest', password: 'pw', liveChunks: ['event: live\ndata: {"V_P1":229}\n\n'],
  });
  const device = newDevice({ store: { address: '127.0.0.1', port: server.port }, settings: { _setupCompleted: true, timeout: 2000 } });
  await device.homey.settings.set('password_ABC123', 'pw');
  try {
    await device.onInit();
    await waitFor(() => device.capabilityValues.measure_voltage === 229);
    assert.equal(device.availability?.available, true);
  } finally {
    await device.onUninit();
    await server.close();
  }
});

test('onSettings returns a message only when connection settings changed', async () => {
  const server = await startDeviceServer({});
  const device = newDevice({ store: { address: '127.0.0.1', port: server.port } });
  try {
    assert.equal(await device.onSettings({ oldSettings: {}, newSettings: {}, changedKeys: ['other'] }), undefined);
    assert.equal(
      await device.onSettings({ oldSettings: {}, newSettings: { timeout: 5000 }, changedKeys: ['timeout'] }),
      'Connection settings updated successfully',
    );
    await assert.rejects(
      newDevice().onSettings({ oldSettings: {}, newSettings: {}, changedKeys: ['https'] }),
      /Failed to update connection settings: Failed to connect to whatwatt Go device/,
    );
  } finally {
    await server.close();
  }
});

test('the https setting reaches the connection test, and a settings change tests with the new value', async () => {
  const server = await startDeviceServer({});
  const store = { address: '127.0.0.1', port: server.port };
  try {
    // Stored https=true against a plain-HTTP device: the connection test now fails.
    await assert.rejects(newDevice({ store, settings: { https: true, timeout: 2000 } })['testConnection']());
    // Turning https off must test over http (new value), not the still-stored true.
    const device = newDevice({ store, settings: { https: true, timeout: 2000 } });
    assert.equal(
      await device.onSettings({ oldSettings: {}, newSettings: { https: false }, changedKeys: ['https'] }),
      'Connection settings updated successfully',
    );
  } finally {
    await server.close();
  }
});
