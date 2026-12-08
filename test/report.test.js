'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { convertReport, convertPower, calculatePower } = require('../lib/utils');
const { REPORT } = require('./helpers/device-server');

test('convertPower converts kW to W and maps invalid input to null', () => {
  assert.equal(convertPower(1.5), 1500);
  assert.equal(convertPower('2'), 2000);
  assert.equal(convertPower(0), 0);
  assert.equal(convertPower(null), null);
  assert.equal(convertPower(undefined), null);
  assert.equal(convertPower('abc'), null);
});

test('convertReport flattens the REST report into SSE field names', () => {
  assert.deepEqual(convertReport(REPORT), {
    P_In: 1500,
    P_Out: 250,
    P_P1_In: 500,
    P_P2_In: 500,
    P_P3_In: 500,
    P_P1_Out: 125,
    P_P2_Out: 125,
    P_P3_Out: 0,
    V_P1: 230,
    V_P2: 231,
    V_P3: 232,
    I_P1: 1,
    I_P2: 2,
    I_P3: 3,
    E_In: 100,
    E_Out: 10,
    E_In_T1: 60,
    E_In_T2: 40,
    E_Out_T1: 6,
    E_Out_T2: 4,
    rP_In: 300,
    rP_Out: 100,
    PF: 0.98,
  });
});

test('convertReport returns {} for missing or malformed input', () => {
  assert.deepEqual(convertReport(null), {});
  assert.deepEqual(convertReport({}), {});
  assert.deepEqual(convertReport({ report: 'x' }), {});
});

test('convertReport yields null power and undefined other fields for an empty report', () => {
  const out = convertReport({ report: {} });
  assert.equal(out.P_In, null);
  assert.equal(out.rP_Out, null);
  assert.equal(out.V_P1, undefined);
  assert.equal(out.PF, undefined);
});

test('calculatePower returns import minus export in total and per phase', () => {
  assert.deepEqual(calculatePower(convertReport(REPORT)), {
    total: 1250, phase1: 375, phase2: 375, phase3: 500,
  });
});

test('calculatePower treats missing fields as 0 rather than null', () => {
  assert.deepEqual(calculatePower({}), {
    total: 0, phase1: 0, phase2: 0, phase3: 0,
  });
  assert.deepEqual(calculatePower({ P_In: null, P_Out: 'x' }), {
    total: 0, phase1: 0, phase2: 0, phase3: 0,
  });
});

test('calculatePower returns nulls for a non-object', () => {
  assert.deepEqual(calculatePower(null), {
    total: null, phase1: null, phase2: null, phase3: null,
  });
});
