/**
 * Pure conversions between the device's REST report, its live SSE payload and
 * the power values Homey capabilities expect.
 */

import type { LiveData, NetPower, ReportResponse } from './types';

/**
 * Safely converts a value to a number with fallback.
 * Prevents crashes when dealing with invalid numeric data.
 *
 * @param value - The value to convert
 * @param fallback - Fallback value if conversion fails
 * @returns Converted number or fallback
 */
function safeNumber(value: unknown, fallback = 0): number {
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return fallback;
  }

  const numericValue = Number(value);
  return Number.isNaN(numericValue) ? fallback : numericValue;
}

/**
 * Converts power values from kilowatts to watts.
 * whatwatt meters provide power data in kW, but Homey capabilities expect W.
 *
 * @param value - Power in kilowatts
 * @returns Power in watts or null if input is invalid
 */
export function convertPower(value: unknown): number | null {
  // Handle invalid input values gracefully
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return null;
  }

  // Convert to number and validate
  const numericValue = Number(value);
  if (Number.isNaN(numericValue)) {
    return null;
  }

  // Convert from kW to W
  return numericValue * 1000;
}

/**
 * Normalizes REST API report data to match SSE format.
 * Converts nested REST API structure to flat field names for consistent data processing.
 *
 * @param reportData - The report data from REST API
 * @returns Data in SSE format with flat field names
 */
export function convertReport(reportData: ReportResponse | null | undefined): LiveData {
  // Ensure valid input data
  if (!reportData || typeof reportData !== 'object') {
    return {};
  }

  if (!reportData.report || typeof reportData.report !== 'object') {
    return {};
  }

  const { report } = reportData;

  return {
    // Power consumption and export (converted from kW to W)
    P_In: convertPower(report.instantaneous_power?.active?.positive?.total),
    P_Out: convertPower(report.instantaneous_power?.active?.negative?.total),

    // Phase-specific power consumption
    P_P1_In: convertPower(report.instantaneous_power?.active?.positive?.l1),
    P_P2_In: convertPower(report.instantaneous_power?.active?.positive?.l2),
    P_P3_In: convertPower(report.instantaneous_power?.active?.positive?.l3),

    // Phase-specific power export
    P_P1_Out: convertPower(report.instantaneous_power?.active?.negative?.l1),
    P_P2_Out: convertPower(report.instantaneous_power?.active?.negative?.l2),
    P_P3_Out: convertPower(report.instantaneous_power?.active?.negative?.l3),

    // Voltage measurements per phase
    V_P1: report.voltage?.l1,
    V_P2: report.voltage?.l2,
    V_P3: report.voltage?.l3,

    // Current measurements per phase
    I_P1: report.current?.l1,
    I_P2: report.current?.l2,
    I_P3: report.current?.l3,

    // Total energy consumption and export (kWh)
    E_In: report.energy?.active?.positive?.total,
    E_Out: report.energy?.active?.negative?.total,

    // Tariff-based energy measurements
    E_In_T1: report.energy?.active?.positive?.t1,
    E_In_T2: report.energy?.active?.positive?.t2,
    E_Out_T1: report.energy?.active?.negative?.t1,
    E_Out_T2: report.energy?.active?.negative?.t2,

    // Reactive power (converted from kvar to var)
    rP_In: convertPower(report.instantaneous_power?.reactive?.positive?.total),
    rP_Out: convertPower(report.instantaneous_power?.reactive?.negative?.total),

    // Power factor
    PF: report.power_factor,
  };
}

/**
 * Import minus export, or null when the device reported neither field.
 * Null (not 0) keeps a live event that lacks the field from writing a false 0 W. When only one
 * direction is reported the other is 0, as a meter without export simply omits it.
 */
function netPower(powerIn: unknown, powerOut: unknown): number | null {
  const isReported = (value: unknown) => !Number.isNaN(safeNumber(value, Number.NaN));
  if (!isReported(powerIn) && !isReported(powerOut)) return null;
  return safeNumber(powerIn, 0) - safeNumber(powerOut, 0);
}

/**
 * Calculates net power values (import - export) for total and per-phase measurements.
 * Provides unified power values where positive indicates consumption and negative indicates generation.
 *
 * @param data - Power data object with P_In, P_Out, and phase-specific fields
 * @returns Combined power values with total and per-phase measurements
 */
export function calculatePower(data: LiveData | null | undefined): NetPower {
  // Ensure valid input data
  if (!data || typeof data !== 'object') {
    return {
      total: null,
      phase1: null,
      phase2: null,
      phase3: null,
    };
  }

  return {
    total: netPower(data.P_In, data.P_Out),
    phase1: netPower(data.P_P1_In, data.P_P1_Out),
    phase2: netPower(data.P_P2_In, data.P_P2_Out),
    phase3: netPower(data.P_P3_In, data.P_P3_Out),
  };
}
