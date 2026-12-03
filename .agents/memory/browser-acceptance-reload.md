---
name: Browser acceptance reload timing
description: Avoid stale-page races in the Chromium DevTools acceptance harness.
---

`Page.reload` can resolve before Chromium has navigated away from the current document. A condition that was already true on the old page may pass immediately, and the next evaluation can run during navigation.

**Why:** Quick Scan history tests intermittently clicked stale results or controls after reload, making otherwise-correct browser coverage fail nondeterministically.

**How to apply:** After a DevTools reload, wait for a page state that proves the old local UI state is gone (such as the result panel being absent) before waiting for newly loaded history and interacting with it.

## Visible interaction evidence

DOM-triggered clicks alone do not prove that a person can reach a control. Dismiss first-run overlays and select controls that are visible at the current viewport before checking pointer interactions.

**Why:** The contract-review acceptance pass initially exercised controls behind the onboarding tutorial; state assertions passed without proving the visible mobile retry button was usable.

**How to apply:** Check the target's visible bounds and hit target, then use browser pointer input for the critical action. Treat direct DOM calls as handler checks, not proof of usability.

Let scroll-driven layout changes settle before measuring pointer coordinates. Do not call `scrollIntoView` again after taking the measurement.

**Why:** Sticky review banners and newly revealed controls can move a neighboring button under stale coordinates, producing a real click on the wrong action.

**How to apply:** Wait briefly after scrolling, re-check the hit target at its final coordinates, and use touch input for emulated phone viewports.

## Repeated browser downloads

Use separate download directories for scenarios that download the same filename.

**Why:** Chromium's automated download allowance can overwrite the first file instead of saving a second numbered file, so counting files can falsely report a missing download.

**How to apply:** Validate each scenario's completed file and contents in its own directory rather than expecting duplicate filenames to be retained together.
