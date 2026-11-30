---
name: Interactive AI assessments
description: Provider behavior behind empty results, latency, and source-grounding decisions.
---

Interactive assessments must fail explicitly when the provider returns empty, truncated, malformed, or ungrounded output. A successful HTTP request is not a completed assessment.

**Why:** Live checks showed that small GPT-5 completion budgets could be exhausted before visible output, while accepting empty JSON caused reassuring but unusable saved reports. Larger-model contract requests also timed out even when simpler tools worked. Mocked completions did not expose either behavior.

**How to apply:** Keep interactive model selection latency-conscious and completion budgets large enough to include reasoning. Validate changes with bounded real-provider checks using fictional input, alongside deterministic failure tests. Do not restore an apparently higher-capability model without checking its full contract response time.

Source quotation selection uses an index of original text segments rather than trusting model-reproduced quotations.

**Why:** Shape-valid live responses still failed source matching because model-written quotations were not reliable verbatim evidence. Returning an assessment anyway would invalidate the source-to-findings-to-export relationship.

**How to apply:** Preserve the exact saved source when resolving citations, and retain explicit incomplete states when a usable assessment cannot be established. A matching quotation establishes provenance, not a guarantee that the legal interpretation is correct.

Keep user-supplied context separate from source evidence, and reject placeholder findings without rejecting ordinary descriptions of missing protections.

**Why:** A live photo-upload check exposed context markers being selected as evidence. A later comparison also showed that phrases such as "not specified" can appear inside useful risk explanations; blanket substring rejection discards legitimate findings.

**How to apply:** Build citations only from the document text. Treat a bare placeholder as incomplete, but do not classify an otherwise substantive explanation as a placeholder merely because it discusses an unspecified term.
