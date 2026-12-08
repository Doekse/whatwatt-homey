/**
 * Minimal stand-in for the `homey` module so app code can be loaded under plain Node.
 * Install it by requiring this file before anything that does `require('homey')`.
 */

import Module from 'module';

/** Capabilities a freshly paired whatwatt Go device has (from driver.compose.json). */
export const DEFAULT_CAPABILITIES = [
  'measure_power', 'measure_power.phase1', 'measure_power.phase2', 'measure_power.phase3',
  'measure_voltage', 'measure_voltage.phase2', 'measure_voltage.phase3',
  'measure_current', 'measure_current.phase2', 'measure_current.phase3',
  'meter_power', 'meter_power.exported',
  'meter_power.imported_tariff1', 'meter_power.imported_tariff2',
  'meter_power.exported_tariff1', 'meter_power.exported_tariff2',
  'measure_power_reactive_in', 'measure_power_reactive_out', 'measure_power_factor',
];

/** Fake ManagerSettings plus the timer functions the app calls on `this.homey`. */
export function createHomey() {
  const values = new Map<string, unknown>();
  return {
    settings: {
      get: (key: string) => (values.has(key) ? values.get(key) : null),
      set: async (key: string, value: unknown) => { values.set(key, value); },
      unset: async (key: string) => { values.delete(key); },
    },
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms).unref(),
    clearTimeout: (t: NodeJS.Timeout) => clearTimeout(t),
    setInterval: (fn: () => void, ms: number) => setInterval(fn, ms).unref(),
    clearInterval: (t: NodeJS.Timeout) => clearInterval(t),
  };
}

/** What a test can seed into a stub device or driver. */
export interface StubInit {
  homey?: ReturnType<typeof createHomey>;
  driver?: unknown;
  data?: { id: string };
  store?: Record<string, unknown>;
  settings?: Record<string, unknown>;
  capabilities?: string[];
  discoveryResults?: Record<string, unknown>;
}

/** State the stub device exposes so tests can assert on it. */
export interface StubDeviceState {
  capabilities: Set<string>;
  capabilityValues: Record<string, unknown>;
  availability: { available: boolean; reason?: string } | null;
  store: Record<string, unknown>;
  settings: Record<string, unknown>;
  logs: unknown[][];
}

/** State the stub driver exposes so tests can assert on it. */
export interface StubDriverState {
  discoveryResults: Record<string, unknown>;
  homey: ReturnType<typeof createHomey>;
}

class App {

  homey = createHomey();

  logs: unknown[][] = [];

  log(...args: unknown[]) { this.logs.push(args); }

  error(...args: unknown[]) { this.logs.push(args); }

}

class Driver {

  static nextInit: StubInit | null = null;

  homey: ReturnType<typeof createHomey>;

  discoveryResults: Record<string, unknown>;

  logs: unknown[][] = [];

  constructor() {
    const init = Driver.nextInit || {};
    Driver.nextInit = null;
    this.homey = init.homey || createHomey();
    this.discoveryResults = init.discoveryResults || {};
  }

  log(...args: unknown[]) { this.logs.push(args); }

  error(...args: unknown[]) { this.logs.push(args); }

  getDiscoveryStrategy() {
    return { getDiscoveryResults: () => this.discoveryResults };
  }

}

class Device {

  static nextInit: StubInit | null = null;

  homey: ReturnType<typeof createHomey>;

  driver: unknown;

  data: { id: string };

  store: Record<string, unknown>;

  settings: Record<string, unknown>;

  capabilities: Set<string>;

  capabilityValues: Record<string, unknown> = {};

  logs: unknown[][] = [];

  availability: { available: boolean; reason?: string } | null = null;

  constructor() {
    const init = Device.nextInit || {};
    Device.nextInit = null;
    this.homey = init.homey || createHomey();
    this.driver = init.driver;
    this.data = init.data || { id: 'ABC123' };
    this.store = { ...(init.store || {}) };
    this.settings = { ...(init.settings || {}) };
    this.capabilities = new Set(init.capabilities || DEFAULT_CAPABILITIES);
  }

  log(...args: unknown[]) { this.logs.push(args); }

  error(...args: unknown[]) { this.logs.push(args); }

  getName() { return 'whatwatt Go'; }

  getData() { return this.data; }

  getStore() { return this.store; }

  async setStoreValue(key: string, value: unknown) { this.store[key] = value; }

  getSettings() { return this.settings; }

  getSetting(key: string) { return this.settings[key]; }

  async setSettings(values: Record<string, unknown>) { Object.assign(this.settings, values); }

  hasCapability(id: string) { return this.capabilities.has(id); }

  async addCapability(id: string) { this.capabilities.add(id); }

  async removeCapability(id: string) { this.capabilities.delete(id); }

  getCapabilityValue(id: string) { return this.capabilityValues[id] ?? null; }

  async setCapabilityValue(id: string, value: unknown) { this.capabilityValues[id] = value; }

  async setAvailable() { this.availability = { available: true }; }

  async setUnavailable(reason?: string) { this.availability = { available: false, reason }; }

}

const stub = { App, Driver, Device };

type Loader = (request: string, ...rest: unknown[]) => unknown;
const loaderHost = Module as unknown as { _load: Loader };
const originalLoad = loaderHost._load;
loaderHost._load = function load(this: unknown, request: string, ...rest: unknown[]) {
  if (request === 'homey') return stub;
  return originalLoad.call(this, request, ...rest);
};

/** Creates a device instance whose constructor sees the given store/settings/etc. */
export function createDevice<T>(DeviceClass: new () => T, init: StubInit = {}): T & StubDeviceState {
  Device.nextInit = init;
  return new DeviceClass() as T & StubDeviceState;
}

/** Creates a driver instance with optional discovery results. */
export function createDriver<T>(DriverClass: new () => T, init: StubInit = {}): T & StubDriverState {
  Driver.nextInit = init;
  return new DriverClass() as T & StubDriverState;
}
