# Construction Change Order Markup

Price construction change orders line by line in integer cents. Trace labor burden, capped overhead and profit (OH&P), sales tax, and bond charges into the adjusted contract sum and schedule of values (SOV). Zero-dependency ESM for Node.js 20+ and browsers with native ES modules and BigInt.

## Quick start

```js
import { priceChangeOrder } from './src/index.js';

const result = priceChangeOrder({
  contractSumCents: 1_000_000,
  lines: [
    { id: 'Crew', sovId: '03', kind: 'labor', amountCents: 10_000, burdenBps: 2500 },
    { id: 'Concrete', sovId: '03', kind: 'materials', amountCents: 10_000 },
    { id: 'Controls', sovId: '26', kind: 'subcontract', amountCents: 20_000, tier: 2 },
    { id: 'Lift', sovId: '01', kind: 'equipment', amountCents: 5000, direction: 'deduct' },
  ],
  markup: {
    primeSelf: { rateBps: 1500, capBps: 1000 },
    primeSub: { rateBps: 750, capBps: 500 },
    subcontractorTiers: [{ rateBps: 1000 }, { rateBps: 750, capBps: 500 }],
  },
  cascade: { order: 'tax-then-bond', taxBase: 'marked-up', taxRateBps: 800, bondRateBps: 200 },
});

console.log(result.totals.changeCents);       // 45483
console.log(result.adjustedContractSumCents); // 1045483
console.log(result.sov.find(({ id }) => id === '03').changeCents); // 26143
```

## Line pricing

Pass a nonempty `lines` array and a nonnegative `contractSumCents` to `priceChangeOrder`. Each line uses a unique string `id`, a string `sovId`, a `kind`, and a nonnegative `amountCents`. Use safe integer cents and rate values between 0 and 10,000 basis points. For example, 500 basis points means 5%.

| Line kind | Direct cost | Markup route | Default taxable |
| --- | --- | --- | --- |
| `labor` | Amount plus optional `burdenBps` | Prime self | No |
| `materials` | Amount | Prime self | Yes |
| `equipment` | Equipment rental amount | Prime self | Yes |
| `subcontract` | Subcontract base amount | Deepest configured tier through tier 1, then prime on subcontract | No |

Set `taxable` to override the default. Configure each markup stage with `{ rateBps, capBps }`. The effective rate is the lower of the two. The requested rate defaults to zero and the cap defaults to 10,000 basis points. In `subcontractorTiers`, index zero represents tier 1, closest to the prime. Pass uncascaded costs for a subcontract line at its deepest applicable `tier` (default 1). Each tier adds its OH&P to the next tier's base. The prime has separate rules for self-performed and subcontracted work.

### Additions and credits

Use `direction: 'add'` (default) or `'deduct'` at the order level. Each line may override it. Pass positive magnitudes for both. Each percentage charge rounds half up at its stage, with the direction applied to the resulting amounts.

- `creditPolicy: 'direct-only'` (default) credits the direct cost, labor burden where applicable, and applicable sales tax. OH&P and bond adjustments are zero.
- `creditPolicy: 'mirror'` reverses the same direct cost, markup, tax, and bond as the corresponding additive lines.

### Bond and sales tax

| `cascade.order` | First stage | Second stage |
| --- | --- | --- |
| `tax-then-bond` (default) | Tax on taxable lines | Bond on marked-up cost plus tax |
| `bond-then-tax` | Bond on marked-up cost | Tax on taxable lines with optional attributable bond |

Set `taxBase` to `'direct'` (default) or `'marked-up'`. In the bond-first order, set `taxIncludesBond: true` to add the taxable line's bond charge to its tax base. Tax and bond rates default to zero. Supply the rates, bases, and rounding order specified by the change order's pricing terms.

### Contract and schedule of values

The result includes line-level `subcontractorMarkups` and `primeMarkup` with the base, effective rate, and signed charge. It also returns `totals`, `originalContractSumCents`, `adjustedContractSumCents`, and `sov`. The SOV rolls up signed line totals by code.

Supply `scheduleOfValues: [{ id, amountCents }]` for original and adjusted amounts by code. Original values must sum to the contract sum. Untouched codes stay in the rollup and new codes start at zero. Without a baseline, the rollup reports change amounts only. An adjusted contract total below zero or any calculated amount outside the safe-integer range raises an error.

## Test and run the demo

```sh
node --test
python3 -m http.server 8000 --bind 127.0.0.1 --directory docs
```

Open `http://127.0.0.1:8000/` to use the local demo. For GitHub Pages, select the repository branch and `/docs` as the publishing source. The demo loads its local `docs/lib.js` module. After editing the engine, run `cp src/index.js docs/lib.js` and `cmp src/index.js docs/lib.js` from the repository root.

[GitHub Pages demo](https://shihaowei49-cloud.github.io/construction-change-order-markup/) · [Construction Change Order Calculator](https://changeorder.shihaoeth.site/?utm_source=github_oss&utm_medium=repo_pages&utm_campaign=quality_wave_6) · [Equipment Rental Calculator](https://equiprent.shihaoeth.site/?utm_source=github_oss&utm_medium=repo_pages&utm_campaign=quality_wave_6)

Released under the [MIT License](./LICENSE).
