import { resolveFetch } from './authentication';
import { DEFAULT_TIMEOUT } from './constants';
import type {
  AuthScheme, FetchFn, Logger, ReportResponse, SystemInfo, WhatWattError,
} from '../common/types';

/** Options for {@link WhatWattApi}. */
export interface WhatWattApiOptions {
  /** Device IP address or hostname. */
  host: string;
  /** Device port. Defaults to 80. */
  port?: number;
  /** Use HTTPS instead of HTTP. */
  https?: boolean;
  /** Auth username (empty for whatwatt). */
  username?: string;
  /** Web UI password, if protection is enabled. */
  password?: string;
  /** `'auto'` probes the device; otherwise forces a scheme once one has been detected. */
  authScheme?: 'auto' | AuthScheme;
  /** Request timeout in milliseconds. */
  timeout?: number;
  /** Homey device used for logging, if any. */
  device?: Logger | null;
}

/**
 * whatwatt Go API client.
 *
 * Handles HTTP requests to the whatwatt device REST API. Supports Digest (firmware 1.10+)
 * and Basic (older firmware) auth via probe-and-select. Uses native fetch with digest-fetch.
 *
 * Only the calls the app makes are exposed: system info and the meter report. The live
 * stream lives in {@link ./eventstream}. Every request goes through {@link WhatWattApi.request},
 * which resolves its fetch function in {@link WhatWattApi.ensureAuth}; that pair is the single
 * seam where a different transport would be plugged in.
 */
export default class WhatWattApi {

  private readonly host: string;

  private readonly port: number;

  private readonly protocol: 'http' | 'https';

  private readonly username: string;

  private readonly password: string;

  private readonly authScheme: 'auto' | AuthScheme;

  private readonly timeout: number;

  private readonly device: Logger | null | undefined;

  private readonly baseUrl: string;

  private authSchemeDetected: AuthScheme | null = null;

  private authenticatedFetch: FetchFn | null = null;

  /**
   * Creates a new API client instance.
   *
   * @param options - Configuration options
   */
  constructor(options: WhatWattApiOptions) {
    if (!options.host) {
      throw new Error('Host is required');
    }

    this.host = options.host;
    this.port = options.port || 80;
    this.protocol = options.https ? 'https' : 'http';
    this.username = options.username || '';
    this.password = options.password || '';
    this.authScheme = options.authScheme || 'auto';
    this.timeout = options.timeout || DEFAULT_TIMEOUT;
    this.device = options.device;

    this.baseUrl = `${this.protocol}://${this.host}:${this.port}`;
  }

  /**
   * Resolves the fetch function before requests. The choice (open, Basic or Digest) lives in
   * {@link resolveFetch}. Only an authenticated fetch is cached, so an open device is
   * re-probed and a later password change on the device is picked up.
   */
  private async ensureAuth(): Promise<void> {
    if (this.authenticatedFetch) return;

    const { fetchFn, scheme } = await resolveFetch({
      host: this.host,
      port: this.port,
      https: this.protocol === 'https',
      username: this.username,
      password: this.password,
      authScheme: this.authScheme,
      timeout: this.timeout,
    }, this.authSchemeDetected);
    this.authSchemeDetected = scheme;
    if (scheme) this.authenticatedFetch = fetchFn;
  }

  /**
   * Performs a GET request.
   *
   * @param path - API path (e.g. /api/v1/system)
   * @returns Parsed JSON response, or `{}` when the body is not JSON
   */
  private async request<T>(path: string): Promise<T> {
    await this.ensureAuth();

    const url = `${this.baseUrl}${path}`;
    const controller = new AbortController();
    // Global timer on purpose: this class has no `this.homey`, and the timer is cleared on every exit path.
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    const options: RequestInit = {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      signal: controller.signal,
    };

    const fetchFn: FetchFn = this.authenticatedFetch || fetch;

    if (this.device) {
      this.device.log(`whatwatt API Request: GET ${path}`);
    }

    try {
      const response = await fetchFn(url, options);
      clearTimeout(timeoutId);

      if (this.device) {
        this.device.log(`whatwatt API Response: ${response.status} ${response.statusText}`);
      }

      if (!response.ok) {
        const err: WhatWattError = new Error(`HTTP ${response.status} ${response.statusText}`);
        err.response = { status: response.status, statusText: response.statusText };
        throw err;
      }

      const contentType = response.headers.get('content-type');
      if (contentType && contentType.includes('application/json')) {
        return await response.json() as T;
      }
      return {} as T;
    } catch (caught) {
      clearTimeout(timeoutId);
      const error = caught as WhatWattError;
      if (error.name === 'AbortError') {
        const abortErr: WhatWattError = new Error('Request timeout');
        abortErr.request = true;
        throw abortErr;
      }
      if (!error.response && !error.request) {
        error.request = true;
      }
      throw error;
    }
  }

  /**
   * Executes an API call and wraps errors with context. Provides consistent error
   * messages for callers instead of raw HTTP/network errors.
   */
  private async apiCall<T>(path: string, errorMessage: string): Promise<T> {
    try {
      return await this.request<T>(path);
    } catch (error) {
      throw this.handleError(errorMessage, error as WhatWattError);
    }
  }

  /**
   * Fetches device system information (firmware, model, etc.).
   */
  async getSystemInfo(): Promise<SystemInfo> {
    return this.apiCall<SystemInfo>('/api/v1/system', 'Failed to get system info');
  }

  /**
   * Fetches current meter report (power, energy, voltage, current).
   */
  async getReport(): Promise<ReportResponse> {
    return this.apiCall<ReportResponse>('/api/v1/report', 'Failed to get meter report');
  }

  /**
   * Tests connectivity by fetching system info. Returns false on failure.
   */
  async testConnection(): Promise<boolean> {
    try {
      await this.getSystemInfo();
      return true;
    } catch (error) {
      if (this.device) {
        this.device.error('Connection test failed:', (error as Error).message);
      }
      return false;
    }
  }

  /**
   * Static helper to test device connectivity without instantiating a full API client.
   * Used during pairing and repair when no device instance exists.
   *
   * @param deviceConfig - { host, port, https } connection config; https defaults to false
   * @param password - Web UI password if protection enabled
   * @param timeout - Request timeout in ms
   */
  static async testDeviceConnection(
    deviceConfig: { host: string; port?: number; https?: boolean },
    password = '',
    timeout = DEFAULT_TIMEOUT,
  ): Promise<boolean> {
    try {
      const api = new WhatWattApi({
        host: deviceConfig.host,
        port: deviceConfig.port || 80,
        https: deviceConfig.https || false,
        username: '',
        password,
        authScheme: 'auto',
        timeout,
        device: null,
      });
      return await api.testConnection();
    } catch {
      return false;
    }
  }

  private handleError(message: string, error: WhatWattError): WhatWattError {
    if (error.response) {
      const { status, statusText } = error.response;
      switch (status) {
        case 400:
          return new Error(`${message}: Bad request - Invalid parameters`);
        case 401: {
          if (this.device) {
            this.device.log('Authentication failed - device requires repair');
          }
          const unauthorizedError: WhatWattError = new Error(`${message}: Unauthorized - Check credentials`);
          unauthorizedError.isUnauthorized = true;
          unauthorizedError.statusCode = 401;
          return unauthorizedError;
        }
        case 404:
          return new Error(`${message}: Endpoint not found or disabled`);
        case 500:
          return new Error(`${message}: Internal device error`);
        case 503:
          return new Error(`${message}: Service unavailable`);
        default:
          return new Error(`${message}: HTTP ${status} ${statusText}`);
      }
    }
    if (error.request) {
      return new Error(`${message}: No response from device (${this.host}:${this.port})`);
    }
    return new Error(`${message}: ${error.message}`);
  }

}
