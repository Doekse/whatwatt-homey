/**
 * The single list of Homey capabilities this app maps from meter data.
 * Setup (REST report) and live updates (SSE) both read it, so adding a capability is one line.
 */

import type { LiveData, NetPower } from './types';

export interface CapabilityMapping {
  id: string;
  /** Reads this capability's raw value from a meter reading; null/undefined means "not reported". */
  read: (data: LiveData, power: NetPower) => number | null | undefined;
  /**
   * Power in the live stream is in kW, while `convertReport` has already turned the REST report
   * into W. Live updates multiply these by 1000; setup does not.
   */
  liveKilowatts?: boolean;
  /**
   * Setup removes a capability the meter does not report. Power is the exception: it falls
   * back to 0 so the main tiles are never removed from already paired devices.
   */
  keepWhenMissing?: boolean;
}

export const CAPABILITIES: CapabilityMapping[] = [
  {
    id: 'measure_power', read: (d, p) => p.total, liveKilowatts: true, keepWhenMissing: true,
  },
  {
    id: 'measure_power.phase1', read: (d, p) => p.phase1, liveKilowatts: true, keepWhenMissing: true,
  },
  {
    id: 'measure_power.phase2', read: (d, p) => p.phase2, liveKilowatts: true, keepWhenMissing: true,
  },
  {
    id: 'measure_power.phase3', read: (d, p) => p.phase3, liveKilowatts: true, keepWhenMissing: true,
  },
  { id: 'measure_voltage', read: (d) => d.V_P1 },
  { id: 'measure_voltage.phase2', read: (d) => d.V_P2 },
  { id: 'measure_voltage.phase3', read: (d) => d.V_P3 },
  { id: 'measure_current', read: (d) => d.I_P1 },
  { id: 'measure_current.phase2', read: (d) => d.I_P2 },
  { id: 'measure_current.phase3', read: (d) => d.I_P3 },
  { id: 'meter_power', read: (d) => d.E_In },
  { id: 'meter_power.exported', read: (d) => d.E_Out },
  { id: 'meter_power.imported_tariff1', read: (d) => d.E_In_T1 },
  { id: 'meter_power.imported_tariff2', read: (d) => d.E_In_T2 },
  { id: 'meter_power.exported_tariff1', read: (d) => d.E_Out_T1 },
  { id: 'meter_power.exported_tariff2', read: (d) => d.E_Out_T2 },
  { id: 'measure_power_reactive_in', read: (d) => d.rP_In, liveKilowatts: true },
  { id: 'measure_power_reactive_out', read: (d) => d.rP_Out, liveKilowatts: true },
  { id: 'measure_power_factor', read: (d) => d.PF },
];
