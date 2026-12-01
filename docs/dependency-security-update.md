# Dependency security update

The dependency audit reported **zero vulnerabilities** after remediation of the
18 reported findings.

| Package | Previous version | Resolved version |
| --- | --- | --- |
| cross-spawn | 7.0.6 | 7.1.2 |
| zod | 3.25.76 | 4.6.7 |
| nodemailer | 9.1.1 | 10.6.2 |
| glob | 13.0.6 | 14.0.7 |
| minimatch | 10.2.6 | 11.0.10 |
| postcss-selector-parser | 6.0.10 | 6.1.6 |

Zod's companion packages (`drizzle-zod`, `@hookform/resolvers`, and
`zod-validation-error`) were upgraded for Zod 4 compatibility. Clarifying-answer
records now use Zod 4's explicit key/value schema signature.

Capacitor CLI stays on its Node 20-compatible major release, updated to 7.6.11.
Refreshing its transitive dependencies brought in patched cross-spawn and
rimraf/glob/minimatch releases without forcing incompatible major overrides.
The latest Tailwind typography plugin still pins the affected selector parser,
so a scoped override selects the patched compatible 6.x release.

A fresh-cache install also exposed a package firewall block for Vite 7.3.7;
Vite was upgraded to the compatible 7.3.8 patch. Lockfile tarball URLs use the
public npm registry, with integrity hashes preserved.

## Verification

- Fresh-cache `npm ci --no-audit`: passed through the package firewall.
- Dependency audit: zero findings at all severities.
- `npm run build`: passed.
- `npx cap --help`: passed.
- `npm run test:dependency-compatibility`: covered by the test run below; all five
  new tests passed, including database schema generation, form validation,
  bounded oversized-array errors, email composition, and recipient parsing.
- `npx tsx --test --test-concurrency=1 script/dependency-compatibility.test.ts script/upload-size-validation.test.ts server/*.test.ts`:
  all 63 tests passed.
- Full run including `script/pilot-terms.test.ts`: 66 passed, one existing failure.
  The unchanged upload-guidance assertion expects a period after “per file”,
  while the unchanged component includes the combined upload limit there.
- `npm run check`: same existing errors as before the dependency update; no new
  diagnostics.
- Built production server: root HTML and its JavaScript asset returned 200;
  protected contract API returned 401 without a session.
- Development workflow restarted successfully; public onboarding page rendered.
  Signed-in UI was not visually verified.

No production deployment was performed.
