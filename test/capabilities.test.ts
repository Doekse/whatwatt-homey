import test from 'node:test';
import assert from 'node:assert/strict';
import { createDevice, type StubInit } from './helpers/homey-stub';
import WhatWattDevice from '../lib/WhatWattDevice';

const newDevice = (init?: StubInit) => createDevice(WhatWattDevice, init);

test('updateCapability (removeWhenMissing) removes a capability that has no initial data', async () => {
  const device = newDevice();
  await device['updateCapability']('measure_voltage', null, { removeWhenMissing: true });
  assert.equal(device.hasCapability('measure_voltage'), false);
  // Removing an already missing capability is a no-op.
  await device['updateCapability']('measure_voltage', undefined, { removeWhenMissing: true });
  assert.equal(device.hasCapability('measure_voltage'), false);
});

test('updateCapability (removeWhenMissing) adds and initialises a capability when data exists', async () => {
  const device = newDevice({ capabilities: [] });
  await device['updateCapability']('measure_voltage', 230);
  assert.equal(device.hasCapability('measure_voltage'), true);
  assert.equal(device.getCapabilityValue('measure_voltage'), 230);
});

test('updateCapability skips null values and unchanged values', async () => {
  const device = newDevice();
  const writes: unknown[][] = [];
  const original = device.setCapabilityValue.bind(device);
  device.setCapabilityValue = async (id: string, value: unknown) => { writes.push([id, value]); return original(id, value); };

  await device['updateCapability']('measure_voltage', null);
  await device['updateCapability']('measure_voltage', 230);
  await device['updateCapability']('measure_voltage', 230);
  assert.deepEqual(writes, [['measure_voltage', 230]]);
});

test('updateCapability does nothing for a deleted device', async () => {
  const device = newDevice();
  device['isDeleted'] = true;
  await device['updateCapability']('measure_voltage', 230);
  assert.equal(device.getCapabilityValue('measure_voltage'), null);
});

test('setDeviceInfo and setMeterInfo fall back to "Unknown" for missing system info', async () => {
  const device = newDevice();
  await device['setDeviceInfo']({ id: 'D1' });
  await device['setMeterInfo']({ report_interval: 5 });
  assert.deepEqual(device.settings, {
    device_id: 'D1',
    device_model: 'Unknown',
    device_firmware: 'Unknown',
    meter_interface: 'Unknown',
    meter_id: 'Unknown',
    meter_manufacturer: 'Unknown',
    meter_type: 'Unknown',
    meter_model: 'Unknown',
    meter_protocol: 'Unknown',
    meter_protocol_version: 'Unknown',
    meter_report_interval: '5 second(s)',
  });
});
