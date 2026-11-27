import assert from 'node:assert/strict';
import test from 'node:test';
import { priceChangeOrder } from '../src/index.js';

const markup = {
  primeSelf: { rateBps: 1500, capBps: 1000 },
  primeSub: { rateBps: 750, capBps: 500 },
  subcontractorTiers: [{ rateBps: 1000 }, { rateBps: 750, capBps: 500 }],
};
const cascade = { order: 'tax-then-bond', taxRateBps: 800, bondRateBps: 200, taxBase: 'marked-up' };
const lines = [
  { id: 'Crew', sovId: '03', kind: 'labor', amountCents: 10_000, burdenBps: 2500 },
  { id: 'Concrete', sovId: '03', kind: 'materials', amountCents: 10_000 },
  { id: 'Controls', sovId: '26', kind: 'subcontract', amountCents: 20_000, tier: 2 },
  { id: 'Lift', sovId: '01', kind: 'equipment', amountCents: 5000, direction: 'deduct' },
];

test('caps and burden reconcile a mixed change to the adjusted contract sum', () => {
  const result = priceChangeOrder({ contractSumCents: 1_000_000, lines, markup, cascade });
  assert.deepEqual(result.lines.map((line) => line.totalCents), [14_025, 12_118, 24_740, -5400]);
  assert.equal(result.lines[0].burdenCents, 2500);
  assert.deepEqual(result.totals, {
    directCents: 37_500,
    subcontractorMarkupCents: 3100,
    primeMarkupCents: 3405,
    taxCents: 480,
    bondCents: 998,
    changeCents: 45_483,
  });
  assert.equal(result.adjustedContractSumCents, 1_045_483);
});

test('subcontractor markup runs from deepest tier toward prime with cents at each step', () => {
  const { lines: [line] } = priceChangeOrder({
    contractSumCents: 0, lines: [lines[2]], markup,
  });
  assert.deepEqual(line.subcontractorMarkups, [
    { tier: 2, baseCents: 20_000, appliedBps: 500, markupCents: 1000 },
    { tier: 1, baseCents: 21_000, appliedBps: 1000, markupCents: 2100 },
  ]);
  assert.deepEqual(line.primeMarkup, { baseCents: 23_100, appliedBps: 500, markupCents: 1155 });
});

test('tax and bond use the configured cascade and attributable bond option', () => {
  const options = { contractSumCents: 0, lines: [lines[1]], markup };
  const addOns = { taxRateBps: 800, bondRateBps: 200, taxIncludesBond: true };
  for (const [order, tax, bond, total] of [
    ['tax-then-bond', 800, 236, 12_036],
    ['bond-then-tax', 818, 220, 12_038],
  ]) {
    const { lines: [line] } = priceChangeOrder({ ...options, cascade: { ...addOns, order } });
    assert.deepEqual([line.taxCents, line.bondCents, line.totalCents], [tax, bond, total]);
  }
  const { lines: [line] } = priceChangeOrder({
    ...options, cascade: { ...addOns, order: 'bond-then-tax', taxIncludesBond: false },
  });
  assert.equal(line.taxCents, 800);
});

test('mirror credits reverse an additive line while direct-only retains burden', () => {
  const options = { contractSumCents: 100_000, lines: [lines[0]], markup, cascade };
  const add = priceChangeOrder(options);
  const credit = priceChangeOrder({ ...options, direction: 'deduct', creditPolicy: 'mirror' });
  assert.equal(credit.totals.changeCents, -add.totals.changeCents);
  assert.equal(credit.lines[0].primeMarkup.baseCents, -12_500);
  const direct = priceChangeOrder({ ...options, direction: 'deduct' });
  assert.equal(direct.lines[0].burdenCents, -2500);
  assert.equal(direct.lines[0].primeMarkup.appliedBps, 0);
  assert.equal(direct.totals.changeCents, -12_500);
});

test('SOV retains untouched rows, groups changes, and opens new codes at zero', () => {
  const result = priceChangeOrder({
    contractSumCents: 1_000_000, lines, markup, cascade,
    scheduleOfValues: [
      { id: '01', amountCents: 50_000 },
      { id: '03', amountCents: 500_000 },
      { id: '09', amountCents: 450_000 },
    ],
  });
  assert.deepEqual(result.sov.map(({ id, originalCents, changeCents, adjustedCents }) =>
    [id, originalCents, changeCents, adjustedCents]), [
    ['01', 50_000, -5400, 44_600],
    ['03', 500_000, 26_143, 526_143],
    ['09', 450_000, 0, 450_000],
    ['26', 0, 24_740, 24_740],
  ]);
  assert.equal(result.sov.reduce((total, row) => total + row.adjustedCents, 0), result.adjustedContractSumCents);
});

test('explicit taxability overrides the default and half cents round per line', () => {
  const { lines: priced } = priceChangeOrder({
    contractSumCents: 0,
    lines: [
      { ...lines[0], amountCents: 5, burdenBps: 1000, taxable: true },
      { ...lines[1], amountCents: 5, taxable: false },
    ],
    cascade: { taxRateBps: 1000 },
  });
  assert.equal(priced[0].burdenCents, 1);
  assert.deepEqual(priced.map((line) => line.taxCents), [1, 0]);
});

test('validation rejects invalid rate, tier, direction, SOV, amounts, or cascade', () => {
  const input = { contractSumCents: 100_000, lines };
  assert.throws(() => priceChangeOrder(input), /tier/);
  assert.throws(() => priceChangeOrder({ ...input, markup, direction: 'unknown' }), /direction/);
  assert.throws(() => priceChangeOrder({ ...input, markup, creditPolicy: 'unknown' }), /creditPolicy/);
  assert.throws(() => priceChangeOrder({ ...input, markup, cascade: { order: 'unknown' } }), /cascade.order/);
  assert.throws(() => priceChangeOrder({ ...input, markup: { primeSelf: { capBps: -1 } } }), /capBps/);
  assert.throws(() => priceChangeOrder({ ...input, lines: [{ ...lines[0], amountCents: -1 }] }), /amountCents/);
  assert.throws(() => priceChangeOrder({ ...input, lines: [{ ...lines[0], kind: 'rental' }] }), /kind/);
  assert.throws(() => priceChangeOrder({ ...input, lines: [{ ...lines[1], taxable: 1 }] }), /taxable/);
  assert.throws(() => priceChangeOrder({ ...input, lines: [lines[0], lines[0]] }), /unique/);
  assert.throws(() => priceChangeOrder({ ...input, markup, scheduleOfValues: [] }), /contractSumCents/);
  assert.throws(() => priceChangeOrder({
    ...input, markup, scheduleOfValues: [{ id: '01', amountCents: 0 }, { id: '01', amountCents: 100_000 }],
  }), /unique/);
  assert.throws(() => priceChangeOrder({ contractSumCents: 0, lines: [lines[3]] }), /Adjusted contract sum/);
});

test('safe-integer boundary accepts an exact adjustment and rejects overflow', () => {
  const input = {
    contractSumCents: Number.MAX_SAFE_INTEGER - 1,
    lines: [{ ...lines[1], amountCents: 1 }],
  };
  assert.equal(priceChangeOrder(input).adjustedContractSumCents, Number.MAX_SAFE_INTEGER);
  assert.throws(() => priceChangeOrder({ ...input, contractSumCents: Number.MAX_SAFE_INTEGER }), /safe integer/);
});
