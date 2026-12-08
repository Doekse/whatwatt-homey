import type Homey from 'homey';
import { resolveFetch } from './authentication';
import { DEFAULT_TIMEOUT, HEARTBEAT_TIMEOUT } from './constants';
import { parseSSE, toAsyncIterable } from '../common/sse';
import refreshDeviceIP from '../common/ipRefresh';
import type {
  AuthScheme, FetchFn, LiveData, WhatWattError,
} from '../common/types';

/** Homey's timer wrappers, so timers are cleared when the app stops. */
type HomeyTimers = Pick<Homey.App['homey'], 'setTimeout' | 'clearTimeout' | 'setInterval' | 'clearInterval'>;

/** Options for {@link WhatWattEventStream}. */
export interface WhatWattEventStreamOptions {
  homey: HomeyTimers;
  host: string;
  port?: number;
  https?: boolean;
  username?: string;
  password?: string;
  authScheme?: 'auto' | AuthScheme;
  heartbeatTimeout?: number;
  logger?: (message: string) => void;
  onData: (data: LiveData) => void | Promise<void>;
  onConnect?: () => void;
  onError?: (error: Error) => void;
  onDisconnect?: () => void;
  /** Device and driver, used to re-discover the address before each reconnect. */
  device?: Homey.Device;
  driver?: Homey.Driver;
}

/** Connection settings that can change while the stream is running. */
export interface EventStreamSettings {
  host?: string;
  port?: number;
  https?: boolean;
  username?: string;
  password?: string;
}

/**
 * whatwatt Go Event Stream Manager
 *
 * Manages Server-Sent Events (SSE) connections to the whatwatt device using
 * fetch and manual SSE parsing. Supports both Digest (firmware 1.10+) and
 * Basic (older firmware) auth via probe-and-select. Node.js compatible.
 */
export default class WhatWattEventStream {

  private readonly homey: HomeyTimers;

  private host: string;

  private port: number;

  private https: boolean;

  private username: string | undefined;

  private password: string | undefined;

  private readonly authScheme: 'auto' | AuthScheme;

  private readonly onData: (data: LiveData) => void | Promise<void>;

  private readonly onConnect: (() => void) | undefined;

  private readonly onError: ((error: Error) => void) | undefined;

  private readonly onDisconnect: (() => void) | undefined;

  private readonly logger: (message: string) => void;

  private readonly device: Homey.Device | undefined;

  private readonly driver: Homey.Driver | undefined;

  private abortController: AbortController | null = null;

  private readPromise: Promise<void> | null = null;

  private authenticatedFetch: FetchFn | null = null;

  private authSchemeDetected: AuthScheme | null = null;

  private intentionallyStopped = false;

  private isConnected = false;

  private reconnectAttempts = 0;

  private readonly maxReconnectAttempts = 10;

  private readonly reconnectDelay = 5000;

  private reconnectTimer: NodeJS.Timeout | null = null;

  private lastDataReceived: number | null = null;

  private readonly heartbeatTimeout: number;

  private heartbeatTimer: NodeJS.Timeout | null = null;

  private readonly heartbeatCheckInterval = 60000;

  constructor(options: WhatWattEventStreamOptions) {
    this.homey = options.homey;
    this.host = options.host;
    this.port = options.port || 80;
    this.https = options.https || false;
    this.username = options.username;
    this.password = options.password;
    this.authScheme = options.authScheme || 'auto';

    this.onData = options.onData;
    this.onConnect = options.onConnect;
    this.onError = options.onError;
    this.onDisconnect = options.onDisconnect;
    this.logger = options.logger || (() => {});
    this.device = options.device;
    this.driver = options.driver;

    this.heartbeatTimeout = options.heartbeatTimeout ?? HEARTBEAT_TIMEOUT;
  }

  /**
   * Establishes SSE connection to the device live endpoint.
   * Detects auth scheme if password is set. Reconnects automatically on failure.
   *
   * The returned promise only settles when the stream ends, so callers that must not
   * block should not await it.
   */
  async start(): Promise<void> {
    if (this.abortController) {
      this.logger('Event stream already active, stopping existing connection first');
      this.stop();
    }

    this.intentionallyStopped = false;
    this.abortController = new AbortController();

    const protocol = this.https ? 'https' : 'http';
    const streamUrl = `${protocol}://${this.host}:${this.port}/api/v1/live`;

    try {
      let fetchFn = this.authenticatedFetch;
      if (!fetchFn) {
        const resolved = await resolveFetch({
          host: this.host,
          port: this.port,
          https: this.https,
          username: this.username,
          password: this.password,
          authScheme: this.authScheme,
          timeout: DEFAULT_TIMEOUT,
        }, this.authSchemeDetected);
        this.authSchemeDetected = resolved.scheme;
        // Cache only an authenticated fetch, matching the API client.
        if (resolved.scheme) this.authenticatedFetch = resolved.fetchFn;
        fetchFn = resolved.fetchFn;
      }

      this.logger(`Starting event stream from: ${streamUrl}`);

      const response = await fetchFn(streamUrl, {
        method: 'GET',
        signal: this.abortController.signal,
        headers: {
          Accept: 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        },
      });

      if (response.status === 401) {
        const err: WhatWattError = new Error('Event stream authentication failed');
        err.isUnauthorized = true;
        err.statusCode = 401;
        if (this.onError) this.onError(err);
        if (!this.intentionallyStopped) this.scheduleReconnect();
        return;
      }

      if (!response.ok) {
        throw new Error(`HTTP ${response.status} ${response.statusText}`);
      }

      this.logger('Event stream connected');
      this.isConnected = true;
      this.reconnectAttempts = 0;
      this.startHeartbeat();
      if (this.onConnect) this.onConnect();

      const decoder = new TextDecoder();
      let buffer = '';

      this.readPromise = (async () => {
        try {
          const iterable = toAsyncIterable(response.body);
          for await (const chunk of iterable) {
            if (this.intentionallyStopped) break;
            const text = typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
            buffer += text;
            const { events, remainder } = parseSSE(buffer);
            buffer = remainder;
            for (const ev of events) {
              if (ev.event === 'live' && ev.data) {
                try {
                  const data = JSON.parse(ev.data) as LiveData;
                  this.resetHeartbeat();
                  Promise.resolve(this.onData(data))
                    .catch((err: Error) => this.logger(`Live data handler failed: ${err.message}`));
                } catch (err) {
                  this.logger(`Failed to parse live data: ${(err as Error).message}`);
                }
              }
            }
          }
        } catch (caught) {
          const err = caught as Error;
          if (!this.intentionallyStopped && err.name !== 'AbortError') {
            this.logger(`Event stream error: ${err.message}`);
            this.isConnected = false;
            if (this.onError) this.onError(err);
            this.scheduleReconnect();
          }
        } finally {
          this.isConnected = false;
          if (!this.intentionallyStopped && this.onDisconnect) {
            this.onDisconnect();
          }
        }
      })();

      await this.readPromise;
    } catch (error) {
      if (this.intentionallyStopped) return;
      this.logger(`Failed to start event stream: ${(error as Error).message}`);
      if (this.onError) this.onError(error as Error);
      this.scheduleReconnect();
    }
  }

  /**
   * Stops the SSE stream, clears reconnect timer, and invokes onDisconnect.
   */
  stop(): void {
    if (this.reconnectTimer) {
      this.homey.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    this.stopHeartbeat();
    this.intentionallyStopped = true;

    if (this.abortController) {
      this.logger('Stopping event stream');
      this.abortController.abort();
      this.abortController = null;
    }

    this.readPromise = null;
    this.isConnected = false;

    if (this.onDisconnect) {
      this.onDisconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      this.logger(`Max reconnect attempts (${this.maxReconnectAttempts}) exceeded`);
      return;
    }

    if (this.reconnectTimer) {
      return;
    }

    this.reconnectAttempts++;
    const delay = this.reconnectDelay * Math.min(this.reconnectAttempts, 5);

    this.logger(`Scheduling reconnect attempt ${this.reconnectAttempts} in ${delay}ms`);

    this.reconnectTimer = this.homey.setTimeout(async () => {
      this.reconnectTimer = null;
      this.logger(`Attempting to reconnect (attempt ${this.reconnectAttempts})`);

      if (this.device && this.driver) {
        try {
          this.logger(`Refreshing device IP address before reconnection attempt ${this.reconnectAttempts}`);
          const ipResult = await refreshDeviceIP(this.device, this.driver);

          if (ipResult.success && ipResult.ipUpdated) {
            this.logger(`Device IP updated from ${this.host}:${this.port} to ${ipResult.connectionHost}:${ipResult.connectionPort}`);
            this.host = ipResult.connectionHost;
            this.port = ipResult.connectionPort;
          } else if (ipResult.success) {
            this.logger(`Device IP address unchanged (${this.host}:${this.port})`);
          } else {
            this.logger(`IP refresh failed: ${ipResult.error || 'Unknown error'}`);
          }
        } catch (error) {
          this.logger(`IP refresh error during reconnection: ${(error as Error).message}`);
        }
      } else {
        this.logger('Device or driver reference not available for IP refresh');
      }

      this.start().catch((err: Error) => this.logger(`Reconnect failed: ${err.message}`));
    }, delay);
  }

  /**
   * Resets reconnect attempt counter. Used when connection succeeds or settings change.
   */
  resetReconnectCounter(): void {
    this.reconnectAttempts = 0;
  }

  /**
   * Updates connection settings. Restarts the stream if host, port, or credentials
   * change. Reconnection runs asynchronously (start is not awaited).
   *
   * @param newOptions - New host, port, https, username, password
   */
  updateSettings(newOptions: EventStreamSettings): void {
    const needsRestart = newOptions.host !== this.host
      || newOptions.port !== this.port
      || newOptions.https !== this.https
      || newOptions.username !== this.username
      || newOptions.password !== this.password;

    if (needsRestart) {
      this.host = newOptions.host || this.host;
      this.port = newOptions.port || this.port;
      this.https = newOptions.https ?? this.https;
      this.username = newOptions.username;
      this.password = newOptions.password;
      this.authenticatedFetch = null;
      this.authSchemeDetected = null;

      this.logger('Connection settings changed, restarting stream');
      this.resetReconnectCounter();
      this.stop();
      this.start().catch((err: Error) => this.logger(`Restart failed: ${err.message}`));
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.lastDataReceived = Date.now();
    this.logger(`Starting heartbeat monitoring (timeout: ${this.heartbeatTimeout}ms)`);
    this.heartbeatTimer = this.homey.setInterval(() => {
      this.checkHeartbeat();
    }, this.heartbeatCheckInterval);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      this.homey.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
      this.logger('Stopped heartbeat monitoring');
    }
  }

  private resetHeartbeat(): void {
    this.lastDataReceived = Date.now();
  }

  private checkHeartbeat(): void {
    if (!this.isConnected || !this.lastDataReceived) {
      return;
    }

    const timeSinceLastData = Date.now() - this.lastDataReceived;

    if (timeSinceLastData > this.heartbeatTimeout) {
      this.logger(`Heartbeat timeout detected (${Math.round(timeSinceLastData / 1000)}s since last data), triggering reconnection`);
      this.stop();
      this.scheduleReconnect();
    }
  }

}
