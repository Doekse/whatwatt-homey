/**
 * Shared types for the whatwatt Go REST/SSE payloads and connection plumbing.
 */

/** HTTP authentication scheme the device asks for. */
export type AuthScheme = 'digest' | 'basic';

/** Same shape as the global `fetch`, which `digest-fetch` also satisfies. */
export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

/** The slice of a Homey device or driver that the API and stream use for logging. */
export interface Logger {
  log(...args: unknown[]): void;
  error(...args: unknown[]): void;
}

/** Error carrying the extra fields the API client and stream attach for callers. */
export interface WhatWattError extends Error {
  response?: { status: number; statusText: string };
  request?: boolean;
  isUnauthorized?: boolean;
  statusCode?: number;
}

/** Connection details persisted by pairing in the device store. */
export interface DeviceStore {
  address: string;
  port?: number;
}

/** Connection config derived from store and settings. */
export interface ConnectionConfig {
  host: string;
  port: number;
  https: boolean;
  timeout: number;
}

/** `GET /api/v1/system` response, as far as this app reads it. */
export interface SystemInfo {
  device?: { id?: string; model?: string; firmware?: string };
  meter?: {
    interface?: string;
    id?: string;
    manufacturer?: string;
    type?: string;
    model?: string;
    protocol?: string;
    protocol_version?: string;
    report_interval?: number | string;
  };
}

/** Per-phase values keyed by line. */
interface PhaseValues {
  total?: number;
  l1?: number;
  l2?: number;
  l3?: number;
  t1?: number;
  t2?: number;
}

/** `GET /api/v1/report` response, as far as this app reads it. */
export interface ReportResponse {
  report?: {
    instantaneous_power?: {
      active?: { positive?: PhaseValues; negative?: PhaseValues };
      reactive?: { positive?: PhaseValues; negative?: PhaseValues };
    };
    voltage?: PhaseValues;
    current?: PhaseValues;
    energy?: { active?: { positive?: PhaseValues; negative?: PhaseValues } };
    power_factor?: number;
  };
  meter?: {
    interface?: string;
    id?: string;
    vendor?: string;
    type?: string;
    model?: string;
    protocol?: string;
    protocol_version?: string;
  };
}

/**
 * Flat live-data record, as emitted by the `live` SSE event and by `convertReport`.
 * The SSE feed and the REST report use the same field names but not the same units for power.
 */
export interface LiveData {
  P_In?: number | null;
  P_Out?: number | null;
  P_P1_In?: number | null;
  P_P2_In?: number | null;
  P_P3_In?: number | null;
  P_P1_Out?: number | null;
  P_P2_Out?: number | null;
  P_P3_Out?: number | null;
  V_P1?: number;
  V_P2?: number;
  V_P3?: number;
  I_P1?: number;
  I_P2?: number;
  I_P3?: number;
  E_In?: number;
  E_Out?: number;
  E_In_T1?: number;
  E_In_T2?: number;
  E_Out_T1?: number;
  E_Out_T2?: number;
  rP_In?: number | null;
  rP_Out?: number | null;
  PF?: number;
}

/** Net power (import minus export) in total and per phase. */
export interface NetPower {
  total: number | null;
  phase1: number | null;
  phase2: number | null;
  phase3: number | null;
}

/** Outcome of an mDNS-based address refresh. */
export interface IpRefreshResult {
  success: boolean;
  ipUpdated?: boolean;
  connectionHost: string;
  connectionPort: number;
  found: boolean;
  error?: string;
}

/**
 * Device setting set once capabilities have been initialised. Persisted so live updates stay
 * deferred after a Homey restart until setup has run. Changing the key would reset that state
 * for every paired device.
 */
export const SETUP_COMPLETED_SETTING = '_setupCompleted' as const;

/**
 * Key in `homey.settings` that holds a device's web UI password. Kept outside device settings
 * so it never shows in the UI. Existing paired devices store it under this exact key.
 *
 * @param deviceId - `getData().id` of the device
 */
export function passwordSettingKey(deviceId: string): string {
  return `password_${deviceId}`;
}
