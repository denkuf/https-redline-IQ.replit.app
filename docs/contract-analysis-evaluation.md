# Contract analysis evaluation

Run the deterministic offline evaluation with:

```sh
npx tsx --test server/contract-analysis-evaluation.test.ts
```

It sends four short, fictional lease, employment, professional-services, and
software-subscription samples through the production `analyzeContract` path,
plus a fictional 52,000-character services agreement through chunked analysis.
An in-process OpenAI-compatible stub supplies controlled responses; no external
provider is contacted. The checks cover required result shape, completion,
contract-type labels, exact source-clause replacement, exact quote occurrence in
the complete long source (including clauses near a chunk boundary), rejection
of an invalid citation, and explicit failures for empty, malformed, truncated,
unavailable, and incomplete chunk responses.

This is a regression test of response handling and source grounding, not a
measurement of model performance. The scripted responses are not independent
model judgments; passing does not establish that a model finds every issue,
interprets clauses correctly, or gives legally accurate advice. These fictional
samples cannot represent the range of contract language or real-world use. No
live-provider evaluation or real contract data was used. The long fixture is
synthetic and bounded; it exercises response handling and chunk boundaries, not
model quality or legal accuracy.
## Optional live-provider evaluation

The live evaluation uses the same four fictional samples and the production
`analyzeContract` path. It makes no provider calls unless the explicit opt-in
variable is set to `1`:

```sh
npm run eval:contract-analysis:live
LIVE_CONTRACT_ANALYSIS_EVAL=1 npm run eval:contract-analysis:live
```

The first command prints a skip message and makes zero provider calls. The
opted-in command sends exactly four sequential requests, one per fictional
sample, with no automatic retries. It prints the exact attempted sample count,
assessment completion, per-flag source grounding, expected-clause matches,
failures, and limitations as JSON. A nonzero exit code indicates an incomplete
assessment, an ungrounded flag, or a missed expected clause. Provider credentials
must already be configured through the workspace's AI integration.

This is a small diagnostic sample, not a legal accuracy test. A source-grounded
quote establishes lexical provenance only; it does not prove the cited sentence
supports the finding, or that the interpretation is correct, complete, or
suitable for real contracts. In particular, absence-related findings may still
be attached to unrelated source sentences. Do not use real user documents for
this evaluation.
