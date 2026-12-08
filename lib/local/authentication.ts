/**
 * Authentication helpers for whatwatt Go devices.
 *
 * Detects Digest vs Basic auth scheme and creates authenticated fetch functions.
 * Devices with firmware 1.10+ use Digest; older firmware uses Basic.
 */

import { createBasicFetch, createDigestFetch } from './digestAuth';
import { DEFAULT_TIMEOUT } from './constants';
import type { AuthScheme, FetchFn } from '../common/types';

/**
 * Detects the authentication scheme required by the device.
 * Probes /api/v1/system without auth; on 401, parses WWW-Authenticate header.
 * Falls back to 'digest' for unknown schemes since newer firmware uses Digest.
 *
 * @param host - Device host or IP
 * @param port - Device port
 * @param https - Use HTTPS
 * @param timeout - Request timeout in milliseconds
 * @returns Auth scheme, or null if no auth required
 */
export async function detectAuthScheme(
  host: string,
  port = 80,
  https = false,
  timeout = DEFAULT_TIMEOUT,
): Promise<AuthScheme | null> {
  const protocol = https ? 'https' : 'http';
  const url = `${protocol}://${host}:${port}/api/v1/system`;

  const controller = new AbortController();
  // Global timer on purpose: no `this.homey` here, and the timer is cleared on every exit path.
  const timeoutId = setTimeout(() => controller.abort(), timeout);

  try {
    const response = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    clearTimeout(timeoutId);

    if (response.status === 200) return null;

    if (response.status === 401) {
      const wwwAuth = response.headers.get('www-authenticate');
      const scheme = wwwAuth?.trim().split(/\s+/)[0]?.toLowerCase();
      if (scheme === 'basic') return 'basic';
      if (scheme === 'digest') return 'digest';
    }

    return 'digest';
  } catch (error) {
    clearTimeout(timeoutId);
    throw error;
  }
}

/**
 * Creates an authenticated fetch function for Basic or Digest auth.
 *
 * @param username - Username (empty string for whatwatt)
 * @param password - Web UI password
 * @param scheme - Auth scheme to use
 * @returns Fetch-compatible function
 */
export function createAuthenticatedFetch(
  username: string,
  password: string,
  scheme: AuthScheme | null,
): FetchFn {
  return scheme === 'basic'
    ? createBasicFetch(username || '', password)
    : createDigestFetch(username || '', password);
}

/** Connection details needed to decide how requests to a device are authenticated. */
export interface AuthTarget {
  host: string;
  port: number;
  https: boolean;
  username?: string;
  password?: string;
  /** `'auto'` probes the device; a concrete scheme is used as-is once one has been detected. */
  authScheme: 'auto' | AuthScheme;
  timeout: number;
}

/** Outcome of {@link resolveFetch}. */
export interface ResolvedFetch {
  /** Fetch function to use for every request to the device. */
  fetchFn: FetchFn;
  /** Detected scheme, or null when no authentication is needed. Callers may cache it. */
  scheme: AuthScheme | null;
}

/**
 * Single place that decides which fetch function talks to the device, shared by the REST
 * client and the event stream so they can never disagree.
 *
 * Without a password, or when the probe shows the device is open, plain fetch is used: a
 * password stored in Homey for a device that has protection switched off must not change
 * how requests are sent. Otherwise the probe result picks Basic or Digest.
 *
 * Any other transport (for example HTTPS with a pinned CA) belongs here, next to the
 * auth choice, so callers keep asking this function for "the fetch to use".
 *
 * @param target - Connection details of the device
 * @param detected - Scheme remembered from an earlier call, if any
 */
export async function resolveFetch(target: AuthTarget, detected?: AuthScheme | null): Promise<ResolvedFetch> {
  if (!target.password) return { fetchFn: fetch, scheme: null };

  let scheme: AuthScheme | null;
  if (target.authScheme === 'auto' || !detected) {
    scheme = await detectAuthScheme(target.host, target.port, target.https, target.timeout);
  } else {
    scheme = target.authScheme;
  }
  if (!scheme) return { fetchFn: fetch, scheme: null };

  return { fetchFn: createAuthenticatedFetch(target.username || '', target.password, scheme), scheme };
}
