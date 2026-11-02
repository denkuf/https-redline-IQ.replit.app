---
name: Portable npm lockfiles
description: Keep dependency updates installable by external release runners.
---

After npm dependency updates, ensure lockfile tarball URLs remain publicly reachable without changing integrity hashes or bypassing package security checks.

**Why:** Dependency auto-fixes in this environment can introduce internal Replit registry URLs that are inaccessible to GitHub-hosted Android release runners.

**How to apply:** Check resolved URL hosts after updating dependencies. Normalize internal tarball URLs to their public npm equivalents, then verify a clean `npm ci` with an empty cache. Local cached installs alone do not prove CI portability.
