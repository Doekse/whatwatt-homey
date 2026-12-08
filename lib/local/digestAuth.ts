/**
 * @module local/digestAuth
 * Basic and Digest (RFC 2617 / 7616) authentication on top of native fetch.
 *
 * Native fetch has no auth handling, and Digest needs a challenge round-trip plus a hash of
 * the challenge, so this wraps fetch instead of pulling in a client library.
 */

import { createHash, randomBytes } from 'node:crypto';
import type { FetchFn } from '../common/types';

/** Parameters of a `WWW-Authenticate: Digest` challenge that the response depends on. */
export interface DigestChallenge {
  realm: string;
  nonce: string;
  opaque?: string;
  /** Hash algorithm name as sent by the device, e.g. `MD5`, `SHA-256`, `MD5-sess`. */
  algorithm: string;
  /** True when the device offers `qop=auth`; false selects the legacy RFC 2069 response. */
  qopAuth: boolean;
}

/** Node hash names for the algorithms the device may announce. */
const HASHES: Record<string, string> = {
  MD5: 'md5',
  'SHA-256': 'sha256',
  'SHA-512-256': 'sha512-256',
};

function hash(algorithm: string, value: string): string {
  const base = algorithm.replace(/-sess$/i, '').toUpperCase();
  const name = HASHES[base];
  if (!name) throw new Error(`Unsupported Digest algorithm: ${algorithm}`);
  return createHash(name).update(value).digest('hex');
}

/**
 * Parses a `WWW-Authenticate` header into a Digest challenge.
 *
 * @param header - Raw header value
 * @returns The challenge, or null when the header is not a Digest challenge
 */
export function parseDigestChallenge(header: string | null): DigestChallenge | null {
  if (!header || !/^\s*digest\s/i.test(header)) return null;

  const params: Record<string, string> = {};
  for (const match of header.replace(/^\s*digest\s+/i, '').matchAll(/(\w+)=("([^"]*)"|[^,\s]*)/g)) {
    params[match[1].toLowerCase()] = match[3] ?? match[2];
  }
  if (!params.realm || !params.nonce) return null;

  return {
    realm: params.realm,
    nonce: params.nonce,
    opaque: params.opaque,
    algorithm: params.algorithm || 'MD5',
    qopAuth: (params.qop || '').split(',').map((q) => q.trim()).includes('auth'),
  };
}

/** Inputs of a single Digest response computation. */
export interface DigestInput {
  username: string;
  password: string;
  method: string;
  uri: string;
  challenge: DigestChallenge;
  /** Request counter for this nonce, starting at 1. */
  nonceCount: number;
  cnonce: string;
}

/**
 * Builds the `Authorization` header value for one request.
 * Exported so the hashing can be checked against the RFC 2617 test vector.
 */
export function buildDigestHeader(input: DigestInput): string {
  const {
    username, password, method, uri, challenge, nonceCount, cnonce,
  } = input;
  const { realm, nonce, algorithm } = challenge;
  const nc = nonceCount.toString(16).padStart(8, '0');

  let ha1 = hash(algorithm, `${username}:${realm}:${password}`);
  if (/-sess$/i.test(algorithm)) ha1 = hash(algorithm, `${ha1}:${nonce}:${cnonce}`);
  const ha2 = hash(algorithm, `${method}:${uri}`);

  const response = challenge.qopAuth
    ? hash(algorithm, `${ha1}:${nonce}:${nc}:${cnonce}:auth:${ha2}`)
    : hash(algorithm, `${ha1}:${nonce}:${ha2}`);

  const fields = [
    `username="${username}"`,
    `realm="${realm}"`,
    `nonce="${nonce}"`,
    `uri="${uri}"`,
    `algorithm=${algorithm}`,
    `response="${response}"`,
  ];
  if (challenge.qopAuth) fields.push('qop=auth', `nc=${nc}`, `cnonce="${cnonce}"`);
  if (challenge.opaque) fields.push(`opaque="${challenge.opaque}"`);
  return `Digest ${fields.join(', ')}`;
}

function withAuthorization(init: RequestInit | undefined, value: string): RequestInit {
  const headers = new Headers(init?.headers);
  headers.set('Authorization', value);
  return { ...init, headers };
}

/**
 * Fetch that sends Basic credentials with every request.
 *
 * @param username - Username (empty for whatwatt)
 * @param password - Web UI password
 */
export function createBasicFetch(username: string, password: string): FetchFn {
  const value = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
  return (url, init) => fetch(url, withAuthorization(init, value));
}

/**
 * Fetch that answers Digest challenges.
 *
 * The first request goes out unauthenticated and the 401 supplies the challenge. After that the
 * challenge is reused with an incrementing nonce count, so each request is one round trip and a
 * long-lived stream reconnect does not pay for a second 401. A 401 with a fresh challenge
 * (stale nonce) is retried once; a second 401 is returned so callers see bad credentials.
 *
 * Only bodyless requests are supported, which is all the whatwatt API needs.
 *
 * @param username - Username (empty for whatwatt)
 * @param password - Web UI password
 */
export function createDigestFetch(username: string, password: string): FetchFn {
  let challenge: DigestChallenge | null = null;
  let nonceCount = 0;

  const authorize = (url: string, init?: RequestInit): RequestInit => {
    if (!challenge) return init ?? {};
    nonceCount += 1;
    const { pathname, search } = new URL(url);
    return withAuthorization(init, buildDigestHeader({
      username,
      password,
      method: (init?.method || 'GET').toUpperCase(),
      uri: `${pathname}${search}`,
      challenge,
      nonceCount,
      cnonce: randomBytes(8).toString('hex'),
    }));
  };

  return async (url, init) => {
    const first = await fetch(url, authorize(url, init));
    if (first.status !== 401) return first;

    const fresh = parseDigestChallenge(first.headers.get('www-authenticate'));
    if (!fresh) return first;

    // Drain the 401 so its socket is released before retrying.
    await first.body?.cancel().catch(() => undefined);
    challenge = fresh;
    nonceCount = 0;
    return fetch(url, authorize(url, init));
  };
}
