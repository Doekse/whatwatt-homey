import Homey from 'homey';
import WhatWattApi from './local/api';
import WhatWattEventStream from './local/eventstream';
import refreshDeviceIP from './common/ipRefresh';
import { CAPABILITIES } from './common/capabilities';
import { calculatePower, convertPower, convertReport } from './common/report';
import { DEFAULT_TIMEOUT, HEARTBEAT_TIMEOUT } from './local/constants';
import { passwordSettingKey, SETUP_COMPLETED_SETTING } from './common/types';
import type {
  ConnectionConfig, DeviceStore, LiveData, SystemInfo,
} from './common/types';

/**
 * whatwatt Go device for Homey.
 *
 * Live readings come from an SSE stream rather than polling, to keep load on the meter low.
 * REST is only used at setup, to learn which capabilities the meter actually reports.
 */
export default class WhatWattDevice extends Homey.Device {

  /** Held so every teardown path can stop it. */
  private eventStream: WhatWattEventStream | null = null;

  /** Stream callbacks can fire after removal; they check this instead of touching a dead device. */
  private isDeleted = false;

  /** Live data would otherwise write capabilities that setup has not yet added or removed. */
  private setupCompleted = false;

  constructor(...args: ConstructorParameters<typeof Homey.Device>) {
    super(...args);

    this.setupCompleted = this.getSetting(SETUP_COMPLETED_SETTING) || false;
    this.log(`Device setup completed flag: ${this.setupCompleted}`);
  }

  /**
   * A failed first connection usually means DHCP gave the meter a new address, so discovery
   * is tried once before giving up. The device is marked unavailable instead of throwing,
   * because a throwing `onInit` leaves Homey with a broken device and no way to repair it.
   */
  async onInit(): Promise<void> {
    this.log('whatwatt Go Device has been initialized');

    try {
      await this.testConnection();
      this.startEventStream();
    } catch {
      this.log('Initial connection failed, attempting IP discovery and retry...');

      try {
        // Attempt to discover the device's current IP address to handle network changes
        const ipResult = await refreshDeviceIP(this, this.driver);

        if (ipResult.success && ipResult.ipUpdated) {
          this.log('IP address updated, retrying connection...');
          await this.testConnection();
          this.startEventStream();
          this.log('Successfully connected after IP discovery');
        } else {
          // IP discovery unsuccessful, mark device as unavailable without crashing
          this.log('IP discovery did not resolve connection issue, marking device as unavailable');
          await this.setUnavailable('Device unreachable - check network connection and IP address');
        }
      } catch (retryError) {
        this.error('Failed to recover from connection error:', (retryError as Error).message);
        // Mark device as unavailable to prevent initialization crashes
        await this.setUnavailable('Device unreachable - check network connection and IP address');
      }
    }
  }

  /**
   * Setup failures are logged, not thrown, so pairing still completes; Repair can run setup
   * again once the meter is reachable.
   */
  // The SDK types declare `void`, but Homey awaits these hooks.
  // eslint-disable-next-line @typescript-eslint/no-misused-promises
  async onAdded(): Promise<void> {
    this.log('whatwatt Go Device has been added');

    try {
      await this.setup();
    } catch (error) {
      this.error('Failed to set up device during device addition:', (error as Error).message);
    }
  }

  /**
   * Only connection-related keys restart the stream; other settings (the read-only meter
   * info written at setup) must not interrupt live data.
   */
  async onSettings({ newSettings, changedKeys }: {
    oldSettings: Record<string, unknown>;
    newSettings: Record<string, unknown>;
    changedKeys: string[];
  }): Promise<string | void> {
    this.log('whatwatt Go Device settings were changed:', changedKeys);

    const connectionChanged = changedKeys.some((key) => ['https', 'username', 'password', 'timeout'].includes(key));

    if (connectionChanged) {
      this.log('Connection settings changed, reinitializing...');
      await this.reinitializeConnection(newSettings);
      return 'Connection settings updated successfully';
    }
    return undefined;
  }

  /** Stops the stream so no connection or reconnect timer outlives the device. */
  // The SDK types declare `void`, but Homey awaits these hooks.
  // eslint-disable-next-line @typescript-eslint/no-misused-promises
  async onDeleted(): Promise<void> {
    this.log('whatwatt Go Device has been deleted');
    this.isDeleted = true;

    this.stopEventStream();
  }

  /** Homey calls this when the app stops; it does not cancel timers on its own. */
  async onUninit(): Promise<void> {
    this.log('whatwatt Go Device has been uninitialized');
    this.isDeleted = true;

    this.stopEventStream();
  }

  /**
   * Re-runs setup and restarts live streaming after the driver changed credentials or address.
   *
   * Used by repair so the driver never has to touch the stream or setup internals. The caller
   * persists the password first, because setup reads it back from settings. The new stream is
   * started without awaiting it: `start()` only settles when the stream ends.
   */
  async reconnect(): Promise<void> {
    this.stopEventStream();

    await this.setup();
    this.startEventStream();
  }

  /** One-time (and repair-time) setup: everything that needs the meter to be reachable. */
  private async setup(): Promise<void> {
    await this.syncCapabilities();
    await this.syncInfo();
  }

  /**
   * Adds or removes capabilities according to what the meter reports right now, so a
   * single-phase or import-only meter does not show tiles that stay empty.
   */
  private async syncCapabilities(): Promise<void> {
    this.log('Setting up device capabilities');
    const reading = convertReport(await this.createApi().getReport());
    const power = calculatePower(reading);

    for (const { id, read, keepWhenMissing } of CAPABILITIES) {
      const value = read(reading, power) ?? (keepWhenMissing ? 0 : undefined);
      await this.updateCapability(id, value, { removeWhenMissing: true });
    }

    this.log('Initial capability setup completed');

    // Live updates stay off until now, and the flag survives Homey restarts.
    this.setupCompleted = true;
    await this.setSettings({ [SETUP_COMPLETED_SETTING]: true });
  }

  /** Copies firmware and meter details into read-only settings so they show up in support requests. */
  private async syncInfo(): Promise<void> {
    this.log('Setting up device and meter information');
    const { device, meter } = await this.createApi().getSystemInfo();

    await this.setDeviceInfo(device);
    await this.setMeterInfo(meter);
  }

  /** Fields the firmware omits become "Unknown" so the settings page never shows blanks. */
  private async setDeviceInfo(info: SystemInfo['device'] = {}): Promise<void> {
    await this.setSettings({
      device_id: info.id || 'Unknown',
      device_model: info.model || 'Unknown',
      device_firmware: info.firmware || 'Unknown',
    });
  }

  /** Same "Unknown" fallback as {@link setDeviceInfo}. */
  private async setMeterInfo(info: SystemInfo['meter'] = {}): Promise<void> {
    await this.setSettings({
      meter_interface: info.interface || 'Unknown',
      meter_id: info.id || 'Unknown',
      meter_manufacturer: info.manufacturer || 'Unknown',
      meter_type: info.type || 'Unknown',
      meter_model: info.model || 'Unknown',
      meter_protocol: info.protocol || 'Unknown',
      meter_protocol_version: info.protocol_version || 'Unknown',
      meter_report_interval: info.report_interval ? `${String(info.report_interval)} second(s)` : 'Unknown',
    });
  }

  /**
   * Single place that writes a capability value.
   *
   * Missing values are normally skipped rather than cleared, so a briefly incomplete event does
   * not blank a tile. With `removeWhenMissing` (setup only) a missing value removes the
   * capability instead, so tiles the meter never reports disappear. Unchanged values are not
   * rewritten, which avoids needless insight entries.
   */
  private async updateCapability(
    capability: string,
    value: number | null | undefined,
    { removeWhenMissing = false }: { removeWhenMissing?: boolean } = {},
  ): Promise<void> {
    if (this.isDeleted) return;

    try {
      if (value === null || value === undefined) {
        if (removeWhenMissing && this.hasCapability(capability)) {
          await this.removeCapability(capability);
          this.log(`Removed capability: ${capability} (no data)`);
        }
        return;
      }

      if (!this.hasCapability(capability)) {
        await this.addCapability(capability);
        this.log(`Added capability: ${capability}`);
      }

      if (this.getCapabilityValue(capability) !== value) {
        await this.setCapabilityValue(capability, value);
      }
    } catch (error) {
      this.error(`Failed to write capability ${capability}:`, (error as Error).message);
    }
  }

  /**
   * Builds connection config from device store and settings.
   * Store holds address/port (from pairing); settings hold protocol and timeout preferences.
   */
  private getConnectionConfig(): ConnectionConfig {
    const store = this.getStore() as DeviceStore;
    const settings = this.getSettings();
    return {
      host: store.address,
      port: store.port || 80,
      https: settings.https || false,
      timeout: settings.timeout || DEFAULT_TIMEOUT,
    };
  }

  /**
   * Retrieves device password from Homey manager settings.
   * Stored separately from device settings for security.
   */
  private getPassword(): string {
    return this.homey.settings.get(passwordSettingKey(this.getData().id)) || '';
  }

  /**
   * Creates an API client with current device configuration.
   */
  private createApi(): WhatWattApi {
    const config = this.getConnectionConfig();
    const settings = this.getSettings();
    return new WhatWattApi({
      host: config.host,
      port: config.port,
      https: config.https,
      username: settings.username,
      password: this.getPassword(),
      authScheme: 'auto',
      timeout: config.timeout,
      device: this,
    });
  }

  /**
   * Fails fast on bad credentials or a wrong address. The stream retries silently, so
   * without this check a wrong password would only show as a stream that never connects.
   *
   * @param overrides - Values that differ from the stored settings. Homey only applies new
   * settings after `onSettings` resolves, so a settings change must test with the new value.
   */
  private async testConnection(overrides: { https?: boolean } = {}): Promise<void> {
    const config = { ...this.getConnectionConfig(), ...overrides };
    this.log(`Testing connection to ${config.host}:${config.port}`);
    const isConnected = await WhatWattApi.testDeviceConnection(
      { host: config.host, port: config.port, https: config.https },
      this.getPassword(),
      config.timeout,
    );

    if (!isConnected) {
      throw new Error('Failed to connect to whatwatt Go device');
    }

    this.log('Successfully connected to whatwatt Go device');
  }

  /** Tests before applying, so a typo in settings cannot kill a working stream. */
  private async reinitializeConnection(newSettings: Record<string, unknown>): Promise<void> {
    try {
      const https = (newSettings.https as boolean | undefined) || false;
      await this.testConnection({ https });
      if (this.eventStream) {
        const config = this.getConnectionConfig();
        this.eventStream.updateSettings({
          host: config.host,
          port: config.port,
          https,
          username: newSettings.username as string | undefined,
          password: this.getPassword(),
        });
      }
    } catch (error) {
      this.error('Failed to reinitialize connection:', (error as Error).message);
      throw new Error(`Failed to update connection settings: ${(error as Error).message}`);
    }
  }

  /**
   * Starts live streaming without waiting for it: the stream's promise only settles when the
   * stream ends, so awaiting it would keep `onInit` pending for as long as the device is connected.
   */
  private startEventStream(): void {
    const config = this.getConnectionConfig();
    const settings = this.getSettings();
    this.eventStream = new WhatWattEventStream({
      homey: this.homey,
      host: config.host,
      port: config.port,
      https: config.https,
      username: settings.username,
      password: this.getPassword(),
      authScheme: 'auto',
      heartbeatTimeout: HEARTBEAT_TIMEOUT,
      logger: (message) => this.log(`[EventStream] ${message}`),
      onData: (data) => this.onLiveData(data),
      onConnect: () => this.setAvailability(true),
      onError: (error) => {
        this.error('Live data stream error:', error);
        this.setAvailability(false, 'Live data stream disconnected');
      },
      onDisconnect: () => this.setAvailability(false, 'Live data stream disconnected'),
      device: this,
      driver: this.driver,
    });

    this.eventStream.start()
      .catch((error: Error) => this.error('Failed to start event stream:', error.message));
  }

  /**
   * Stops the stream and drops the reference. Shared by every teardown path so a stream is
   * never left running behind a removed device or a reconnect.
   */
  private stopEventStream(): void {
    if (this.eventStream) {
      this.eventStream.stop();
      this.eventStream = null;
    }
  }

  /** Skips updates until setup is complete to avoid capability writes before initialization. */
  private async onLiveData(data: LiveData): Promise<void> {
    if (this.isDeleted || !this.setupCompleted) return;

    try {
      const power = calculatePower(data);
      for (const { id, read, liveKilowatts } of CAPABILITIES) {
        const raw = read(data, power);
        await this.updateCapability(id, liveKilowatts ? convertPower(raw) : raw);
      }
    } catch (error) {
      this.error('Error handling live data:', (error as Error).message);
    }
  }

  /** Swallows errors because stream callbacks can arrive after the device was deleted. */
  private setAvailability(available: boolean, reason?: string): void {
    try {
      (available ? this.setAvailable() : this.setUnavailable(reason))
        .catch(() => this.log('Device unavailable or deleted, skipping availability update'));
    } catch {
      this.log('Device unavailable or deleted, skipping availability update');
    }
  }

}
