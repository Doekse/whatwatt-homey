'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createDevice } = require('./helpers/homey-stub');
const WhatwattDevice = require('../drivers/whatwatt-go/device');
const { setupCapability, updateCapability, updateMeterInformation } = require('../lib/utils');

const newDevice = (init) => createDevice(WhatwattDevice, init);

test('setupCapability removes a capability that has no initial data', async () => {
  const device = newDevice();
  await setupCapability(device, 'measure_voltage', null);
  assert.equal(device.hasCapability('measure_voltage'), false);
  // Removing an already missing capability is a no-op.
  await setupCapability(device, 'measure_voltage', undefined);
  assert.equal(device.hasCapability('measure_voltage'), false);
});

test('setupCapability adds and initialises a capability when data exists', async () => {
  const device = newDevice({ capabilities: [] });
  await setupCapability(device, 'measure_voltage', 230);
  assert.equal(device.hasCapability('measure_voltage'), true);
  assert.equal(device.getCapabilityValue('measure_voltage'), 230);
});

test('setupCapability and updateCapability validate their arguments', async () => {
  await assert.rejects(setupCapability(null, 'x', 1), /Invalid device parameter/);
  await assert.rejects(setupCapability({}, '', 1), /Invalid capability parameter/);
  await assert.rejects(updateCapability(null, 'x', 1), /Invalid device parameter/);
  await assert.rejects(updateCapability({}, 5, 1), /Invalid capability parameter/);
});

test('updateCapability skips null values and unchanged values', async () => {
  const device = newDevice();
  const writes = [];
  const original = device.setCapabilityValue.bind(device);
  device.setCapabilityValue = async (id, value) => { writes.push([id, value]); return original(id, value); };

  await updateCapability(device, 'measure_voltage', null);
  await updateCapability(device, 'measure_voltage', 230);
  await updateCapability(device, 'measure_voltage', 230);
  assert.deepEqual(writes, [['measure_voltage', 230]]);
});

test('updateCapability does nothing for a deleted device', async () => {
  const device = newDevice();
  device._isDeleted = true;
  await updateCapability(device, 'measure_voltage', 230);
  assert.equal(device.getCapabilityValue('measure_voltage'), null);
});

test('updateMeterInformation falls back to report meter data, then "Unknown"', async () => {
  const device = newDevice();
  await updateMeterInformation(
    device,
    { device: { id: 'D1' }, meter: { report_interval: 5 } },
    { meter: { vendor: 'Vend', id: 'RM' } },
  );
  assert.deepEqual(device.settings, {
    device_id: 'D1',
    device_model: 'Unknown',
    device_firmware: 'Unknown',
    meter_interface: 'Unknown',
    meter_id: 'RM',
    meter_manufacturer: 'Vend',
    meter_type: 'Unknown',
    meter_model: 'Unknown',
    meter_protocol: 'Unknown',
    meter_protocol_version: 'Unknown',
    meter_report_interval: '5 second(s)',
  });
  await assert.rejects(updateMeterInformation(device, null, null), /Invalid systemInfo parameter/);
});
