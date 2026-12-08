'use strict';

/**
 * Minimal stand-in for the `homey` module so app code can be loaded under plain Node.
 * Install it by requiring this file before anything that does `require('homey')`.
 */

const Module = require('module');

/** Capabilities a freshly paired whatwatt Go device has (from driver.compose.json). */
const DEFAULT_CAPABILITIES = [
  'measure_power', 'measure_power.phase1', 'measure_power.phase2', 'measure_power.phase3',
  'measure_voltage', 'measure_voltage.phase2', 'measure_voltage.phase3',
  'measure_current', 'measure_current.phase2', 'measure_current.phase3',
  'meter_power', 'meter_power.exported',
  'meter_power.imported_tariff1', 'meter_power.imported_tariff2',
  'meter_power.exported_tariff1', 'meter_power.exported_tariff2',
  'measure_power_reactive_in', 'measure_power_reactive_out', 'measure_power_factor',
];

/** Fake ManagerSettings plus the timer functions the app calls on `this.homey`. */
function createHomey() {
  const values = new Map();
  return {
    settings: {
      get: (key) => (values.has(key) ? values.get(key) : null),
      set: async (key, value) => { values.set(key, value); },
      unset: async (key) => { values.delete(key); },
    },
    setTimeout: (fn, ms) => setTimeout(fn, ms).unref(),
    clearTimeout: (t) => clearTimeout(t),
    setInterval: (fn, ms) => setInterval(fn, ms).unref(),
    clearInterval: (t) => clearInterval(t),
  };
}

class App {

  constructor() {
    this.homey = createHomey();
    this.logs = [];
  }

  log(...args) { this.logs.push(args); }

  error(...args) { this.logs.push(args); }

}

class Driver {

  constructor() {
    const init = Driver.nextInit || {};
    Driver.nextInit = null;
    this.homey = init.homey || createHomey();
    this.discoveryResults = init.discoveryResults || {};
    this.logs = [];
  }

  log(...args) { this.logs.push(args); }

  error(...args) { this.logs.push(args); }

  getDiscoveryStrategy() {
    return { getDiscoveryResults: () => this.discoveryResults };
  }

}

class Device {

  constructor() {
    const init = Device.nextInit || {};
    Device.nextInit = null;
    this.homey = init.homey || createHomey();
    this.driver = init.driver;
    this.data = init.data || { id: 'ABC123' };
    this.store = { ...(init.store || {}) };
    this.settings = { ...(init.settings || {}) };
    this.capabilities = new Set(init.capabilities || DEFAULT_CAPABILITIES);
    this.capabilityValues = {};
    this.logs = [];
    this.availability = null;
  }

  log(...args) { this.logs.push(args); }

  error(...args) { this.logs.push(args); }

  getName() { return 'whatwatt Go'; }

  getData() { return this.data; }

  getStore() { return this.store; }

  async setStoreValue(key, value) { this.store[key] = value; }

  getSettings() { return this.settings; }

  getSetting(key) { return this.settings[key]; }

  async setSettings(values) { Object.assign(this.settings, values); }

  hasCapability(id) { return this.capabilities.has(id); }

  async addCapability(id) { this.capabilities.add(id); }

  async removeCapability(id) { this.capabilities.delete(id); }

  getCapabilityValue(id) { return this.capabilityValues[id] ?? null; }

  async setCapabilityValue(id, value) { this.capabilityValues[id] = value; }

  async setAvailable() { this.availability = { available: true }; }

  async setUnavailable(reason) { this.availability = { available: false, reason }; }

}

const stub = { App, Driver, Device };

const originalLoad = Module._load;
Module._load = function load(request, ...rest) {
  if (request === 'homey') return stub;
  return originalLoad.call(this, request, ...rest);
};

/** Creates a device instance whose constructor sees the given store/settings/etc. */
function createDevice(DeviceClass, init = {}) {
  Device.nextInit = init;
  return new DeviceClass();
}

/** Creates a driver instance with optional discovery results. */
function createDriver(DriverClass, init = {}) {
  Driver.nextInit = init;
  return new DriverClass();
}

module.exports = { createDevice, createDriver, createHomey, DEFAULT_CAPABILITIES };
