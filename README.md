# ClaimGuard

MIT-licensed open-core library and audit console that catches AI support/voice bot hallucinations before they become binding financial liabilities.

## What it detects

1. **Phantom actions (`critical`)**: Bot claims *"I have processed your refund"* or *"we've shipped a free replacement"* without a `succeeded` backend tool call.
2. **Refund window breaches (`critical`)**: Bot approves a refund on an order older than `maxRefundDays` or invents a longer window (e.g. "60-day refund" against a 30-day policy).
3. **Discount & waiver breaches (`high`)**: Bot exceeds `maxDiscountPercent`, promises forbidden fee waivers or price matching, or emits banned guarantee language.
4. **Refusal-aware filtering**: Polite policy refusals (*"I cannot process a refund because your order is 45 days old"*) pass cleanly with zero false positives.

## Run locally

```sh
npm install
npm run typecheck
npm test
npm run build
npm run dev
```

- Client dev UI: `http://127.0.0.1:4630`
- API server: `http://127.0.0.1:4631`
