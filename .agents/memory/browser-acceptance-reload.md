---
name: Browser acceptance reload timing
description: Avoid stale-page races in the Chromium DevTools acceptance harness.
---

`Page.reload` can resolve before Chromium has navigated away from the current document. A condition that was already true on the old page may pass immediately, and the next evaluation can run during navigation.

**Why:** Quick Scan history tests intermittently clicked stale results or controls after reload, making otherwise-correct browser coverage fail nondeterministically.

**How to apply:** After a DevTools reload, wait for a page state that proves the old local UI state is gone (such as the result panel being absent) before waiting for newly loaded history and interacting with it.
