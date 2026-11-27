/*
MIT License

Copyright (c) 2026 shihaowei49-cloud contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.
*/

const BPS = 10_000n;
const KINDS = new Set(['labor', 'materials', 'equipment', 'subcontract']);

function amount(value, name) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a nonnegative safe integer in cents`);
  }
  return BigInt(value);
}

function outputCents(value) {
  const result = Number(value);
  if (!Number.isSafeInteger(result)) throw new RangeError('Calculated cents exceed the safe integer range');
  return result;
}

function rate(value, name) {
  if (!Number.isInteger(value) || value < 0 || value > Number(BPS)) {
    throw new RangeError(`${name} must be an integer from 0 to 10000 basis points`);
  }
  return value;
}

function cappedRate({ rateBps = 0, capBps = Number(BPS) }, name) {
  return Math.min(rate(rateBps, `${name}.rateBps`), rate(capBps, `${name}.capBps`));
}

function markupRates({ primeSelf = {}, primeSub = {}, subcontractorTiers = [] }) {
  if (!Array.isArray(subcontractorTiers)) throw new TypeError('subcontractorTiers must be an array');
  return {
    self: cappedRate(primeSelf, 'primeSelf'),
    sub: cappedRate(primeSub, 'primeSub'),
    tiers: Array.from(subcontractorTiers, (rule, index) => cappedRate(rule, `subcontractorTiers[${index}]`)),
  };
}

function oneOf(value, choices, name) {
  if (!choices.includes(value)) throw new RangeError(`${name} must be ${choices.join(' or ')}`);
  return value;
}

function cascadeRules({
  order = 'tax-then-bond', taxRateBps = 0, bondRateBps = 0, taxBase = 'direct', taxIncludesBond = false,
}) {
  if (typeof taxIncludesBond !== 'boolean') throw new TypeError('cascade.taxIncludesBond must be a boolean');
  return {
    order: oneOf(order, ['tax-then-bond', 'bond-then-tax'], 'cascade.order'),
    taxRate: rate(taxRateBps, 'cascade.taxRateBps'),
    bondRate: rate(bondRateBps, 'cascade.bondRateBps'),
    taxBase: oneOf(taxBase, ['direct', 'marked-up'], 'cascade.taxBase'),
    taxIncludesBond,
  };
}

function identifier(value, name) {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${name} must be a nonempty string`);
  return value;
}

function percent(base, basisPoints) {
  return (base * BigInt(basisPoints) + BPS / 2n) / BPS;
}

function priceLine(line, defaultDirection, creditPolicy, rates, cascade) {
  const {
    id, sovId, kind, amountCents, direction = defaultDirection, burdenBps = 0,
    tier = kind === 'subcontract' ? 1 : 0, taxable = kind === 'materials' || kind === 'equipment',
  } = line;
  identifier(id, 'Line id');
  identifier(sovId, 'Line sovId');
  if (!KINDS.has(kind)) throw new RangeError('Line kind must be labor, materials, equipment, or subcontract');
  oneOf(direction, ['add', 'deduct'], 'direction');
  if (typeof taxable !== 'boolean') throw new TypeError('Line taxable must be a boolean');
  const isSub = kind === 'subcontract';
  if (!Number.isInteger(tier) || (isSub ? tier < 1 || tier > rates.tiers.length : tier !== 0)) {
    throw new RangeError('Line tier must be a configured subcontractor tier or 0 for self-performed work');
  }
  const burdenRate = rate(burdenBps, 'burdenBps');
  if (kind !== 'labor' && burdenRate !== 0) throw new RangeError('Only labor lines can carry burdenBps');

  const base = amount(amountCents, 'Line amountCents');
  const burden = percent(base, burdenRate);
  const direct = base + burden;
  const includeAddOns = direction === 'add' || creditPolicy === 'mirror';
  const sign = direction === 'add' ? 1n : -1n;
  const signedCents = (value) => outputCents(sign * value);
  const markupStep = (markupBase, appliedBps) => {
    const markup = percent(markupBase, appliedBps);
    return { baseCents: signedCents(markupBase), appliedBps, markupCents: signedCents(markup) };
  };

  let subTotal = direct;
  const subcontractorMarkups = [];
  for (let level = tier; level >= 1; level--) {
    const step = markupStep(subTotal, includeAddOns ? rates.tiers[level - 1] : 0);
    subcontractorMarkups.push({ tier: level, ...step });
    subTotal += BigInt(step.markupCents) * sign;
  }
  const primeMarkup = markupStep(subTotal, includeAddOns ? (isSub ? rates.sub : rates.self) : 0);
  const prime = BigInt(primeMarkup.markupCents) * sign;
  const markedUp = subTotal + prime;
  const taxableBase = cascade.taxBase === 'direct' ? direct : markedUp;
  const taxRate = taxable ? cascade.taxRate : 0;
  const bondRate = includeAddOns ? cascade.bondRate : 0;

  let tax;
  let bond;
  if (cascade.order === 'tax-then-bond') {
    tax = percent(taxableBase, taxRate);
    bond = percent(markedUp + tax, bondRate);
  } else {
    bond = percent(markedUp, bondRate);
    tax = percent(taxableBase + (cascade.taxIncludesBond ? bond : 0n), taxRate);
  }

  return {
    id, sovId, kind, direction, tier, taxable,
    amountCents: signedCents(base),
    burdenCents: signedCents(burden),
    directCents: signedCents(direct),
    subcontractorMarkups,
    subcontractorMarkupCents: signedCents(subTotal - direct),
    primeMarkup,
    primeMarkupCents: signedCents(prime),
    taxCents: signedCents(tax),
    bondCents: signedCents(bond),
    totalCents: signedCents(markedUp + tax + bond),
  };
}

function originalSchedule(scheduleOfValues, originalContract) {
  const schedule = new Map();
  if (scheduleOfValues === undefined) return schedule;
  if (!Array.isArray(scheduleOfValues)) throw new TypeError('scheduleOfValues must be an array');
  let sum = 0n;
  for (const { id, amountCents } of scheduleOfValues) {
    identifier(id, 'SOV id');
    if (schedule.has(id)) throw new RangeError('SOV IDs must be unique');
    const original = amount(amountCents, 'SOV amountCents');
    schedule.set(id, { original, change: 0n });
    sum += original;
  }
  if (sum !== originalContract) throw new RangeError('Schedule of values must sum to contractSumCents');
  return schedule;
}

/** Price line-level change orders and reconcile signed changes to the contract and SOV. */
export function priceChangeOrder({
  contractSumCents, lines, direction = 'add', creditPolicy = 'direct-only',
  markup = {}, cascade = {}, scheduleOfValues,
}) {
  const original = amount(contractSumCents, 'contractSumCents');
  if (!Array.isArray(lines) || lines.length === 0) throw new TypeError('lines must be a nonempty array');
  oneOf(direction, ['add', 'deduct'], 'direction');
  oneOf(creditPolicy, ['direct-only', 'mirror'], 'creditPolicy');

  const rates = markupRates(markup);
  const rules = cascadeRules(cascade);
  const schedule = originalSchedule(scheduleOfValues, original);
  const ids = new Set();
  const totals = {
    directCents: 0n, subcontractorMarkupCents: 0n, primeMarkupCents: 0n,
    taxCents: 0n, bondCents: 0n, changeCents: 0n,
  };

  const pricedLines = Array.from(lines, (line) => {
    const priced = priceLine(line, direction, creditPolicy, rates, rules);
    if (ids.has(priced.id)) throw new RangeError('Line IDs must be unique');
    ids.add(priced.id);
    const { sovId, totalCents } = priced;
    if (!schedule.has(sovId)) schedule.set(sovId, { original: 0n, change: 0n });
    schedule.get(sovId).change += BigInt(totalCents);
    totals.changeCents += BigInt(totalCents);
    totals.directCents += BigInt(priced.directCents);
    totals.subcontractorMarkupCents += BigInt(priced.subcontractorMarkupCents);
    totals.primeMarkupCents += BigInt(priced.primeMarkupCents);
    totals.taxCents += BigInt(priced.taxCents);
    totals.bondCents += BigInt(priced.bondCents);
    return priced;
  });

  const adjusted = original + totals.changeCents;
  if (adjusted < 0n) throw new RangeError('Adjusted contract sum cannot be negative');

  return {
    originalContractSumCents: contractSumCents,
    adjustedContractSumCents: outputCents(adjusted),
    totals: Object.fromEntries(Object.entries(totals).map(([name, value]) => [name, outputCents(value)])),
    lines: pricedLines,
    sov: Array.from(schedule, ([id, { original: base, change }]) => {
      const row = { id, changeCents: outputCents(change) };
      if (scheduleOfValues !== undefined) {
        row.originalCents = outputCents(base);
        row.adjustedCents = outputCents(base + change);
      }
      return row;
    }),
  };
}
