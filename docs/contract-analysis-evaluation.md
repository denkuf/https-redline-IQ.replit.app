# Contract analysis evaluation

Run the deterministic offline evaluation with:

```sh
npx tsx --test server/contract-analysis-evaluation.test.ts
```

It sends four short, fictional lease, employment, professional-services, and
software-subscription samples through the production `analyzeContract` path.
An in-process OpenAI-compatible stub supplies controlled responses; no external
provider is contacted. The checks cover required result shape, completion,
contract-type labels, exact source-clause replacement, rejection of an invalid
citation, and explicit failures for empty, malformed, truncated, and unavailable
provider responses.

This is a regression test of response handling and source grounding, not a
measurement of model performance. The scripted responses are not independent
model judgments; passing does not establish that a model finds every issue,
interprets clauses correctly, or gives legally accurate advice. Four fictional
samples cannot represent the range of contract language or real-world use. No
live-provider evaluation or real contract data was used.
