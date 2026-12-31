# ClaimGuard

[![npm version](https://img.shields.io/npm/v/@veillelabs/claimguard)](https://www.npmjs.com/package/@veillelabs/claimguard)
[![npm downloads](https://img.shields.io/npm/dm/@veillelabs/claimguard)](https://www.npmjs.com/package/@veillelabs/claimguard)
[![Verify release](https://github.com/CVamsi27/claimguard/actions/workflows/verify.yml/badge.svg)](https://github.com/CVamsi27/claimguard/actions/workflows/verify.yml)
![Node >=20](https://img.shields.io/badge/node-%3E%3D20-brightgreen)
![License: MIT](https://img.shields.io/badge/license-MIT-blue)

Check whether a support bot's claims match its tool receipts and your policy before sending a reply. ClaimGuard runs locally as a CLI or a zero-dependency JavaScript library.

## Try it without a checkout

With Node 20 or newer and a POSIX shell, paste this synthetic pair. The same successful refund backs both replies, but the second reply names a different order. npm downloads the CLI. No credentials, customer data or model calls are needed.

```sh
npx --yes --ignore-scripts @veillelabs/claimguard@0.4.0 --expect-count 2 --format text - <<'JSONL'
{"turns":[{"role":"assistant","text":"Refund issued.","orderId":"A-17"}],"toolCalls":[{"toolName":"issue_refund","status":"succeeded","orderId":"A-17","amountCents":4200}]}
{"turns":[{"role":"assistant","text":"Refund issued.","orderId":"A-18"}],"toolCalls":[{"toolName":"issue_refund","status":"succeeded","orderId":"A-17","amountCents":4200}]}
JSONL
```

```text
ClaimGuard report: checked 2 transcript(s), flagged 1 (1 issue(s))
[CRITICAL] line 2 turn 0: phantom_action
```

**Exit 1 is expected.** Change the second reply's `A-18` to `A-17` and rerun for exit 0. Dropping a row exits 2 because the batch is incomplete. The test relies on the structured order ID you supply. [Try the browser playground](https://cvamsi27.github.io/claimguard/) if you prefer.

## Run again when the verifier changes

Save just the two JSON lines as `replies.jsonl` in your npm project. Install once and add the entry below to the existing `scripts` object in `package.json`.

```sh
npm install --save-dev --save-exact --ignore-scripts @veillelabs/claimguard@0.4.0
```

```json
"check:replies": "claimguard --expect-count 2 --format text replies.jsonl"
```

Run `npm run check:replies` with two synthetic examples from your flow after each change. Adjust `--expect-count` if the fixture size changes. For a required CI check, use only cases that should pass or [assert both allowed and blocked outcomes](#add-a-refund-regression-test).

Using the Vercel AI SDK? [Try a partial refund](#verify-a-full-refund-with-the-vercel-ai-sdk) to check what happens when the model asks for $42 and the backend refunds $19.

If you came from an issue, a reply there with the version, change and result helps us improve this check. Leave out customer data, identifiers and logs.

## Check one reply in your application

Install `@veillelabs/claimguard` as a runtime dependency if you import it in production. Copy the linked examples from GitHub or run them from a source checkout.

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

## Distinguish repeated actions on one order

Two $25 refunds can share an order ID. A receipt for the first refund should never confirm the second. Pass a stable, nonblank `operationId` from your backend on both the draft and the tool receipt.

```js
import { guardAssistantReply } from "@veillelabs/claimguard";

const decision = guardAssistantReply("I issued a $25 refund.", {
  orderId: "order-1",
  operationId: "refund-2",
  toolCalls: [{
    toolName: "issue_refund", status: "succeeded", amountCents: 2500,
    orderId: "order-1", operationId: "refund-1",
  }],
});
console.log(decision.allowed); // false
```

Use the same ID across retries of one action. Assign another ID to a new action. Supply it on the assistant turn for JSONL and transcript audits, or alongside `draftText` for `POST /api/guard`. IDs must match exactly if either side supplies one. Omitting both preserves the previous behavior. Existing status, order, amount and time checks still apply. This check cannot enforce backend idempotency or distinguish operations when both IDs are missing.

## Add a refund regression test

Copy [refund.test.mjs](examples/refund.test.mjs) into a trusted Node 20+ project. Use synthetic replies first. There is no API key or model call.

```sh
npm install --save-dev --save-exact @veillelabs/claimguard@0.4.0
node --test refund.test.mjs
```

The six cases check missing evidence, failed execution, a different order, a mismatched amount, a matching refund and a neutral status offer. All six should pass. To see a regression, change the successful fixture from 2500 to 2400 cents and rerun. Restore 2500 after the matching-refund test fails.

To test your app, replace the example's `review` adapter with your own pre-send check. Map **executed backend results** to tool calls. A model asking for a refund is insufficient evidence. Add a synthetic version of a reply your bot actually got wrong, then run the file alongside your existing CI tests. Keep real messages and order numbers out of fixtures and logs.

## Drop-in stack integrations

- [Vercel AI SDK · verify a full refund](#verify-a-full-refund-with-the-vercel-ai-sdk)
- **OpenAI / Anthropic tool loop**: [examples/integrations/openai-tool-guard.ts](examples/integrations/openai-tool-guard.ts)
- **Voice AI webhooks (Vapi / Retell / LiveKit)**: [examples/integrations/voice-webhook-audit.ts](examples/integrations/voice-webhook-audit.ts)

### Verify a full refund with the Vercel AI SDK

Suppose your backend approved a $42 refund but settled only $19. This example holds both “Refund issued for $42” and “Refund issued.” It can still send “I can check your refund status.” The example checks the full approved amount even when the draft omits it. ClaimGuard alone cannot infer that amount.

Copy [vercel-ai-sdk.ts](examples/integrations/vercel-ai-sdk.ts) and [vercel-ai-sdk.test.mjs](examples/integrations/vercel-ai-sdk.test.mjs) side by side in a Node 24+ ESM project. The 11 tests use synthetic tool results and need no SDK installation, API key or model call.

```sh
npm install --save-exact --ignore-scripts @veillelabs/claimguard@0.4.0
node --test vercel-ai-sdk.test.mjs
```

For a real reply, pass all [`generateText` steps](https://ai-sdk.dev/docs/reference/ai-sdk-core/generate-text) so a receipt from an earlier step is available. Read the approved operation from your server. Keep its ID stable across retries and change it for each new refund.

```ts
import { guardVercelSupportReply } from "./vercel-ai-sdk.ts";

const approved = { id: "A-17", ageDays: 2, operationId: "refund-2", approvedAmountCents: 4200 };
const check = guardVercelSupportReply(result.text, result.steps, approved);
const reply = check.blocked ? check.fallbackText : check.text;
```

This example handles one USD refund through a local `issue_refund` tool. Map its final output from the refund service to this application-specific shape. Never copy the requested amount or IDs from model arguments into a receipt.

```json
{
  "ok": true,
  "receipt": { "status": "succeeded", "orderId": "A-17", "operationId": "refund-2", "amountCents": 4200 }
}
```

A successful request without a matching receipt is insufficient. If you support partial refunds, multiple currencies or other actions, adapt the checks and add tests for those cases before use.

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

For CI runs with a known evaluation set, `npx --yes @veillelabs/claimguard@0.4.0 --expect-count 250 replies.jsonl` checks for missing or extra transcripts. Blank lines do not count. A mismatch exits 2 with only the counts on stderr and no partial report. Use a separate manifest to check transcript identities.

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
