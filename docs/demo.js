import { priceChangeOrder } from './lib.js';

const byId = (id) => document.getElementById(id);
const form = byId('inputs');
const picker = byId('line');
const dollars = new Intl.NumberFormat('en-US');
let pricedLines = [];

function scaledHundred(value, label) {
  const parts = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value?.trim() ?? '');
  if (!parts) throw new Error(`${label} needs a nonnegative number with up to two decimal places`);
  const result = Number(BigInt(parts[1]) * 100n + BigInt((parts[2] ?? '').padEnd(2, '0')));
  if (!Number.isSafeInteger(result)) throw new Error(`${label} is too large`);
  return result;
}

function money(cents) {
  if (cents === undefined) return '—';
  const amount = BigInt(Math.abs(cents));
  const sign = cents < 0 ? '−' : '';
  return `${sign}$${dollars.format(amount / 100n)}.${String(amount % 100n).padStart(2, '0')}`;
}

function tableRow(label, values) {
  const row = document.createElement('tr');
  const heading = document.createElement('th');
  heading.scope = 'row';
  heading.textContent = label;
  row.append(heading);
  for (const value of values) {
    const cell = document.createElement('td');
    cell.textContent = value;
    row.append(cell);
  }
  return row;
}

function records(text, maxFields, label) {
  return text.split(/\r?\n/).filter((line) => line.trim()).map((line, index) => {
    const fields = line.split('|').map((part) => part.trim());
    if (fields.length > maxFields) throw new Error(`Too many fields on ${label} row ${index + 1}`);
    return fields;
  });
}

function inputLines(text) {
  return records(text, 8, 'cost line').map((fields, index) => {
    const [id, sovId, kind, dollars, direction, burden, tier, taxable] = fields;
    if (taxable && taxable !== 'yes' && taxable !== 'no') {
      throw new Error(`Taxable must be yes or no on cost line ${index + 1}`);
    }
    return {
      id, sovId, kind, direction: direction || undefined,
      amountCents: scaledHundred(dollars, `Amount on cost line ${index + 1}`),
      burdenBps: burden ? scaledHundred(burden, `Burden on cost line ${index + 1}`) : undefined,
      tier: tier ? Number(tier) : undefined,
      taxable: taxable ? taxable === 'yes' : undefined,
    };
  });
}

function drawMarkup() {
  const line = pricedLines[picker.selectedIndex];
  if (!line) return;
  byId('markup-caption').textContent = `${line.id} · SOV code ${line.sovId}`;
  byId('burden').textContent = `Cost before burden ${money(line.amountCents)} · Labor burden ${money(line.burdenCents)}.`;
  const steps = [
    ...line.subcontractorMarkups.map((step) => ({ ...step, label: `Sub tier ${step.tier}` })),
    { ...line.primeMarkup, label: line.kind === 'subcontract' ? 'Prime on subcontract' : 'Prime self-performed' },
  ];
  const rows = document.createDocumentFragment();
  for (const step of steps) {
    rows.append(tableRow(step.label, [
      money(step.baseCents), `${step.appliedBps / 100}%`, money(step.markupCents),
    ]));
  }
  byId('markup-steps').replaceChildren(rows);
}

function calculate() {
  const data = new FormData(form);
  const scaled = (key, label) => scaledHundred(data.get(key), label);
  try {
    const schedule = records(data.get('sov'), 2, 'SOV').map(([id, dollars], index) => ({
      id, amountCents: scaledHundred(dollars, `Amount on SOV row ${index + 1}`),
    }));
    const result = priceChangeOrder({
      contractSumCents: scaled('contract', 'Original contract'),
      creditPolicy: data.get('credit'),
      lines: inputLines(data.get('lines')),
      markup: {
        primeSelf: { rateBps: scaled('selfRate', 'Prime self rate'), capBps: scaled('selfCap', 'Prime self cap') },
        primeSub: { rateBps: scaled('subRate', 'Prime on sub rate'), capBps: scaled('subCap', 'Prime on sub cap') },
        subcontractorTiers: records(data.get('tiers'), 2, 'subcontractor tier').map(([rate, cap], index) => ({
          rateBps: scaledHundred(rate, `Tier ${index + 1} rate`),
          capBps: scaledHundred(cap, `Tier ${index + 1} cap`),
        })),
      },
      cascade: {
        order: data.get('order'),
        taxBase: data.get('taxBase'),
        taxRateBps: scaled('tax', 'Sales tax'),
        bondRateBps: scaled('bond', 'Bond'),
        taxIncludesBond: data.has('taxBond'),
      },
      scheduleOfValues: schedule.length ? schedule : undefined,
    });

    byId('original').textContent = money(result.originalContractSumCents);
    byId('change').textContent = money(result.totals.changeCents);
    byId('adjusted').textContent = money(result.adjustedContractSumCents);
    const rows = document.createDocumentFragment();
    const options = document.createDocumentFragment();
    const selected = picker.value;
    pricedLines = result.lines;
    for (const line of pricedLines) {
      rows.append(tableRow(line.id, [
        money(line.directCents), money(line.subcontractorMarkupCents), money(line.primeMarkupCents),
        money(line.taxCents), money(line.bondCents), money(line.totalCents),
      ]));
      const option = document.createElement('option');
      option.value = line.id;
      option.textContent = line.id;
      options.append(option);
    }
    const sovRows = document.createDocumentFragment();
    for (const row of result.sov) {
      sovRows.append(tableRow(row.id, [money(row.originalCents), money(row.changeCents), money(row.adjustedCents)]));
    }
    byId('line-prices').replaceChildren(rows);
    byId('sov-rollup').replaceChildren(sovRows);
    picker.replaceChildren(options);
    const selectedIndex = pricedLines.findIndex(({ id }) => id === selected);
    picker.selectedIndex = Math.max(0, selectedIndex);
    drawMarkup();
    byId('results').hidden = false;
    byId('error').textContent = '';
  } catch (error) {
    byId('results').hidden = true;
    byId('error').textContent = error.message;
  }
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  calculate();
});
picker.addEventListener('change', drawMarkup);
calculate();
