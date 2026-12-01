---
name: Redline review identity
description: Why saved review decisions must be bound to the edit snapshot the user actually saw.
---

Treat edits and their review version as one snapshot. Never attach the newest server version to older edits held in a contract cache.

**Why:** Regeneration reuses numeric edit IDs. A stale viewer can otherwise accept an old edit while writing a decision onto a different new edit, even if the save endpoint checks the supplied version.

**How to apply:** Carry the original review version alongside displayed edits and reject mismatched status loads as well as mismatched saves. Keep download-selection persistence separate from Accept/Reject decisions.
