/**
 * Re-discovers a device's address via mDNS so a changed DHCP lease does not strand it.
 */

import type Homey from 'homey';
import type WhatWattDriver from '../WhatWattDriver';
import type { DeviceStore, IpRefreshResult } from './types';

/**
 * Discovers and updates device IP address using mDNS discovery.
 * Handles dynamic IP changes during device repair and reconnection.
 *
 * Never throws: failures come back as `success: false` with the stored address, so callers
 * can carry on with what they have.
 *
 * @param device - The Homey device instance
 * @param driver - The Homey driver instance (for discovery access)
 * @returns Success status and the connection details to use
 */
export default async function refreshDeviceIP(device: Homey.Device, driver: Homey.Driver): Promise<IpRefreshResult> {
  try {
    const store = device.getStore() as DeviceStore;
    const deviceId = (device.getData() as { id: string }).id;

    device.log('Attempting to discover device current IP address via mDNS');

    // Get discovery strategy and results
    const discoveryStrategy = driver.getDiscoveryStrategy();
    const discoveryResults = discoveryStrategy.getDiscoveryResults() as Record<string, {
      id: string;
      address: string;
      port?: number;
    }>;

    // Look for our specific device in the discovery results
    let currentDiscoveryResult = null;
    for (const result of Object.values(discoveryResults)) {
      if (result.id === deviceId) {
        currentDiscoveryResult = result;
        break;
      }
    }

    let connectionHost = store.address;
    let connectionPort = store.port || 80;
    let ipUpdated = false;

    if (currentDiscoveryResult) {
      // Device found via mDNS, check if IP address changed
      const newAddress = currentDiscoveryResult.address;
      const newPort = currentDiscoveryResult.port || 80;

      if (newAddress !== store.address || newPort !== (store.port || 80)) {
        device.log(`Device IP address changed from ${store.address}:${store.port || 80} to ${newAddress}:${newPort}`);

        // Persist through the device's own driver; the `driver` parameter is only used for discovery.
        const deviceDriver = device.driver as Partial<WhatWattDriver> | undefined;
        if (deviceDriver && deviceDriver.updateDeviceStore) {
          await deviceDriver.updateDeviceStore(device, {
            address: newAddress,
            port: newPort,
          });
        } else {
          // Fallback: log the change but can't persist it
          device.log('Warning: Cannot persist IP address change - driver method not available');
        }

        connectionHost = newAddress;
        connectionPort = newPort;
        ipUpdated = true;
        device.log('Updated device IP address in store');
      } else {
        device.log('Device IP address unchanged');
      }
    } else {
      device.log('Device not found via mDNS discovery, using stored IP address');
    }

    return {
      success: true,
      ipUpdated,
      connectionHost,
      connectionPort,
      found: currentDiscoveryResult !== null,
    };
  } catch (error) {
    const { message } = error as Error;
    device.error('Failed to refresh device IP address:', message);
    const store = device.getStore() as DeviceStore;
    return {
      success: false,
      error: message,
      connectionHost: store.address,
      connectionPort: store.port || 80,
      found: false,
    };
  }
}
