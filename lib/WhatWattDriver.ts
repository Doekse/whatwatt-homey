import Homey from 'homey';
import type PairSession from 'homey/lib/PairSession';
import WhatWattApi from './local/api';
import refreshDeviceIP from './common/ipRefresh';
import { DEFAULT_TIMEOUT, PAIRING_TIMEOUT } from './local/constants';
import { passwordSettingKey } from './common/types';
import type WhatWattDevice from './WhatWattDevice';

/** mDNS discovery result as far as this driver reads it. */
interface WhatWattDiscoveryResult {
  id: string;
  name?: string;
  address: string;
  port?: number;
}

/** Device object handed to Homey's pairing list. */
interface PairableDevice {
  name: string;
  data: { id: string };
  store: { address: string; port: number };
  settings: Record<string, never>;
}

/**
 * Formats device name for display during pairing and discovery.
 * Removes WebUI suffix and provides fallback when name is missing.
 *
 * @param discoveryResult - mDNS discovery result with id and optional name
 * @returns Sanitized display name
 */
export function formatDeviceName(discoveryResult: Partial<WhatWattDiscoveryResult> | null | undefined): string {
  if (!discoveryResult || typeof discoveryResult !== 'object') {
    return 'whatwatt Go';
  }
  const fallback = `whatwatt Go ${(discoveryResult.id || '').slice(-6)}`;
  const name = (discoveryResult.name || fallback).replace(/\s+WebUI\s*$/i, '');
  return name || fallback;
}

/**
 * Driver for whatwatt Go devices.
 * Manages device lifecycle including discovery, pairing with conditional authentication, and repair operations.
 */
export default class WhatWattDriver extends Homey.Driver {

  async onInit(): Promise<void> {
    this.log('whatwatt Go Driver has been initialized');
  }

  async onUninit(): Promise<void> {
    this.log('whatwatt Go Driver has been uninitialized');
  }

  /**
   * Updates device store values with new connection information.
   * Enables repair process to persist IP address changes without requiring re-pairing.
   *
   * @param device - The device to update
   * @param storeData - The store data to update
   */
  async updateDeviceStore(device: Homey.Device, storeData: { address: string; port?: number }): Promise<void> {
    try {
      const currentStore = device.getStore();
      const updatedStore = { ...currentStore, ...storeData };

      await device.setStoreValue('address', updatedStore.address);
      if (updatedStore.port) {
        await device.setStoreValue('port', updatedStore.port);
      }

      this.log(`Updated device store for ${device.getName()}:`, updatedStore);
    } catch (error) {
      this.error('Failed to update device store:', (error as Error).message);
      throw error;
    }
  }

  /**
   * Discovers available whatwatt Go devices for pairing.
   * Transforms mDNS discovery results into Homey-compatible device objects for the pairing interface.
   *
   * @returns Array of device objects available for pairing
   */
  async onPairListDevices(): Promise<PairableDevice[]> {
    const discoveryStrategy = this.getDiscoveryStrategy();
    const discoveryResults = discoveryStrategy.getDiscoveryResults() as Record<string, WhatWattDiscoveryResult>;

    const devices = Object.values(discoveryResults).map((discoveryResult) => {
      return {
        name: formatDeviceName(discoveryResult),
        data: {
          id: discoveryResult.id,
        },
        store: {
          address: discoveryResult.address,
          port: discoveryResult.port || 80,
        },
        settings: {},
      };
    });

    this.log('Found whatwatt Go devices:', devices.map((device) => `${device.name} (${device.data.id})`));
    return devices;
  }

  /**
   * Manages the device pairing process with adaptive authentication flow.
   * Determines authentication requirements by testing connectivity, then guides user through appropriate pairing steps.
   */
  async onPair(session: PairSession): Promise<void> {
    let selectedDevice: PairableDevice | null = null;
    let cachedPassword = '';

    // Store password for reuse across pairing flow steps
    session.setHandler('password_entered', async ({ password }: { password?: string }) => {
      cachedPassword = (password || '').trim();
      this.log('Password received via password_entered handler:', cachedPassword ? '***' : '(none)');
      return true;
    });

    // Test password validity by establishing device connection
    session.setHandler('test_password', async () => {
      if (!selectedDevice) {
        return { success: false, message: 'No device selected' };
      }

      try {
        const connectionSuccess = await WhatWattApi.testDeviceConnection(
          { host: selectedDevice.store.address, port: selectedDevice.store.port },
          cachedPassword,
        );

        if (!connectionSuccess) {
          return { success: false, message: 'Password is incorrect or connection failed' };
        }

        return { success: true };
      } catch (error) {
        this.log('Password test error during pairing:', (error as Error).message);
        return { success: false, message: `Connection test failed: ${(error as Error).message}` };
      }
    });

    session.setHandler('list_devices', async () => {
      const devices = await this.onPairListDevices();
      return devices;
    });

    // Control view navigation and determine authentication requirements
    session.setHandler('showView', async (viewId: string) => {
      if (viewId === 'loading') {
        // Retrieve the selected device from session (Homey manages selection internally)
        try {
          const devices = await this.onPairListDevices();
          if (devices.length > 0) {
            [selectedDevice] = devices;
            this.log(`Using selected device: ${selectedDevice.name} (${selectedDevice.data.id})`);
          } else {
            this.log('No devices available, cannot proceed');
            return;
          }
        } catch (error) {
          this.log('Error getting devices from session:', (error as Error).message);
          return;
        }

        try {
          this.log('Testing connection during pairing for device:', selectedDevice.name);
          const connectionSuccess = await WhatWattApi.testDeviceConnection(
            { host: selectedDevice.store.address, port: selectedDevice.store.port },
            '',
            PAIRING_TIMEOUT,
          );

          if (connectionSuccess) {
            // Device accessible without authentication, proceed to device creation
            this.log('Device does not require password, proceeding to device creation');
            await session.showView('add_whatwatt_devices');
          } else {
            // Authentication required, present password input interface
            this.log('Device requires password, showing password test view');
            await session.showView('pair_password');
          }
        } catch (error) {
          this.log('Connection test failed, assuming password is required:', (error as Error).message);
          // Default to password flow when connection testing fails
          await session.showView('pair_password');
        }
      }

      if (viewId === 'pair_password') {
        return;
      }

      if (viewId === 'add_whatwatt_devices') {
        // Persist validated password for device operation
        if (selectedDevice && cachedPassword) {
          const passwordKey = passwordSettingKey(selectedDevice.data.id);
          await this.homey.settings.set(passwordKey, cachedPassword);
          this.log(`Added tested password to ManagerSettings for device ${selectedDevice.name} (${selectedDevice.data.id})`);
        }
      }
    });
  }

  /**
   * Manages device repair process for updating credentials and refreshing device state.
   * Enables users to fix connection issues and update authentication without requiring re-pairing.
   */
  async onRepair(session: PairSession, device: Homey.Device): Promise<void> {
    let cachedPassword = '';

    // Store password from repair interface for validation
    session.setHandler('password_entered', async ({ password }: { password?: string }) => {
      cachedPassword = (password || '').trim();
      this.log('Password received via repair password_entered handler:', cachedPassword ? '***' : '(none)');
      return true;
    });

    session.setHandler('repair_device', async () => {
      this.log('Starting device repair process');
      try {
        const result = await this.runRepairSteps(device as WhatWattDevice, cachedPassword);
        return result;
      } catch (error) {
        this.log('Device repair failed:', (error as Error).message);
        return { success: false, message: `Repair failed: ${(error as Error).message}` };
      }
    });
  }

  /**
   * Executes repair steps: IP refresh, password validation, password persistence, then
   * hands over to the device to set itself up again and restart its stream.
   *
   * @param device - Device to repair
   * @param cachedPassword - Password from repair UI
   */
  private async runRepairSteps(
    device: WhatWattDevice,
    cachedPassword: string,
  ): Promise<{ success: boolean; message?: string }> {
    const settings = device.getSettings();
    const ipResult = await refreshDeviceIP(device, this);

    if (!ipResult.success) {
      this.log('IP discovery failed, using stored IP address');
    }

    const connectionSuccess = await WhatWattApi.testDeviceConnection(
      { host: ipResult.connectionHost, port: ipResult.connectionPort },
      cachedPassword,
      settings.timeout || DEFAULT_TIMEOUT,
    );

    if (!connectionSuccess) {
      this.log('Password test failed during repair');
      return { success: false, message: 'Password is incorrect or connection failed' };
    }

    this.log('Password test successful during repair');

    const passwordKey = passwordSettingKey(device.getData().id);
    if (cachedPassword) {
      await this.homey.settings.set(passwordKey, cachedPassword);
      this.log('Updated device password in ManagerSettings during repair');
    } else {
      await this.homey.settings.unset(passwordKey);
      this.log('Removed device password from ManagerSettings during repair');
    }

    await device.reconnect();

    this.log('Device repair completed successfully');
    return { success: true, message: 'Device repaired successfully' };
  }

}
