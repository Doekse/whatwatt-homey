/**
 * Fake whatwatt Go HTTP API for tests: /api/v1/system, /api/v1/report and the
 * /api/v1/live SSE stream, with optional Basic or Digest protection.
 */

import crypto from 'crypto';
import http from 'http';
import type { Socket } from 'net';
import type { ReportResponse, SystemInfo } from '../../lib/common/types';

const md5 = (s: string) => crypto.createHash('md5').update(s).digest('hex');

export const SYSTEM: SystemInfo = {
  device: { id: 'ABC123', model: 'whatwatt Go', firmware: '1.10.0' },
  meter: {
    interface: 'MEP',
    id: 'M1',
    manufacturer: 'ACME',
    type: '3ph',
    model: 'X1',
    protocol: 'DLMS',
    protocol_version: '1.0',
    report_interval: 1,
  },
};

export const REPORT: ReportResponse = {
  report: {
    instantaneous_power: {
      active: {
        positive: {
          total: 1.5, l1: 0.5, l2: 0.5, l3: 0.5,
        },
        negative: {
          total: 0.25, l1: 0.125, l2: 0.125, l3: 0,
        },
      },
      reactive: { positive: { total: 0.3 }, negative: { total: 0.1 } },
    },
    voltage: { l1: 230, l2: 231, l3: 232 },
    current: { l1: 1, l2: 2, l3: 3 },
    energy: {
      active: {
        positive: {
          total: 100, t1: 60, t2: 40,
        },
        negative: {
          total: 10, t1: 6, t2: 4,
        },
      },
    },
    power_factor: 0.98,
  },
};

function parseAuthParams(header: string): Record<string, string> {
  const params: Record<string, string> = {};
  for (const m of header.matchAll(/(\w+)=("[^"]*"|[^,\s]+)/g)) {
    params[m[1]] = m[2].replace(/^"|"$/g, '');
  }
  return params;
}

/** Options for {@link startDeviceServer}. */
export interface DeviceServerOptions {
  /** Protection scheme; any other string is sent verbatim as the challenge. */
  auth?: 'basic' | 'digest' | string | null;
  /** Password for the protected modes (username is empty). */
  password?: string;
  /** Raw SSE chunks written to /api/v1/live after connect. */
  liveChunks?: string[];
  /** Replaces the /api/v1/report body. */
  report?: ReportResponse;
}

export async function startDeviceServer(opts: DeviceServerOptions = {}) {
  const {
    auth = null, password = '', liveChunks = [], report = REPORT,
  } = opts;
  const state = {
    requests: [] as string[], liveConnections: 0, authHeaders: [] as string[],
  };
  const sockets = new Set<Socket>();

  function authorized(req: http.IncomingMessage): boolean {
    if (!auth) return true;
    const header = req.headers.authorization || '';
    state.authHeaders.push(header);
    if (auth === 'basic') {
      return header === `Basic ${Buffer.from(`:${password}`).toString('base64')}`;
    }
    if (auth === 'digest') {
      if (!header.startsWith('Digest ')) return false;
      const p = parseAuthParams(header.slice(7));
      const ha1 = md5(`:${p.realm}:${password}`);
      const ha2 = md5(`${req.method}:${p.uri}`);
      const expected = md5(`${ha1}:${p.nonce}:${p.nc}:${p.cnonce}:${p.qop}:${ha2}`);
      return p.username === '' && p.response === expected;
    }
    return false;
  }

  function challenge(): string {
    if (auth === 'basic') return 'Basic realm="whatwatt"';
    if (auth === 'digest') return 'Digest realm="whatwatt", nonce="abc123nonce", qop="auth", algorithm=MD5, opaque="op"';
    return auth as string;
  }

  const server = http.createServer((req, res) => {
    state.requests.push(`${req.method} ${req.url}`);
    if (!authorized(req)) {
      res.writeHead(401, { 'WWW-Authenticate': challenge() });
      res.end();
      return;
    }
    if (req.url === '/api/v1/system') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(SYSTEM));
    } else if (req.url === '/api/v1/report') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(report));
    } else if (req.url === '/api/v1/live') {
      state.liveConnections++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      liveChunks.forEach((chunk, i) => setTimeout(() => res.write(chunk), 10 * (i + 1)));
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });

  return {
    port: (server.address() as { port: number }).port,
    state,
    async close() {
      sockets.forEach((s) => s.destroy());
      await new Promise((resolve) => { server.close(resolve); });
    },
  };
}

/** Polls until predicate is truthy or fails after timeout. */
export async function waitFor(predicate: () => unknown, timeout = 3000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeout) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}
