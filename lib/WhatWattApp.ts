import Homey from 'homey';

/**
 * App entry logic for whatwatt.
 * Keeps `app.ts` as a one-line Homey shim so shared logic lives under `lib/`.
 */
export default class WhatWattApp extends Homey.App {

  /**
   * onInit is called when the app is initialized.
   */
  async onInit(): Promise<void> {
    this.log('whatwatt App has been initialized');
  }

  /**
   * onUninit is called when the app is destroyed.
   */
  async onUninit(): Promise<void> {
    this.log('whatwatt App has been destroyed');
  }

}
