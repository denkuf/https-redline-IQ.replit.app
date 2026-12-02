import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { MAX_UPLOAD_FILE_SIZE_LABEL, MAX_UPLOAD_TOTAL_SIZE_LABEL } from "../shared/uploadLimits";
import { PILOT_ACCESS_STATEMENT } from "../shared/pilotTerms";

const approvedStatement = "The RedlineIQ pilot is free. No account-level usage quotas have been set.";
const pages = [
  { name: "landing page", path: "client/src/pages/Landing.tsx", marker: "Free pilot access" },
  { name: "Settings page", path: "client/src/pages/Settings.tsx", marker: 'data-testid="card-pilot-access"' },
  { name: "Login page", path: "client/src/pages/Login.tsx", marker: 'data-testid="link-register"' },
  { name: "Register page", path: "client/src/pages/Register.tsx", marker: "Create your account" },
].map((page) => ({
  ...page,
  source: readFileSync(resolve(process.cwd(), page.path), "utf8"),
}));

const unapprovedClaimPatterns = [
  {
    name: "specific price",
    pattern: /[$€£]\s*\d[\d,]*(?:\.\d{1,2})?|\b\d+(?:\.\d{1,2})?\s*(?:USD|EUR|GBP|dollars?|euros?|pounds)\b/i,
  },
  {
    name: "free, paid, or premium tier",
    pattern: /\b(?:free|basic|starter|paid|premium|pro|enterprise)\s+(?:plans?|tiers?|subscriptions?)\b|\bupgrade to (?:pro|premium|enterprise)\b/i,
  },
  {
    name: "usage limit or quota",
    pattern: /\b(?:unlimited|no (?:(?:account|pilot)-level )?(?:usage )?limits?|no (?:(?:account|pilot)-level )?(?:usage )?quotas?)\b|\b(?:usage|scan|contract|assessment|upload)\s+limits?\b|\b(?:up to|limited to)\s+\d+\b|\b(?:quota|limit)\s*(?:of|:)\s*\d+\b|\b(?:includes?|allows?)\s+\d+\s+(?:contracts?|scans?|assessments?|analyses|uploads?)\b|\b\d+\s+(?:contracts?|scans?|assessments?|analyses|uploads?)\s+(?:per|each|every)\s+(?:day|week|month|year)\b|\b\d+\s+(?:contracts?|scans?|assessments?|analyses|uploads?)\s+included\b|\b(?:daily|weekly|monthly|annual)\s+(?:quota|cap|limit)\b/i,
  },
];

test("the shared pilot statement retains the approved terms", () => {
  assert.equal(PILOT_ACCESS_STATEMENT, approvedStatement);
});

test("landing, Settings, Login, and Register render the shared pilot statement", () => {
  for (const page of pages) {
    assert.ok(page.source.includes(page.marker), `${page.name} must identify the pilot-access copy`);
    assert.match(page.source, /import\s*\{\s*PILOT_ACCESS_STATEMENT\s*\}\s*from\s*["']@shared\/pilotTerms["']/,
      `${page.name} must import the shared statement`);
    assert.match(page.source, />\s*\{\s*PILOT_ACCESS_STATEMENT\s*\}\s*</,
      `${page.name} must render the shared statement`);
    assert.ok(!page.source.includes(approvedStatement), `${page.name} must not duplicate the statement`);
  }
});

test("landing, Settings, Login, and Register contain no unapproved price, tier, or quota claims", () => {
  for (const page of pages) {
    for (const claim of unapprovedClaimPatterns) {
      const sourceWithoutApprovedStatement = page.source.replaceAll(approvedStatement, "");
      assert.doesNotMatch(sourceWithoutApprovedStatement, claim.pattern, `${page.name} contains an unapproved ${claim.name} claim`);
    }
  }
});

test("every file upload flow shows the approved per-file size limit", () => {
  const uploadFlows = [
    "client/src/components/FileUpload.tsx",
    "client/src/pages/QuickScan.tsx",
    "client/src/pages/ContractAnalysis.tsx",
    "client/src/pages/ContractCompare.tsx",
    "client/src/pages/Emergency.tsx",
    "client/src/pages/NegotiationCoach.tsx",
  ];

  const guidanceComponent = readFileSync(resolve(process.cwd(), "client/src/components/UploadSizeHint.tsx"), "utf8");
  assert.ok(guidanceComponent.includes("Maximum file size: {MAX_UPLOAD_FILE_SIZE_LABEL} per file"));
  assert.ok(guidanceComponent.includes("{MAX_UPLOAD_TOTAL_SIZE_LABEL} combined per upload"));
  assert.ok(guidanceComponent.includes("not an account usage quota"));
  assert.equal(MAX_UPLOAD_FILE_SIZE_LABEL, "20 MB");
  assert.equal(MAX_UPLOAD_TOTAL_SIZE_LABEL, "50 MB");

  for (const path of uploadFlows) {
    const source = readFileSync(resolve(process.cwd(), path), "utf8");
    assert.match(source, /<UploadSizeHint\s*\/>/, `${path} must show upload size guidance`);
  }
});

test("the copy guard detects representative unapproved claims", () => {
  const examples = [
    "$19 per month",
    "Premium plan",
    "10 scans per month",
    "Unlimited usage",
    "No usage limits",
    "Quota: 100 contracts",
    "Free tier includes 5 analyses",
  ];

  for (const example of examples) {
    assert.ok(
      unapprovedClaimPatterns.some(({ pattern }) => pattern.test(example)),
      `The guard should detect: ${example}`,
    );
  }
});
