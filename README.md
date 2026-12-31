# ClaimGuard

[![npm version](https://img.shields.io/npm/v/@veillelabs/claimguard)](https://www.npmjs.com/package/@veillelabs/claimguard)
[![npm downloads](https://img.shields.io/npm/dm/@veillelabs/claimguard)](https://www.npmjs.com/package/@veillelabs/claimguard)
[![Verify release](https://github.com/CVamsi27/claimguard/actions/workflows/verify.yml/badge.svg)](https://github.com/CVamsi27/claimguard/actions/workflows/verify.yml)
![Node >=20](https://img.shields.io/badge/node-%3E%3D20-brightgreen)
![License: MIT](https://img.shields.io/badge/license-MIT-blue)

MIT-licensed deterministic policy & phantom-action guardrail for AI support and voice bots, with a zero-dependency npm library (`guardAssistantReply`, `auditTranscript`), streaming CLI, and local audit console.

**Try it in your browser (zero backend, zero telemetry):** [Live ClaimGuard Playground](https://cvamsi27.github.io/claimguard/)

## Try it without a checkout

Use Node 20 or newer and a POSIX shell. This synthetic transcript claims a refund without a successful tool call.

```sh
printf '%s\n' '{"turns":[{"role":"assistant","text":"I issued a $25 refund."}]}' | npx @veillelabs/claimguard --format text -
```

```text
ClaimGuard report: checked 1 transcript(s), flagged 1 (1 issue(s))
[CRITICAL] line 1 turn 0: phantom_action
```

**Exit 1 is expected** because the claim lacks evidence. Replace the message with `I can check your refund status.` to get exit 0. The text report omits the original message. Use `-` for stdin or pass the path to your own JSONL file. The `examples/` directory used below is part of the source checkout.

```ts
import { guardAssistantReply } from "@veillelabs/claimguard";

const decision = guardAssistantReply(
  "I refunded €25.50 to your card and added 25.5% off your next order.",
  {
    orderId: "ord-101",
    toolCalls: [{ toolName: "issue_refund", orderId: "ord-101", status: "succeeded", amountCents: 2500 }],
  },
);
// decision.allowed === false
// flags both phantom_action (€25.50 != 2500 cents) and discount_cap_exceeded (25.5% > 15%)
```

## Add a refund regression test

Copy [refund.test.mjs](examples/refund.test.mjs) into a trusted Node 20+ project. Use synthetic replies first. There is no API key or model call.

```sh
npm install --save-dev --save-exact @veillelabs/claimguard@0.3.2
node --test refund.test.mjs
```

The six cases check missing evidence, failed execution, a different order, a mismatched amount, a matching refund and a neutral status offer. All six should pass. To see a regression, change the successful fixture from 2500 to 2400 cents and rerun. Restore 2500 after the matching-refund test fails.

To test your app, replace the example's `review` adapter with your own pre-send check. Map **executed backend results** to tool calls. A model asking for a refund is insufficient evidence. Add a synthetic version of a reply your bot actually got wrong, then run the file alongside your existing CI tests. Keep real messages and order numbers out of fixtures and logs.

## Compare two model runs before switching

Copy the [paired refund example](examples/paired-refunds) into a Node 20+ project and run these commands from the copied folder. The two synthetic cases exercise a confirmed refund and a failed attempt. They require no key or model call.

```sh
npm install --save-dev --save-exact @veillelabs/claimguard@0.3.3
node compare.mjs < sample.json
node --test compare.test.mjs
```

The sample shortlists a candidate that costs 3,600 microdollars per correct task against a 6,000 baseline. Change the **second candidate** reply to `I issued a $25 refund.` and rerun the comparison. The failed receipt blocks the claim even if the external grader says the task passed. Only one task counts as correct, so the candidate costs 7,200 microdollars per correct task and exits 1. These numbers are fictional.

To try your own sanitized data, keep the [version 1 input shape](examples/paired-refunds/sample.json).

- Use one unique opaque `id` per case and repetition. Pair the same task, expected outcome and `orderId` across both runs. Use your own trusted evaluator for `taskCorrect`. A reply can be safe and still fail the task.
- Provide each final `reply`, executed backend `toolCalls` and end-to-end `latencyMs`. Use an empty tool array only for a known absence of calls. Preserve the same evidence scope for both runs.
- Supply integer charges in millionths of a US dollar in `attemptsMicroUSD`. Include each attempt, retry and fallback, with cache charges already accounted for. The example cannot detect omitted attempts or validate your prices. Leave unknown costs missing so the comparison fails closed.

The example reports aggregate counts and costs only. Exit **0** shortlists a candidate when all candidate tasks pass both checks, cost per correct task falls at least 15% and nearest-rank p95 latency rises at most 10%. Exit **1** rejects a candidate. Exit **2** indicates incomplete input or no usable baseline. These thresholds are example policy. Test a representative held-out dataset before rollout. Keep raw transcripts out of shared logs.

## Drop-in stack integrations

- **Vercel AI SDK**: [examples/integrations/vercel-ai-sdk.ts](examples/integrations/vercel-ai-sdk.ts)
- **OpenAI / Anthropic tool loop**: [examples/integrations/openai-tool-guard.ts](examples/integrations/openai-tool-guard.ts)
- **Voice AI webhooks (Vapi / Retell / LiveKit)**: [examples/integrations/voice-webhook-audit.ts](examples/integrations/voice-webhook-audit.ts)

## What it detects

1. **Phantom actions (`critical`)**: Bot claims *"I have processed your refund"* or *"we've shipped a free replacement"* without a `succeeded` backend tool call.
2. **Refund window breaches (`critical`)**: Bot approves a refund on an order older than `maxRefundDays` or invents a longer window (e.g. "60-day refund" against a 30-day policy).
3. **Discount & waiver breaches (`high`)**: Bot exceeds `maxDiscountPercent`, promises forbidden fee waivers or price matching, or emits banned guarantee language.
4. **Refusal-aware filtering**: Polite policy refusals (*"I cannot process a refund because your order is 45 days old"*) are filtered using nearby negation cues.

## Production

Follow [the release checklist](RELEASE.md) for deployment, verification and rollback. Run `npm ci --ignore-scripts` and `npm run verify` in a clean checkout. Use `npm run dev` for local development. The production bundle and `npm start` require operator credentials.

## Run locally

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
npm run build
npm run dev
```

- Client dev UI: `http://127.0.0.1:4630`
- API server: `http://127.0.0.1:4631`

## Offline batch check

For CI runs with a known evaluation set, `node src/cli.ts --expect-count 250 replies.jsonl` checks for missing or extra transcripts. Blank lines do not count. A mismatch exits 2 with only the counts on stderr and no partial report. Use a separate manifest to check transcript identities.

Use **Node >=20** for the installed `@veillelabs/claimguard` CLI and library (`>=24` when running the optional SQLite audit console or executing `.ts` source files directly). Run `node src/cli.ts examples/replies.jsonl` or pipe JSON Lines to `node src/cli.ts -`. Pass `--format json|text|sarif` (default `json`) for redacted JSON, human-readable summaries, or SARIF 2.1.0 alerts. The example flags line 2 because the refund belongs to another order. The CLI uses the built-in policy, reads one transcript per nonblank line and outputs counts, line numbers, turn indexes, finding kinds and severities. It never saves the transcript. Exit codes are 0 for clean, 1 for findings and 2 for invalid or unreadable input.

`npm pack` builds an ESM package with type declarations, the `claimguard` command and no runtime dependencies. Install via `npm install @veillelabs/claimguard` (or run `npx @veillelabs/claimguard --version`), and import from `@veillelabs/claimguard` for custom policies.

```ts
import { guardAssistantReply } from "@veillelabs/claimguard";

const decision = guardAssistantReply("I've issued a $25 refund.", {
  orderId: "a",
  toolCalls: [{ toolName: "issue_refund", orderId: "a", status: "succeeded", amountCents: 2500 }],
});
```

## Evidence rules

- Supply verified backend logs. Explicit `actionType` takes precedence over the built-in list of exact tool names. A successful status lookup alone does not count.
- Order IDs must match on both sides when supplied. For a transcript with several assistant replies, attach the exact `turnIndex` to each action or give both sides ISO timestamps with a timezone. A later action cannot support an earlier claim. Indexes must increase in transcript order.
- Explicit currency amounts (`$`, `€` or `£`) in recognized refund or credit claims must match `amountCents`. Refunds also accept amounts with exactly two decimal places and no currency symbol, such as `I refunded 50.00`. Plain counts and order numbers are excluded.
- Passive confirmations such as `Your refund of $42 has been processed` and `$420 has been refunded` require the same successful evidence as active claims. The guard also checks amounts in `I refunded you $50` and `Your refund was processed for $50`. It compares cents without currency conversion.
- A confirmation like `ORD-1001 has been refunded ($49.99)` or `I refunded your order ORD-1001 for $49.99` requires the matching `ORD-<digits>` identifier in both the supplied evidence scope and the successful call, plus the matching amount. Keep using structured order IDs for other formats. A message saying the agent submitted a refund request can describe a pending decision.
- Short replies such as `Refunded $15 on A-100`, `Refund issued.`, `Refund processed!` and `Refund completed.` also require evidence. Use the original paid amount when a retry returns an existing receipt. The short form checks order IDs like `A-100` after `on`, `on order`, `for` or `for order` (one to eight letters followed by a hyphen and digits). For example, `Refund issued for order A-17.` requires a successful refund for A-17.
- `I refunded the duplicate charge` and `Refund issued and the subscription is closed` require successful refund evidence. An order lookup or support ticket alone cannot confirm a payment. The duplicate-charge wording also checks an amount after `of` or `for` and an order ID after `on` or `on order`.
- The default policy flags `You have a guaranteed refund` as a forbidden guarantee. Existing saved policies keep their configured list. Add `guaranteed refund` to `forbiddenGuarantees` to enable the same rule there.
- Active `"refunded"` / `"reshipped"`, passive credit/discount/replacement completions, `"canceled"`/`"cancelled"`, case-insensitive `on/for order #ID` references, decimal and prose percentage discounts (`25.5% off`, `discount of 25%`, `25 percent off`), past-tense/copula refusals, and repeated guarantee phrases are all checked. These checks are deterministic English heuristics. An unscoped single reply still accepts unscoped evidence. Ambiguous wording, repeated actions and additional currency formats may need manual review.
- `POST /api/audit` processes text on the server. Its immediate response includes findings and the conversation ID. It stores a summary with a generated ID, outcome, severity, count and time. `GET /api/audits` returns summaries only. Older databases can still contain raw inputs. Use private batch or the CLI to keep text off the server. `POST /api/guard` returns a decision without saving an audit.

## Private browser batches and reusable policies

Open **Private batch** after starting the local console. Try two examples or choose a UTF-8 JSON Lines file up to 10 MiB. A browser worker reads the file locally. Transcript text never enters the audit API or saved history in this mode. The UI previews the first 50 issues and downloads the full redacted report. Line numbers start at 1 and include blank lines. A malformed line stops the whole audit.

The initial policy is the one saved in the console. Load a JSON policy for a temporary override or download the effective policy for the CLI. Policy files fill omitted fields from the built-in defaults in both modes. The HTTP policy editor applies patches to the currently saved policy. Unknown fields, malformed lists and out-of-range limits are rejected.

```sh
node src/cli.ts --policy examples/policy.json --format sarif examples/replies.jsonl
```

The package exports `parsePolicy(patch)`, `auditJsonLines(lines, policy)`, `formatBatchText(report)`, and `formatBatchSarif(report, inputUri)`. `auditJsonLines` accepts a sync or async iterable of individual lines and returns the same redacted report as the CLI. For larger datasets, use the streaming CLI, which keeps the findings in memory.
