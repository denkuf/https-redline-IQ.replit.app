/**
 * Opt-in, non-destructive browser acceptance checks.
 * Creates an isolated fictional account and removes its records in finally.
 * Run: ACCEPTANCE_ORIGIN=https://<development-host> npx tsx script/acceptance-browser.ts
 * Focused checks: ACCEPTANCE_SCOPE=redline-recovery, clarification-recovery, filtered-scans, risk-filters, history-badges, onboarding-dismissal, settings-cooldown, smtp-provider-help, smtp-credential-removal, closed-exit-window, recurring-completion, private-scan-note, quick-scan-history-export, quick-scan-recovery, quick-scan-reliability, or interactive-guidance.
 * Uses installed Chromium's DevTools protocol; no auth bypass or live AI calls.
 */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import bcrypt from "bcryptjs";
import JSZip from "jszip";
import { eq, sql } from "drizzle-orm";
import { db } from "../server/db";
import { users, sessions, type Contract } from "../shared/schema";
import { storage } from "../server/storage";
import { advanceRecurringDate } from "../shared/recurringDates";

const origin = process.env.ACCEPTANCE_ORIGIN;
assert.ok(origin && /^https:\/\/[^/]+\.replit\.dev$/.test(origin), "Supply the development preview origin, without a trailing slash.");
const output = "generated-artifacts/acceptance";
const redlineOnly = process.env.ACCEPTANCE_SCOPE === "redline-recovery";
const clarificationOnly = process.env.ACCEPTANCE_SCOPE === "clarification-recovery";
const filteredScansOnly = process.env.ACCEPTANCE_SCOPE === "filtered-scans";
const riskFiltersOnly = process.env.ACCEPTANCE_SCOPE === "risk-filters";
const historyBadgesOnly = process.env.ACCEPTANCE_SCOPE === "history-badges";
const onboardingOnly = process.env.ACCEPTANCE_SCOPE === "onboarding-dismissal";
const contractNamesOnly = process.env.ACCEPTANCE_SCOPE === "contract-names";
const settingsCooldownOnly = process.env.ACCEPTANCE_SCOPE === "settings-cooldown";
const smtpGuideOnly = process.env.ACCEPTANCE_SCOPE === "smtp-provider-help";
const smtpCredentialRemovalOnly = process.env.ACCEPTANCE_SCOPE === "smtp-credential-removal";
const closedExitWindowOnly = process.env.ACCEPTANCE_SCOPE === "closed-exit-window";
const recurringCompletionOnly = process.env.ACCEPTANCE_SCOPE === "recurring-completion";
const privateScanNoteOnly = process.env.ACCEPTANCE_SCOPE === "private-scan-note";
const quickScanHistoryExportOnly = process.env.ACCEPTANCE_SCOPE === "quick-scan-history-export";
const quickScanRecoveryOnly = process.env.ACCEPTANCE_SCOPE === "quick-scan-recovery";
const quickScanReliabilityOnly = process.env.ACCEPTANCE_SCOPE === "quick-scan-reliability";
const interactiveGuidanceOnly = process.env.ACCEPTANCE_SCOPE === "interactive-guidance";
const acceptanceMobile = interactiveGuidanceOnly && process.env.ACCEPTANCE_VIEWPORT === "mobile";
const resultPath = `${output}/${redlineOnly ? "redline-recovery" : clarificationOnly ? "clarification-recovery" : filteredScansOnly ? "filtered-scans" : riskFiltersOnly ? "risk-filters" : historyBadgesOnly ? "history-badges" : onboardingOnly ? "onboarding-dismissal" : contractNamesOnly ? "contract-names" : settingsCooldownOnly ? "settings-cooldown" : smtpGuideOnly ? "smtp-provider-help" : smtpCredentialRemovalOnly ? "smtp-credential-removal" : closedExitWindowOnly ? "closed-exit-window" : recurringCompletionOnly ? "recurring-completion" : privateScanNoteOnly ? "private-scan-note" : quickScanHistoryExportOnly ? "quick-scan-history-export" : quickScanRecoveryOnly ? "quick-scan-recovery" : quickScanReliabilityOnly ? "quick-scan-reliability" : interactiveGuidanceOnly ? `interactive-guidance-${acceptanceMobile ? "mobile" : "desktop"}` : "browser"}-results.json`;
const id = `browser-acceptance-${randomUUID()}`;
const email = `${id}@example.invalid`;
const password = `Fictional-${randomUUID()}!`;
const source = "Vendor may increase prices without limit. Customer must give 90 days notice to cancel.";
const riskFilterSource = `${source} Vendor returns all customer data within 30 days.`;
const quickScanSource = "Fictional notice: The subscription renews on June 30 unless cancelled.";
const closedExitWindowTitle = "Fictional Renewal Plan";
const closedExitWindowDate = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
const recurringCompletionInitialDue = new Date();
recurringCompletionInitialDue.setUTCDate(1);
recurringCompletionInitialDue.setUTCHours(12, 0, 0, 0);
const recurringCompletionInitialWindowEnd = new Date(recurringCompletionInitialDue);
recurringCompletionInitialWindowEnd.setUTCDate(recurringCompletionInitialWindowEnd.getUTCDate() - 10);
const recurringCompletionInitialWindowStart = new Date(recurringCompletionInitialWindowEnd);
recurringCompletionInitialWindowStart.setUTCDate(recurringCompletionInitialWindowStart.getUTCDate() - 5);
const quickScanAnalysis = {
  whatItIs: "A fictional subscription renewal notice.",
  whyItMatters: "The subscription may renew unless you cancel before the stated date.",
  whatToDoNext: "Check the cancellation deadline and save proof if you cancel.",
  deadline: "June 30",
  consequenceOfIgnoring: "The subscription may renew for another term.",
  whatsTheCatch: "The notice does not say how to confirm cancellation.",
  riskLevel: "caution",
  flags: [{ issue: "Renewal deadline", explanation: "Cancellation must happen before renewal.", severity: "Medium" }],
  summary: "A fictional subscription renewal notice with a June 30 deadline.",
};
const analysis = {
  summary: { whatItIs: "A fictional recurring services contract", partiesInvolved: ["Vendor", "Customer"], userObligations: ["Give 90 days notice"], otherPartyObligations: ["Provide the service"] },
  keyTerms: [{ category: "Cancellation", value: "90 days notice" }],
  riskFlags: [{ title: "Unrestricted price increases", severity: "High", explanation: "The vendor can raise prices without a contractual cap.", clauseQuote: "Vendor may increase prices without limit.", clauseReference: "Pricing", confidence: 0.95 }],
  verdict: { riskScore: 85, verdict: "Do Not Sign", topRisks: [], negotiationPriorities: [], reasoning: "Uncapped price increases and extended notice restrict customer choices." },
  redlines: [
    { id: 1, originalText: "Vendor may increase prices without limit.", replacementText: "Annual increases shall not exceed three percent.", reason: "Limits unexpected costs.", start: 0, end: "Vendor may increase prices without limit.".length },
    { id: 2, originalText: "Customer must give 90 days notice to cancel.", replacementText: "Customer may cancel with 30 days notice.", reason: "Reduces the cancellation notice period.", start: source.indexOf("Customer"), end: source.length },
  ],
};
let browser: ChildProcess | undefined;
let socket: WebSocket | undefined;
let profile: string | undefined;
let sequence = 0;
const pending = new Map<number, { resolve: (value: any) => void; reject: (reason: Error) => void }>();
const browserErrors: string[] = [];
const results: string[] = [];
// UI-only fixtures exercise unavailable/template and administrator form states.
// Real authorization is verified separately by audit-api.test.ts.
let settingsRoleFixture = false;
let settingsCooldownFixtureSeconds: number | null = null;
let smtpCredentialRemovalFixture = false;
let smtpCredentialsRemovedFixture = false;
let submittedContractName: string | undefined;
let createdContractForNaming: Contract | undefined;
let smtpCredentialRemovalRequests = 0;
let closedExitWindowFixture = false;
let recurringCompletionFixture = false;
let recurringCompletionRecord: any = null;
let recurringCompletionRequests = 0;
let privateScanNoteFixture = false;
let privateScanNoteRecord: any = null;
let privateScanNoteRequests = 0;
let quickScanHistoryExportFixture = false;
let quickScanHistoryExportRequests = 0;
let quickScanRecoveryFixture = false;
let quickScanRecoveryActive: any[] = [];
let quickScanRecoveryTrash: any[] = [];
let emptyTemplatesFixture = false;
let quickScanFixture = false;
let coachHistoryFixture = false;
let quickScanAttempt = 0;
let quickScanHistory: any[] = [];
let quickScanFileFixture: any = null;
let quickScanFileAttempt = 0;
let quickScanRequestKeys: string[] = [];
let interactiveGuidanceFixture = false;
let coachGuidanceAttempts = 0;
let emergencyGuidanceAttempts = 0;
let failNextRedlineDownload = false;
const redlineDownloadBodies: unknown[] = [];
const finalCopyDownloadBodies: unknown[] = [];
const redlineDownloadResponseCodes: number[] = [];
let generationFixture: { id: number; version: string; attempts: number } | undefined;
let clarificationFixture: {
  id: number;
  attempts: number;
  requests: Record<string, string>[];
  pendingAnalysis: any;
  completedAnalysis: any;
} | undefined;
const coachSavedDraft = {
  id: 98002,
  userId: "fictional-test-user",
  contractId: null,
  counterpartyMessage: "Fictional counterparty rejected the proposed price cap.",
  aiStrategy: "Ask for the specific reason and suggest a measurable annual limit.",
  draftReplies: [
    { tone: "Firm", message: "Please identify the basis for refusing a reasonable annual cap." },
    { tone: "Friendly", message: "Could we agree on a predictable annual increase instead?" },
    { tone: "Professional", message: "Please provide a revised clause with a defined annual limit." },
  ],
  selectedReply: null,
  createdAt: "2026-11-30T12:00:00.000Z",
};
let interactiveCoachDraft: typeof coachSavedDraft = { ...coachSavedDraft };
const coachGuidanceResult = {
  strategy: "Ask for the reason behind the refusal and request a specific, measurable alternative.",
  replies: [
    { tone: "Firm", message: "Please identify the basis for rejecting a clear annual price limit." },
    { tone: "Friendly", message: "Could we agree on a predictable annual increase instead?" },
    { tone: "Professional", message: "Please send a revised clause with a defined annual cap." },
  ],
};
const emergencyGuidanceResult = {
  relevantContracts: [],
  relevantClauses: [],
  immediateSteps: [
    "Save the messages and the signed repair agreement.",
    "Ask the contractor for a written completion date and next steps.",
  ],
  lawyerSummary: "A fictional contractor has not completed an agreed repair. The user has been advised to preserve records and request a written plan.",
};
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function command(method: string, params: object = {}): Promise<any> {
  const commandId = ++sequence;
  return new Promise((resolve, reject) => {
    pending.set(commandId, { resolve, reject });
    socket!.send(JSON.stringify({ id: commandId, method, params }));
  });
}
async function evaluate(expression: string) {
  const result = await command("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result.value;
}
async function waitFor(expression: string, label: string, timeout = 20000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try { if (await evaluate(expression)) return; } catch {}
    await delay(200);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function restartBrowserWithSameProfile() {
  assert.ok(profile, "The browser profile must be available to test saved onboarding state.");
  assert.equal(pending.size, 0, "All browser commands must finish before restarting Chromium.");
  socket?.close();
  socket = undefined;

  const previousBrowser = browser;
  if (previousBrowser && previousBrowser.exitCode === null) {
    await new Promise<void>(resolve => {
      const timeout = setTimeout(() => previousBrowser.kill("SIGKILL"), 5000);
      previousBrowser.once("exit", () => {
        clearTimeout(timeout);
        resolve();
      });
      previousBrowser.kill("SIGTERM");
    });
  }
  await delay(300);

  browser = spawn("chromium", [
    "--headless", "--no-sandbox", "--disable-dev-shm-usage",
    "--remote-debugging-port=9327", `--user-data-dir=${profile}`, "about:blank",
  ], { stdio: "ignore" });
  let target: any;
  for (let i = 0; i < 60; i++) {
    try { target = (await (await fetch("http://127.0.0.1:9327/json")).json()).find((item: any) => item.type === "page"); } catch {}
    if (target) break;
    await delay(200);
  }
  assert.ok(target, "Restarted Chromium must expose a page using the saved profile.");
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise<void>((resolve, reject) => { socket!.once("open", resolve); socket!.once("error", reject); });
  socket.on("message", raw => {
    const message = JSON.parse(String(raw));
    if (message.id) {
      const callback = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) callback?.reject(new Error(message.error.message));
      else callback?.resolve(message.result);
    } else if (message.method === "Runtime.exceptionThrown") {
      browserErrors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    }
  });
  await command("Page.enable");
  await command("Runtime.enable");
}

async function go(path: string, text: string) {
  const previousDocument = await evaluate("performance.timeOrigin");
  await command("Page.navigate", { url: origin + path });
  await waitFor(`performance.timeOrigin !== ${JSON.stringify(previousDocument)}`, `${path}: new document`);
  await waitFor(`document.body?.innerText.toLowerCase().includes(${JSON.stringify(text.toLowerCase())})`, `${path}: ${text}`);
}
async function click(testId: string) {
  // Responsive pages may keep hidden desktop/mobile controls mounted with the same test ID.
  await waitFor(`(() => {
    const element = Array.from(document.querySelectorAll('[data-testid="${testId}"]')).find(e => e.getClientRects().length);
    if (!element || element.disabled) return false;
    element.scrollIntoView({ block: 'center', behavior: 'instant' });
    const r = element.getBoundingClientRect();
    return [0.5, 0.25, 0.75].some(position =>
      element.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height * position)));
  })()`, `reachable control: ${testId}`);
  // Scroll events can change the sticky banners and move the target after
  // scrollIntoView returns. Read coordinates only after layout has settled.
  await delay(200);
  const point = await evaluate(`(() => {
    const element = Array.from(document.querySelectorAll('[data-testid="${testId}"]')).find(e => e.getClientRects().length);
    if (!element) throw Error('Missing test control: ${testId}');
    const r = element.getBoundingClientRect();
    const x = r.x + r.width / 2;
    const y = [0.5, 0.25, 0.75].map(position => r.y + r.height * position)
      .find(candidate => element.contains(document.elementFromPoint(x, candidate)));
    if (y === undefined) throw Error('Test control is obscured: ${testId}');
    return { x, y };
  })()`);
  if (await evaluate("innerWidth < 768")) {
    await command("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ ...point, radiusX: 1, radiusY: 1, force: 1 }] });
    await command("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    return;
  }
  await command("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1 });
  await command("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 });
}
async function setVisibleTextarea(testId: string, value: string) {
  await evaluate(`(() => {
    const input = Array.from(document.querySelectorAll('[data-testid="${testId}"]'))
      .find(element => element.getClientRects().length);
    if (!input) throw Error('Missing visible textarea: ${testId}');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
}
async function setVisibleInput(testId: string, value: string) {
  await evaluate(`(() => {
    const input = Array.from(document.querySelectorAll('[data-testid="${testId}"]'))
      .find(element => element.getClientRects().length);
    if (!input) throw Error('Missing visible input: ${testId}');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
}
async function screenshot(name: string) {
  const result = await command("Page.captureScreenshot", { format: "jpeg", quality: 80 });
  await writeFile(`${output}/${name}.jpg`, Buffer.from(result.data, "base64"));
}

try {
  await mkdir(output, { recursive: true });
  await db.insert(users).values({ id, email, firstName: "Fictional", lastName: "Tester", passwordHash: await bcrypt.hash(password, 4), emailVerified: true });
  const valid = await storage.createContract({ userId: id, name: "Fictional Acceptance Agreement", extractedText: source, status: "completed", analysis: analysis as any });
  const invalid = await storage.createContract({ userId: id, name: "Fictional Incomplete Agreement", extractedText: source, status: "completed", analysis: {} as any });
  const riskFilterContract = riskFiltersOnly
    ? await storage.createContract({
      userId: id,
      name: "Fictional Risk Filter Agreement",
      extractedText: riskFilterSource,
      status: "completed",
      analysis: {
        ...analysis,
        riskFlags: [
          {
            ...analysis.riskFlags[0],
            title: "Unrestricted price increases",
            severity: "High",
            explanation: "The vendor can increase prices without a contractual cap.",
            clauseReference: "Pricing",
            clauseQuote: "Vendor may increase prices without limit.",
          },
          {
            ...analysis.riskFlags[0],
            title: "Long cancellation notice",
            severity: "Medium",
            explanation: "The customer must give 90 days notice to cancel.",
            clauseReference: "Termination",
            clauseQuote: "Customer must give 90 days notice to cancel.",
          },
          {
            ...analysis.riskFlags[0],
            title: "Data return period",
            severity: "Low",
            explanation: "The vendor must return customer data after termination.",
            clauseReference: "Data Handling",
            clauseQuote: "Vendor returns all customer data within 30 days.",
          },
        ],
      } as any,
    })
    : undefined;

  profile = await mkdtemp(join(tmpdir(), "redline-browser-"));
  browser = spawn("chromium", ["--headless", "--no-sandbox", "--disable-dev-shm-usage", "--remote-debugging-port=9327", `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });
  let target: any;
  for (let i = 0; i < 60; i++) {
    try { target = (await (await fetch("http://127.0.0.1:9327/json")).json()).find((t: any) => t.type === "page"); } catch {}
    if (target) break;
    await delay(200);
  }
  assert.ok(target, "Chromium must expose its debugging target.");
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise<void>((resolve, reject) => { socket!.once("open", resolve); socket!.once("error", reject); });
  socket.on("message", raw => {
    const message = JSON.parse(String(raw));
    if (message.id) {
      const callback = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) callback?.reject(new Error(message.error.message));
      else callback?.resolve(message.result);
    } else if (message.method === "Runtime.exceptionThrown") {
      browserErrors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    } else if (message.method === "Fetch.requestPaused") {
      const path = new URL(message.params.request.url).pathname;
      let responseCode = 200;
      let fixture: unknown;
      let rawResponseBody: string | undefined;
      let responseHeaders = [{ name: "Content-Type", value: "application/json" }];
      let updateBeforeResponse: (() => Promise<unknown>) | undefined;
      let responseDelayMs = 0;
      if (contractNamesOnly && path === "/api/contracts" && message.params.request.method === "POST") {
        const submitted = JSON.parse(message.params.request.postData || "{}");
        submittedContractName = submitted.name;
        responseCode = 201;
        updateBeforeResponse = async () => {
          createdContractForNaming = await storage.createContract({
            userId: id,
            name: submitted.name || "Contract Review",
            extractedText: submitted.text || source,
            status: "completed",
            industryMode: submitted.industryMode || "general",
            analysis: analysis as any,
          });
          fixture = createdContractForNaming;
        };
      } else if (clarificationFixture && path === `/api/contracts/${clarificationFixture.id}/answers`
        && message.params.request.method === "POST") {
        const submitted = JSON.parse(message.params.request.postData || "{}");
        clarificationFixture.requests.push(submitted.answers || {});
        clarificationFixture.attempts++;
        if (clarificationFixture.attempts === 1) {
          responseCode = 502;
          fixture = { message: "The fictional analysis service is unavailable. Your answers are saved; retry them or update them below." };
          updateBeforeResponse = () => storage.updateContract(clarificationFixture!.id, id, {
            status: "error",
            errorReason: "The fictional analysis service is unavailable. Your answers are saved; retry them or update them below.",
            analysis: {
              ...clarificationFixture!.pendingAnalysis,
              pendingClarificationAnswers: submitted.answers || {},
            } as any,
          });
        } else {
          fixture = { success: true };
          updateBeforeResponse = () => storage.updateContract(clarificationFixture!.id, id, {
            status: "completed",
            errorReason: null,
            analysis: clarificationFixture!.completedAnalysis as any,
          });
        }
      } else if (generationFixture && path === `/api/contracts/${generationFixture.id}/redlines`) {
        generationFixture.attempts++;
        if (generationFixture.attempts === 1) {
          responseCode = 502;
          fixture = {
            code: "REDLINES_INCOMPLETE",
            message: "The proposed edits were incomplete. No partial edits were saved. Please generate redlines again.",
          };
        } else {
          fixture = { redlines: analysis.redlines, version: generationFixture.version };
        }
      } else if (redlineOnly && path.endsWith("/export/redlines")) {
        redlineDownloadBodies.push(JSON.parse(message.params.request.postData || "{}"));
        if (failNextRedlineDownload) {
          failNextRedlineDownload = false;
          responseCode = 503;
          fixture = { message: "Fictional temporary download failure. Try again." };
        }
        redlineDownloadResponseCodes.push(responseCode);
      } else if (redlineOnly && path.endsWith("/export/redlines/final-copy")) {
        finalCopyDownloadBodies.push(JSON.parse(message.params.request.postData || "{}"));
      } else if (quickScanRecoveryFixture && path === "/api/quick-scans" && message.params.request.method === "GET") {
        fixture = quickScanRecoveryActive;
      } else if (quickScanRecoveryFixture && path === "/api/quick-scans/trash" && message.params.request.method === "GET") {
        fixture = quickScanRecoveryTrash;
      } else if (quickScanRecoveryFixture && path === "/api/quick-scans" && message.params.request.method === "DELETE") {
        responseCode = 204;
        fixture = null;
        updateBeforeResponse = () => {
          quickScanRecoveryTrash = [
            ...quickScanRecoveryActive.map((scan) => ({ ...scan, deletedAt: new Date().toISOString() })),
            ...quickScanRecoveryTrash,
          ];
          quickScanRecoveryActive = [];
        };
      } else if (quickScanRecoveryFixture && path === "/api/quick-scans/98010" && message.params.request.method === "DELETE") {
        responseCode = 204;
        fixture = null;
        updateBeforeResponse = () => {
          const [scan] = quickScanRecoveryActive.filter((item) => item.id === 98010);
          quickScanRecoveryActive = quickScanRecoveryActive.filter((item) => item.id !== 98010);
          if (scan) quickScanRecoveryTrash = [{ ...scan, deletedAt: new Date().toISOString() }, ...quickScanRecoveryTrash];
        };
      } else if (quickScanRecoveryFixture && /^\/api\/quick-scans\/9801[01]\/restore$/.test(path) && message.params.request.method === "POST") {
        const restoreId = Number(path.split("/")[3]);
        const restored = quickScanRecoveryTrash.find((item) => item.id === restoreId);
        if (!restored) {
          responseCode = 404;
          fixture = { message: "Scan not found in the recovery bin" };
        } else {
          fixture = { ...restored, deletedAt: null };
          updateBeforeResponse = () => {
            quickScanRecoveryTrash = quickScanRecoveryTrash.filter((item) => item.id !== restoreId);
            quickScanRecoveryActive = [fixture, ...quickScanRecoveryActive];
          };
        }
      } else if (quickScanRecoveryFixture && path === "/api/quick-scans/98010/permanent" && message.params.request.method === "DELETE") {
        responseCode = 204;
        fixture = null;
        updateBeforeResponse = () => {
          quickScanRecoveryTrash = quickScanRecoveryTrash.filter((item) => item.id !== 98010);
        };
      } else if (quickScanHistoryExportFixture && path === "/api/quick-scans" && message.params.request.method === "GET") {
        fixture = [
          {
            id: 98007, inputText: "Fictional first saved scan source.", inputType: "text",
            sourceFileName: null, analysis: quickScanAnalysis, createdAt: "2026-11-30T12:00:00.000Z",
            privateNote: "Private note fixture must not be exported.",
          },
          {
            id: 98008, inputText: "Fictional second saved scan source.", inputType: "file",
            sourceFileName: "fictional-renewal.txt", analysis: quickScanAnalysis,
            createdAt: "2026-11-29T12:00:00.000Z", privateNote: "Another private note fixture.",
          },
        ];
      } else if (quickScanHistoryExportFixture && path === "/api/quick-scans/export/txt" && message.params.request.method === "GET") {
        quickScanHistoryExportRequests++;
        responseHeaders = [
          { name: "Content-Type", value: "text/plain; charset=utf-8" },
          { name: "Content-Disposition", value: 'attachment; filename="quick-scan-history-2026-12-02.txt"' },
        ];
        rawResponseBody = [
          "QUICK SCAN HISTORY EXPORT",
          "Saved scans: 2",
          "Private notes are excluded from this export.",
          "QUICK SCAN 1 OF 2",
          "Fictional first saved scan source.",
          "QUICK SCAN 2 OF 2",
          "Fictional second saved scan source.",
          "A fictional subscription renewal notice.",
        ].join("\n");
      } else if (privateScanNoteFixture && path === "/api/quick-scans" && message.params.request.method === "GET") {
        fixture = [privateScanNoteRecord];
      } else if (privateScanNoteFixture && path === "/api/quick-scans/98006/note" && message.params.request.method === "PATCH") {
        privateScanNoteRequests++;
        const noteBody = JSON.parse(message.params.request.postData || "{}");
        if (typeof noteBody.privateNote !== "string" || noteBody.privateNote.length > 2000) {
          responseCode = 400;
          fixture = { message: "Invalid private note" };
        } else {
          const privateNote = noteBody.privateNote.trim() ? noteBody.privateNote : null;
          fixture = { id: privateScanNoteRecord.id, privateNote };
          updateBeforeResponse = () => { privateScanNoteRecord = { ...privateScanNoteRecord, privateNote }; };
        }
      } else if (quickScanFixture && path === "/api/screenshot-intelligence" && message.params.request.method === "POST") {
        const requestKey = Object.entries(message.params.request.headers || {})
          .find(([name]) => name.toLowerCase() === "idempotency-key")?.[1];
        if (requestKey) quickScanRequestKeys.push(String(requestKey));
        if (quickScanFileFixture) {
          quickScanFileAttempt++;
          if (quickScanFileAttempt === 1) {
            responseCode = 502;
            fixture = { message: "Could not extract text. The selected file is preserved; retry the scan." };
          } else {
            fixture = quickScanFileFixture;
            quickScanHistory = [
              quickScanFileFixture,
              ...quickScanHistory.filter(scan => scan.id !== quickScanFileFixture.id),
            ];
          }
        } else {
          quickScanAttempt++;
          if (quickScanAttempt === 1) {
            responseCode = 502;
            fixture = { message: "The fictional scan service is unavailable. Please retry." };
          } else {
            quickScanHistory = [{
              id: 98001,
              inputText: quickScanSource,
              inputType: "text",
              sourceFileName: null,
              analysis: quickScanAnalysis,
              createdAt: "2026-11-30T12:00:00.000Z",
            }];
            fixture = quickScanHistory[0];
          }
        }
      } else if (quickScanFixture && path === "/api/quick-scans/98001" && message.params.request.method === "DELETE") {
        responseCode = 204;
        fixture = null;
        quickScanHistory = quickScanHistory.filter(scan => scan.id !== 98001);
      } else if (quickScanFixture && path === "/api/quick-scans/98001/retry" && message.params.request.method === "POST") {
        responseCode = 404;
        fixture = { message: "Scan not found" };
      } else if (quickScanFixture && path === "/api/quick-scans/98001/export/txt" && message.params.request.method === "GET") {
        responseHeaders = [
          { name: "Content-Type", value: "text/plain; charset=utf-8" },
          { name: "Content-Disposition", value: 'attachment; filename="quick-scan-98001.txt"' },
        ];
        rawResponseBody = [
          "QUICK SCAN REPORT",
          "ORIGINAL SOURCE",
          quickScanSource,
          "ASSESSMENT",
          "Risk level: Caution",
          quickScanAnalysis.whatItIs,
          "FLAGS",
          "Renewal deadline",
        ].join("\n");
      } else if (quickScanFixture && path === "/api/quick-scans" && message.params.request.method === "GET") {
        fixture = quickScanHistory;
      } else if (interactiveGuidanceFixture && path === "/api/negotiation-coach" && message.params.request.method === "POST") {
        const submitted = JSON.parse(message.params.request.postData || "{}");
        coachGuidanceAttempts++;
        responseDelayMs = 800;
        if (coachGuidanceAttempts === 1) {
          responseCode = 502;
          fixture = { message: "The fictional AI service is temporarily unavailable. Your input is still here. Please retry." };
        } else {
          interactiveCoachDraft = {
            ...coachSavedDraft,
            counterpartyMessage: submitted.message,
            aiStrategy: coachGuidanceResult.strategy,
            draftReplies: coachGuidanceResult.replies,
          };
          fixture = {
            ...interactiveCoachDraft,
            strategy: coachGuidanceResult.strategy,
            replies: coachGuidanceResult.replies,
          };
        }
      } else if (interactiveGuidanceFixture && path === "/api/emergency" && message.params.request.method === "POST") {
        emergencyGuidanceAttempts++;
        responseDelayMs = 800;
        if (emergencyGuidanceAttempts === 1) {
          responseCode = 502;
          fixture = { message: "The fictional AI service is temporarily unavailable. Your input is still here. Please retry." };
        } else {
          fixture = emergencyGuidanceResult;
        }
      } else if ((interactiveGuidanceFixture || coachHistoryFixture) && path === "/api/negotiation-coach/sessions" && message.params.request.method === "GET") {
        fixture = [interactiveGuidanceFixture ? interactiveCoachDraft : coachSavedDraft];
      } else if (smtpCredentialRemovalFixture && path === "/api/admin/email-config/credentials" && message.params.request.method === "DELETE") {
        smtpCredentialRemovalRequests++;
        fixture = { removed: !smtpCredentialsRemovedFixture, environmentCredentialsConfigured: true };
        updateBeforeResponse = async () => { smtpCredentialsRemovedFixture = true; };
      } else if (recurringCompletionFixture && path === "/api/recurring-obligations" && message.params.request.method === "GET") {
        fixture = [recurringCompletionRecord];
      } else if (recurringCompletionFixture && path === "/api/recurring-obligations/98005/complete" && message.params.request.method === "POST") {
        recurringCompletionRequests++;
        const requestBody = JSON.parse(message.params.request.postData || "{}");
        if (requestBody.expectedDueDate !== recurringCompletionRecord.nextDueDate) {
          responseCode = 409;
          fixture = { message: "This occurrence changed. Refresh the item and try again." };
        } else {
          const nextDueDate = advanceRecurringDate(recurringCompletionRecord.nextDueDate, "monthly");
          const nextExitWindowStart = advanceRecurringDate(recurringCompletionRecord.exitWindowStart, "monthly");
          const nextExitWindowEnd = advanceRecurringDate(recurringCompletionRecord.exitWindowEnd, "monthly");
          fixture = {
            completedDueDate: recurringCompletionRecord.nextDueDate,
            obligation: {
              ...recurringCompletionRecord,
              nextDueDate: nextDueDate!.toISOString(),
              exitWindowStart: nextExitWindowStart!.toISOString(),
              exitWindowEnd: nextExitWindowEnd!.toISOString(),
            },
          };
          updateBeforeResponse = () => { recurringCompletionRecord = fixture.obligation; };
        }
      } else if (recurringCompletionFixture && path === "/api/guardian-alerts" && message.params.request.method === "GET") {
        const closed = new Date(recurringCompletionRecord.exitWindowEnd).getTime() < Date.now();
        fixture = {
          urgent: [],
          dueSoon: [],
          safe: [],
          closedExitWindows: closed ? [{
            id: recurringCompletionRecord.id,
            title: recurringCompletionRecord.title,
            provider: recurringCompletionRecord.provider,
            exitWindowEnd: recurringCompletionRecord.exitWindowEnd,
            itemType: "closed_exit_window",
            alertReason: "Cancellation window has closed",
          }] : [],
        };
      } else if (closedExitWindowFixture && path === "/api/recurring-obligations" && message.params.request.method === "GET") {
        fixture = [{
          id: 98004,
          title: closedExitWindowTitle,
          category: "subscription",
          amount: "9.99",
          frequency: "monthly",
          nextDueDate: null,
          provider: "Fictional Streaming Provider",
          autoRenew: true,
          status: "active",
        }];
      } else if (closedExitWindowFixture && path === "/api/guardian-alerts" && message.params.request.method === "GET") {
        fixture = {
          urgent: [],
          dueSoon: [],
          safe: [],
          closedExitWindows: [{
            id: 98004,
            title: closedExitWindowTitle,
            provider: "Fictional Streaming Provider",
            exitWindowEnd: closedExitWindowDate,
            itemType: "closed_exit_window",
            alertReason: "Cancellation window has closed",
          }],
        };
      } else {
        fixture = emptyTemplatesFixture && path === "/api/templates" ? []
        : settingsRoleFixture && path === "/api/account/settings" ? {
          notificationsEnabled: false, isAdmin: true, emailStatus: "not_configured",
          usage: { savedContracts: 2, completedAssessments: 1, savedScans: 0, signedContracts: 0 },
        }
        : settingsRoleFixture && path === "/api/admin/email-config" ? {
          SMTP_HOST: smtpCredentialRemovalFixture ? "smtp.removal.example.com" : "",
          SMTP_PORT: "587",
          EMAIL_FROM: smtpCredentialRemovalFixture ? "notices@example.com" : "",
          usernameConfigured: smtpCredentialRemovalFixture,
          passwordConfigured: smtpCredentialRemovalFixture,
          savedCredentialsConfigured: smtpCredentialRemovalFixture && !smtpCredentialsRemovedFixture,
          environmentCredentialsConfigured: smtpCredentialRemovalFixture,
          configured: smtpCredentialRemovalFixture || settingsCooldownFixtureSeconds !== null,
          testEmailCooldownSeconds: settingsCooldownFixtureSeconds ?? 0,
        } : undefined;
      }
      const action = (async () => {
        if (responseDelayMs > 0) await delay(responseDelayMs);
        await updateBeforeResponse?.();
        return fixture === undefined && rawResponseBody === undefined
          ? command("Fetch.continueRequest", { requestId: message.params.requestId })
          : command("Fetch.fulfillRequest", { requestId: message.params.requestId, responseCode,
            responseHeaders,
            body: Buffer.from(rawResponseBody ?? (fixture === null ? "" : JSON.stringify(fixture))).toString("base64") });
      })();
      action.catch(error => browserErrors.push(String(error)));
    }
  });
  await command("Page.enable");
  await command("Runtime.enable");
  await command("Emulation.setDeviceMetricsOverride", {
    width: acceptanceMobile ? 390 : 1280,
    height: acceptanceMobile ? 844 : 900,
    deviceScaleFactor: 1,
    mobile: acceptanceMobile,
  });
  if (!onboardingOnly) {
    await command("Page.addScriptToEvaluateOnNewDocument", {
      source: "localStorage.setItem('redlineiq_onboarded', 'true');localStorage.setItem('redlineiq_onboarding_complete', 'true')",
    });
    await go("/login", "Welcome Back");
    for (const [field, value] of [["input-email", email], ["input-password", password]]) {
      await evaluate(`document.querySelector('[data-testid="${field}"]').focus()`);
      await command("Input.insertText", { text: value });
    }
    const validity = await evaluate(`(() => {
      const form = document.querySelector('form');
      return Array.from(form.querySelectorAll('input')).map(e => ({
        type: e.type, length: e.value.length, valid: e.validity.valid, message: e.validationMessage
      }));
    })()`);
    assert.ok(validity.every((field: any) => field.valid), `Form field validity: ${JSON.stringify(validity)}`);
    await evaluate("document.querySelector('form').requestSubmit()");
    await waitFor(`!location.pathname.includes("login") && !document.body.innerText.includes("Signing in")`, "successful browser login");
    results.push("Real browser email/password sign-in");
  }

  if (onboardingOnly) {
    for (const mobile of [false, true]) {
      const label = mobile ? "mobile" : "desktop";
      await command("Emulation.setDeviceMetricsOverride", {
        width: mobile ? 390 : 1280,
        height: mobile ? 844 : 900,
        deviceScaleFactor: 1,
        mobile,
      });

      await go("/onboarding", "Contracts Are Written Against You");
      await evaluate(`localStorage.clear();localStorage.setItem('redlineiq_onboarding_complete', 'true')`);
      await go("/", "Your Digital Lawyer");
      await waitFor(`!document.querySelector('[data-testid="screen-onboarding"]')
        && localStorage.getItem('redlineiq_onboarded') === 'true'
        && localStorage.getItem('redlineiq_onboarding_complete') === 'true'`,
        `${label} legacy completion key migrates without losing tutorial dismissal`);

      await evaluate(`localStorage.removeItem('redlineiq_onboarded');localStorage.removeItem('redlineiq_onboarding_complete')`);
      await go("/", "Contracts Are Written Against You");
      await waitFor(`!!document.querySelector('[data-testid="screen-onboarding"]')`, `${label} clean first-run onboarding`);
      assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth + 2`), true);
      await click("button-skip-onboarding");
      await waitFor(`location.pathname === "/" && !document.querySelector('[data-testid="screen-onboarding"]')
        && document.body.innerText.includes("Your Digital Lawyer")
        && localStorage.getItem('redlineiq_onboarded') === 'true'`,
        `${label} Skip returns to the landing page and saves completion`);
      assert.equal(await evaluate(`localStorage.getItem('redlineiq_onboarding_complete')`), null,
        "Skipping public onboarding must not mark the separate signed-in tutorial complete.");

      await click("link-login");
      await waitFor(`location.pathname === "/login" && document.body.innerText.toLowerCase().includes("welcome back")
        && !document.querySelector('[data-testid="screen-onboarding"]')`, `${label} sign-in remains reachable`);
      await go("/", "Your Digital Lawyer");
      await click("link-get-started");
      await waitFor(`location.pathname === "/register" && document.body.innerText.includes("Create your account")
        && !document.querySelector('[data-testid="screen-onboarding"]')`, `${label} sign-up remains reachable`);
      await go("/", "Your Digital Lawyer");
      const beforeReload = await evaluate("performance.timeOrigin");
      await command("Page.reload");
      await waitFor(`performance.timeOrigin !== ${JSON.stringify(beforeReload)}
        && !document.querySelector('[data-testid="screen-onboarding"]')
        && document.body.innerText.includes("Your Digital Lawyer")`,
        `${label} skipped onboarding stays dismissed after reload`);
      results.push(`${label}: Skip, reload, and public sign-in/sign-up routes`);

      await restartBrowserWithSameProfile();
      await command("Emulation.setDeviceMetricsOverride", {
        width: mobile ? 390 : 1280,
        height: mobile ? 844 : 900,
        deviceScaleFactor: 1,
        mobile,
      });
      await go("/", "Your Digital Lawyer");
      assert.equal(await evaluate(`localStorage.getItem('redlineiq_onboarded')`), "true");
      assert.equal(await evaluate(`!!document.querySelector('[data-testid="screen-onboarding"]')`), false,
        `${label}: Skip must remain dismissed in a fresh Chromium session.`);

      await evaluate(`localStorage.removeItem('redlineiq_onboarded');localStorage.removeItem('redlineiq_onboarding_complete')`);
      await go("/onboarding", "Contracts Are Written Against You");
      await waitFor(`!!document.querySelector('[data-testid="button-onboarding-next"]')`, `${label} onboarding completion flow`);
      for (let slide = 0; slide < 3; slide++) {
        await click("button-onboarding-next");
        await delay(220);
      }
      await waitFor(`document.querySelector('[data-testid="button-onboarding-next"]')
        ?.innerText.includes("Get Started Free")`, `${label} final onboarding slide`);
      await click("button-onboarding-next");
      await waitFor(`location.pathname === "/register"
        && document.body.innerText.includes("Create your account")
        && localStorage.getItem('redlineiq_onboarded') === 'true'`,
        `${label} completion saves state and opens sign-up`);
      await go("/", "Your Digital Lawyer");
      const completedBeforeReload = await evaluate("performance.timeOrigin");
      await command("Page.reload");
      await waitFor(`performance.timeOrigin !== ${JSON.stringify(completedBeforeReload)}
        && !document.querySelector('[data-testid="screen-onboarding"]')
        && document.body.innerText.includes("Your Digital Lawyer")`,
        `${label} completed onboarding stays dismissed after reload`);

      await restartBrowserWithSameProfile();
      await command("Emulation.setDeviceMetricsOverride", {
        width: mobile ? 390 : 1280,
        height: mobile ? 844 : 900,
        deviceScaleFactor: 1,
        mobile,
      });
      await go("/", "Your Digital Lawyer");
      assert.equal(await evaluate(`localStorage.getItem('redlineiq_onboarded')`), "true");
      assert.equal(await evaluate(`!!document.querySelector('[data-testid="screen-onboarding"]')`), false,
        `${label}: Completed onboarding must remain dismissed in a fresh Chromium session.`);
      results.push(`${label}: completion persists across a fresh Chromium session`);
    }
  } else if (interactiveGuidanceOnly) {
    interactiveGuidanceFixture = true;
    coachGuidanceAttempts = 0;
    emergencyGuidanceAttempts = 0;
    interactiveCoachDraft = { ...coachSavedDraft };
    await command("Fetch.enable", { patterns: [
      { urlPattern: "*/api/negotiation-coach", requestStage: "Request" },
      { urlPattern: "*/api/negotiation-coach/sessions", requestStage: "Request" },
      { urlPattern: "*/api/emergency", requestStage: "Request" },
    ] });

    const label = acceptanceMobile ? "mobile" : "desktop";
    const coachMessage = "The fictional vendor rejected a request for a three percent annual price cap.";
    await go("/negotiation-coach", "Negotiation Coach");
    await waitFor(`!!Array.from(document.querySelectorAll('[data-testid="input-counterparty-message"]')).find(input => input.getClientRects().length)`,
      `${label} Coach input ready`);
    await evaluate(`(() => {
      const input = Array.from(document.querySelectorAll('[data-testid="input-counterparty-message"]')).find(input => input.getClientRects().length);
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(input, ${JSON.stringify(coachMessage)});
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await waitFor(`Array.from(document.querySelectorAll('[data-testid="input-counterparty-message"]'))
      .find(input => input.getClientRects().length)?.value === ${JSON.stringify(coachMessage)}
      && !Array.from(document.querySelectorAll('[data-testid="button-get-replies"]'))
        .find(button => button.getClientRects().length)?.disabled`, `${label} Coach message entered`);
    await click("button-get-replies");
    await waitFor(`Array.from(document.querySelectorAll('[data-testid="button-get-replies"]'))
      .find(button => button.getClientRects().length)?.innerText.includes("Generating Responses")
      && Array.from(document.querySelectorAll('[role="status"]')).some(status => status.innerText.includes("Processing your request"))`,
      `${label} Coach processing state`);
    assert.equal(await evaluate(`!!document.querySelector('[data-testid="negotiation-result"]')`), false,
      `${label}: pending Coach input must not appear as a completed result`);
    await waitFor(`Array.from(document.querySelectorAll('[role="alert"]')).some(alert => alert.innerText.includes("temporarily unavailable"))`,
      `${label} actionable Coach failure`);
    assert.equal(await evaluate(`Array.from(document.querySelectorAll('[data-testid="input-counterparty-message"]')).find(input => input.getClientRects().length)?.value`), coachMessage,
      `${label}: Coach must retain the message after failure`);
    assert.equal(await evaluate(`Array.from(document.querySelectorAll('[role="alert"] button')).some(button => button.innerText.includes("Retry request"))`), true);
    await evaluate(`Array.from(document.querySelectorAll('[role="alert"] button')).find(button => button.innerText.includes("Retry request"))?.click()`);
    await waitFor(`!!document.querySelector('[data-testid="negotiation-result"]')`, `${label} completed Coach result`);
    assert.equal(coachGuidanceAttempts, 2);
    assert.equal(await evaluate(`document.querySelector('[data-testid="negotiation-result"]').innerText.includes(${JSON.stringify(coachGuidanceResult.strategy)})`), true);
    for (const reply of coachGuidanceResult.replies) {
      assert.equal(await evaluate(`document.querySelector('[data-testid="reply-${reply.tone.toLowerCase()}"]')?.innerText.includes(${JSON.stringify(reply.message)})`), true,
        `${label}: Coach should render the ${reply.tone} response`);
    }
    assert.equal(await evaluate(`Array.from(document.querySelectorAll('[data-testid="input-counterparty-message"]')).find(input => input.getClientRects().length)?.value`), coachMessage,
      `${label}: successful Coach guidance keeps its source message available`);
    await waitFor(`!!document.querySelector('[data-testid="coach-session-98002"]')`, `${label} saved Coach draft`);
    await evaluate(`document.querySelector('[data-testid="button-open-coach-session-98002"]').click()`);
    await waitFor(`!!document.querySelector('[data-testid="negotiation-result"]')`, `${label} reopened Coach draft`);
    assert.equal(await evaluate(`Array.from(document.querySelectorAll('[data-testid="input-counterparty-message"]')).find(input => input.getClientRects().length)?.value`), coachMessage);
    assert.equal(await evaluate(`document.querySelector('[data-testid="negotiation-result"]').innerText.includes(${JSON.stringify(coachGuidanceResult.strategy)})`), true);
    for (const reply of coachGuidanceResult.replies) {
      assert.equal(await evaluate(`document.querySelector('[data-testid="reply-${reply.tone.toLowerCase()}"]')?.innerText.includes(${JSON.stringify(reply.message)})`), true);
    }
    if (acceptanceMobile) {
      assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth + 2`), true, "Coach must fit the mobile viewport");
    }
    await screenshot(`${label}-coach-result`);
    results.push(`${label}: Coach shows processing, retains failed input, retries, renders each reply, and reopens the same saved draft`);

    const emergencyIssue = "A fictional contractor missed the agreed repair date and has not replied.";
    await go("/emergency", "Emergency Mode");
    await waitFor(`!!Array.from(document.querySelectorAll('[data-testid="input-emergency-issue"]')).find(input => input.getClientRects().length)`,
      `${label} Emergency input ready`);
    await evaluate(`(() => {
      const input = Array.from(document.querySelectorAll('[data-testid="input-emergency-issue"]')).find(input => input.getClientRects().length);
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(input, ${JSON.stringify(emergencyIssue)});
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await waitFor(`Array.from(document.querySelectorAll('[data-testid="input-emergency-issue"]'))
      .find(input => input.getClientRects().length)?.value === ${JSON.stringify(emergencyIssue)}
      && !Array.from(document.querySelectorAll('[data-testid="button-get-help"]'))
        .find(button => button.getClientRects().length)?.disabled`, `${label} Emergency issue entered`);
    await click("button-get-help");
    await waitFor(`Array.from(document.querySelectorAll('[data-testid="button-get-help"]'))
      .find(button => button.getClientRects().length)?.innerText.includes("Analyzing")
      && Array.from(document.querySelectorAll('[role="status"]')).some(status => status.innerText.includes("Processing your request"))`,
      `${label} Emergency processing state`);
    assert.equal(await evaluate(`!!document.querySelector('[data-testid="emergency-result"]')`), false,
      `${label}: accepted Emergency input must not be presented as guidance before completion`);
    await waitFor(`Array.from(document.querySelectorAll('[role="alert"]')).some(alert => alert.innerText.includes("temporarily unavailable"))`,
      `${label} actionable Emergency failure`);
    assert.equal(await evaluate(`Array.from(document.querySelectorAll('[data-testid="input-emergency-issue"]')).find(input => input.getClientRects().length)?.value`), emergencyIssue,
      `${label}: Emergency must retain the issue after failure`);
    assert.equal(await evaluate(`Array.from(document.querySelectorAll('[role="alert"] button')).some(button => button.innerText.includes("Retry request"))`), true);
    await evaluate(`Array.from(document.querySelectorAll('[role="alert"] button')).find(button => button.innerText.includes("Retry request"))?.click()`);
    await waitFor(`!!document.querySelector('[data-testid="emergency-result"]')`, `${label} completed Emergency result`);
    assert.equal(emergencyGuidanceAttempts, 2);
    assert.equal(await evaluate(`document.querySelector('[data-testid="step-0"]').innerText.includes(${JSON.stringify(emergencyGuidanceResult.immediateSteps[0])})`), true);
    assert.equal(await evaluate(`document.querySelector('[data-testid="step-1"]').innerText.includes(${JSON.stringify(emergencyGuidanceResult.immediateSteps[1])})`), true);
    assert.equal(await evaluate(`document.querySelector('[data-testid="text-lawyer-summary"]').innerText`), emergencyGuidanceResult.lawyerSummary);
    assert.equal(await evaluate(`document.body.innerText.includes("informational only, not legal advice")`), true);
    assert.equal(await evaluate(`Array.from(document.querySelectorAll('[data-testid="input-emergency-issue"]')).find(input => input.getClientRects().length)?.value`), emergencyIssue,
      `${label}: completed Emergency guidance keeps the original issue available`);
    if (acceptanceMobile) {
      assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth + 2`), true, "Emergency must fit the mobile viewport");
    }
    await screenshot(`${label}-emergency-result`);
    results.push(`${label}: Emergency shows processing, retains failed input, retries, and displays immediate steps and the lawyer summary`);

    await command("Fetch.disable");
    interactiveGuidanceFixture = false;
  } else if (quickScanReliabilityOnly) {
    quickScanFixture = true;
    await command("Fetch.enable", { patterns: [
      { urlPattern: "*/api/screenshot-intelligence", requestStage: "Request" },
      { urlPattern: "*/api/quick-scans", requestStage: "Request" },
    ] });
    // This focused regression covers the signed-in desktop flow. Mobile input
    // emulation needs a separate harness check before it can be claimed here.
    for (const mobile of [false]) {
      quickScanAttempt = 0;
      quickScanHistory = [];
      quickScanRequestKeys = [];
      const label = mobile ? "mobile" : "desktop";
      await command("Emulation.setDeviceMetricsOverride", {
        width: mobile ? 390 : 1280, height: mobile ? 844 : 900, deviceScaleFactor: 1, mobile,
      });
      await go("/quick-scan", "Screenshot Intelligence");
      await waitFor(`document.readyState === "complete"
        && !!document.querySelector('[data-testid="input-paste-text"]')`, `${label} Quick Scan input ready`);
      await evaluate(`document.querySelector('[data-testid="input-paste-text"]').focus()`);
      await command("Input.insertText", { text: quickScanSource });
      await waitFor(`document.querySelector('[data-testid="input-paste-text"]').value === ${JSON.stringify(quickScanSource)}
        && !document.querySelector('[data-testid="button-analyze"]').disabled`, `${label} source entered`);
      await click("button-analyze");
      await waitFor(`Array.from(document.querySelectorAll('[role="alert"]')).some(e => e.innerText.includes("fictional scan service is unavailable"))`,
        `${label} retryable provider failure`);
      assert.equal(await evaluate(`document.querySelector('[data-testid="input-paste-text"]').value`), quickScanSource,
        `${label}: failed scan keeps the source text`);
      await evaluate(`Array.from(document.querySelectorAll('[role="alert"] button')).find(button => button.innerText.includes("Retry request"))?.click()`);
      await waitFor(`!!document.querySelector('[data-testid="scan-result"]')`, `${label} completed retry`);
      assert.equal(await evaluate(`document.querySelector('[data-testid="text-what-it-is"]').innerText`), quickScanAnalysis.whatItIs);
      assert.equal(await evaluate(`document.querySelector('[data-testid="input-paste-text"]').value`), "");
      assert.equal(quickScanRequestKeys.length, 2);
      assert.ok(quickScanRequestKeys[0], "Quick Scan requests must carry an idempotency key");
      assert.equal(quickScanRequestKeys[1], quickScanRequestKeys[0], "Retry must reuse the same idempotency key");
      assert.equal(quickScanHistory.length, 1, "A failed attempt followed by retry should create one saved scan");
      await command("Page.reload");
      await waitFor(`document.readyState === "complete" && !document.querySelector('[data-testid="scan-result"]')`,
        `${label} scan page reset after reload`);
      await waitFor(`!!document.querySelector('[data-testid="history-item-98001"]')`, `${label} saved scan history`);
      await click("history-item-98001");
      await waitFor(`!!document.querySelector('[data-testid="scan-result"]')`, `${label} reopened saved scan`);
      await evaluate(`document.querySelector('[data-testid="button-toggle-scan-source"]').click()`);
      await waitFor(`!!document.querySelector('[data-testid="text-scan-source"]')`, `${label} original source`);
      assert.equal(await evaluate(`document.querySelector('[data-testid="text-scan-source"]').innerText`), quickScanSource);
      await screenshot(`${label}-quick-scan-retry`);
      results.push(`${label}: Quick Scan failure preserves input, retry reuses its key, and one saved result reopens from history`);
    }
    await command("Fetch.disable");
    quickScanFixture = false;
  } else if (quickScanRecoveryOnly) {
    quickScanRecoveryFixture = true;
    await command("Fetch.enable", { patterns: [
      { urlPattern: "*/api/quick-scans", requestStage: "Request" },
      { urlPattern: "*/api/quick-scans/*", requestStage: "Request" },
      { urlPattern: "*/api/quick-scans/trash", requestStage: "Request" },
      { urlPattern: "*/api/quick-scans/*/restore", requestStage: "Request" },
      { urlPattern: "*/api/quick-scans/*/permanent", requestStage: "Request" },
    ] });
    for (const mobile of [false, true]) {
      quickScanRecoveryActive = [
        {
          id: 98010, inputText: "Fictional first scan source.", inputType: "text",
          sourceFileName: null, analysis: quickScanAnalysis, createdAt: "2026-11-30T12:00:00.000Z", privateNote: null,
        },
        {
          id: 98011, inputText: "Fictional second scan source.", inputType: "file",
          sourceFileName: "fictional-second.txt", analysis: quickScanAnalysis, createdAt: "2026-11-29T12:00:00.000Z", privateNote: null,
        },
      ];
      quickScanRecoveryTrash = [];
      const label = mobile ? "mobile" : "desktop";
      await command("Emulation.setDeviceMetricsOverride", {
        width: mobile ? 390 : 1280, height: mobile ? 844 : 900, deviceScaleFactor: 1, mobile,
      });
      await go("/quick-scan", "Screenshot Intelligence");
      await waitFor(`!!document.querySelector('[data-testid="history-item-98010"]')
        && !!document.querySelector('[data-testid="history-item-98011"]')`,
        `${label} saved scans before recovery`);
      await click("button-delete-scan-98010");
      await waitFor(`!!document.querySelector('[data-testid="button-confirm-delete-scan-98010"]')
        && document.querySelector('[role="alertdialog"]').innerText.includes("recovery bin")`,
        `${label} move-to-recovery confirmation`);
      await click("button-confirm-delete-scan-98010");
      await waitFor(`!document.querySelector('[data-testid="history-item-98010"]')
        && !!document.querySelector('[data-testid="trashed-scan-98010"]')`,
        `${label} scan appears in recovery bin`);
      await click("button-restore-scan-98010");
      await waitFor(`!!document.querySelector('[data-testid="history-item-98010"]')
        && !document.querySelector('[data-testid="recovery-bin"]')`,
        `${label} scan restored`);

      await click("button-clear-scan-history");
      await waitFor(`!!document.querySelector('[data-testid="button-confirm-clear-scan-history"]')
        && document.querySelector('[role="alertdialog"]').innerText.includes("recovery bin")`,
        `${label} clear-history recovery confirmation`);
      await click("button-confirm-clear-scan-history");
      await waitFor(`!document.querySelector('[data-testid="history-section"]')
        && !!document.querySelector('[data-testid="trashed-scan-98010"]')
        && !!document.querySelector('[data-testid="trashed-scan-98011"]')`,
        `${label} cleared scans moved to recovery bin`);
      await click("button-restore-scan-98011");
      await waitFor(`!!document.querySelector('[data-testid="history-item-98011"]')
        && !!document.querySelector('[data-testid="trashed-scan-98010"]')`,
        `${label} restores an item from clear-history`);
      await click("button-permanent-delete-scan-98010");
      await click("button-confirm-permanent-delete-scan-98010");
      await waitFor(`!document.querySelector('[data-testid="recovery-bin"]')`,
        `${label} permanently deletes only after explicit confirmation`);
      assert.deepEqual(quickScanRecoveryTrash, []);
      assert.deepEqual(quickScanRecoveryActive.map((item) => item.id), [98011]);
      await screenshot(`${label}-quick-scan-recovery`);
      results.push(`${label}: individual and bulk removals can be restored, with permanent deletion reserved for the recovery bin`);
    }
    quickScanRecoveryFixture = false;
    quickScanRecoveryActive = [];
    quickScanRecoveryTrash = [];
    await command("Fetch.disable");
  } else if (quickScanHistoryExportOnly) {
    quickScanHistoryExportFixture = true;
    await command("Fetch.enable", { patterns: [
      { urlPattern: "*/api/quick-scans", requestStage: "Request" },
      { urlPattern: "*/api/quick-scans/export/txt", requestStage: "Request" },
    ] });
    for (const mobile of [false, true]) {
      quickScanHistoryExportRequests = 0;
      const label = mobile ? "mobile" : "desktop";
      await command("Emulation.setDeviceMetricsOverride", {
        width: mobile ? 390 : 1280, height: mobile ? 844 : 900, deviceScaleFactor: 1, mobile,
      });
      await go("/quick-scan", "Screenshot Intelligence");
      await waitFor(`!!document.querySelector('[data-testid="button-export-all-scans"]')`,
        `${label} all-scans export action`);
      await evaluate(`(() => {
        const original = URL.createObjectURL.bind(URL);
        window.__quickScanHistoryExportBlob = null;
        URL.createObjectURL = (blob) => {
          window.__quickScanHistoryExportBlob = blob;
          return original(blob);
        };
      })()`);
      await click("button-export-all-scans");
      await waitFor(`!!window.__quickScanHistoryExportBlob
        && Array.from(document.querySelectorAll('[role="status"]')).some(status => status.innerText.includes("Export started"))`,
        `${label} combined Quick Scan download`);
      assert.equal(quickScanHistoryExportRequests, 1);
      const exportedText = await evaluate(`window.__quickScanHistoryExportBlob.text()`) as string;
      for (const expected of [
        "Saved scans: 2",
        "Fictional first saved scan source.",
        "Fictional second saved scan source.",
        quickScanAnalysis.whatItIs,
      ]) assert.ok(exportedText.includes(expected), `${label} export should include ${expected}`);
      assert.equal(exportedText.includes("Private note fixture must not be exported."), false);
      assert.equal(exportedText.includes("Another private note fixture."), false);
      await screenshot(`${label}-quick-scan-history-export`);
      results.push(`${label}: one text download contains every saved Quick Scan and excludes private notes`);
    }
    quickScanHistoryExportFixture = false;
    await command("Fetch.disable");
  } else if (privateScanNoteOnly) {
    privateScanNoteFixture = true;
    await command("Fetch.enable", { patterns: [
      { urlPattern: "*/api/quick-scans", requestStage: "Request" },
      { urlPattern: "*/api/quick-scans/98006/note", requestStage: "Request" },
    ] });
    const noteText = "Remember to ask about the renewal date.";
    for (const mobile of [false, true]) {
      privateScanNoteRecord = {
        id: 98006,
        inputText: quickScanSource,
        inputType: "text",
        sourceFileName: null,
        analysis: quickScanAnalysis,
        createdAt: "2026-11-30T12:00:00.000Z",
        privateNote: null,
      };
      privateScanNoteRequests = 0;
      const label = mobile ? "mobile" : "desktop";
      await command("Emulation.setDeviceMetricsOverride", {
        width: mobile ? 390 : 1280, height: mobile ? 844 : 900, deviceScaleFactor: 1, mobile,
      });
      await go("/quick-scan", "Screenshot Intelligence");
      await waitFor(`!!document.querySelector('[data-testid="history-item-98006"]')`,
        `${label} saved Quick Scan history`);
      await click("button-open-private-note-98006");
      assert.equal(await evaluate(`!!document.querySelector('[data-testid="scan-result"]')`), false,
        "Opening the note editor must not open the scan result");
      await evaluate(`document.querySelector('[data-testid="textarea-private-note-98006"]').focus()`);
      await command("Input.insertText", { text: noteText });
      assert.equal(await evaluate(`document.querySelector('[data-testid="textarea-private-note-98006"]').value`), noteText);
      await click("button-save-private-note-98006");
      await waitFor(`document.querySelector('[data-testid="button-open-private-note-98006"]').innerText.includes("Saved")
        && Array.from(document.querySelectorAll('[role="status"]')).some(status => status.innerText.includes("Private note saved"))`,
        `${label} private note saved`);
      assert.equal(privateScanNoteRequests, 1);
      await command("Page.reload");
      await waitFor(`!!document.querySelector('[data-testid="button-open-private-note-98006"]')`,
        `${label} note history reloaded`);
      await click("button-open-private-note-98006");
      assert.equal(await evaluate(`document.querySelector('[data-testid="textarea-private-note-98006"]').value`), noteText,
        "The saved private note must still be present after reloading history");
      await screenshot(`${label}-private-scan-note`);
      results.push(`${label}: a private note saves to the selected scan and remains after reopening history`);
    }
    privateScanNoteFixture = false;
    privateScanNoteRecord = null;
    await command("Fetch.disable");
  } else if (recurringCompletionOnly) {
    recurringCompletionFixture = true;
    await command("Fetch.enable", { patterns: [
      { urlPattern: "*/api/recurring-obligations", requestStage: "Request" },
      { urlPattern: "*/api/guardian-alerts", requestStage: "Request" },
      { urlPattern: "*/api/recurring-obligations/98005/complete", requestStage: "Request" },
    ] });
    for (const mobile of [false, true]) {
      recurringCompletionRecord = {
        id: 98005,
        title: "Fictional Monthly Plan",
        category: "subscription",
        amount: "12.00",
        frequency: "monthly",
        nextDueDate: recurringCompletionInitialDue.toISOString(),
        exitWindowStart: recurringCompletionInitialWindowStart.toISOString(),
        exitWindowEnd: recurringCompletionInitialWindowEnd.toISOString(),
        provider: "Fictional Provider",
        autoRenew: true,
        status: "active",
      };
      recurringCompletionRequests = 0;
      const label = mobile ? "mobile" : "desktop";
      await command("Emulation.setDeviceMetricsOverride", {
        width: mobile ? 390 : 1280, height: mobile ? 844 : 900, deviceScaleFactor: 1, mobile,
      });
      await go("/recurring-obligations", "Recurring Obligations");
      await waitFor(`!!document.querySelector('[data-testid="button-complete-obligation-98005"]')`,
        `${label} recurring occurrence action`);
      const nextDueDate = advanceRecurringDate(recurringCompletionRecord.nextDueDate, "monthly")!;
      const nextDueLabel = await evaluate(`new Intl.DateTimeFormat(undefined, {
        dateStyle: "medium", timeZone: "UTC"
      }).format(new Date(${JSON.stringify(nextDueDate.toISOString())}))`) as string;

      await click("button-complete-obligation-98005");
      await waitFor(`!!document.querySelector('[data-testid="button-confirm-complete-obligation-98005"]')`,
        `${label} completion confirmation`);
      assert.equal(await evaluate(`document.querySelector('[role="alertdialog"]').innerText
        .includes(${JSON.stringify(nextDueLabel)})
        && document.querySelector('[role="alertdialog"]').innerText.includes("does not record or make a payment")
        && document.querySelector('[role="alertdialog"]').innerText.includes("Only one occurrence advances")`), true);
      await click("button-cancel-complete-obligation-98005");
      assert.equal(recurringCompletionRequests, 0, "Canceling must not advance the saved occurrence");
      await click("button-complete-obligation-98005");
      await click("button-confirm-complete-obligation-98005");
      await waitFor(`document.querySelector('[data-testid="text-due-date-98005"]')?.innerText.trim()
        === ${JSON.stringify(nextDueLabel)}`, `${label} next recurring due date`);
      await waitFor(`!document.querySelector('[data-testid="section-closed-exit-windows"]')`,
        `${label} shifted cancellation window no longer appears closed`);
      assert.equal(recurringCompletionRequests, 1, "One confirmation must advance exactly one occurrence");
      await screenshot(`${label}-recurring-completion`);
      results.push(`${label}: completing a recurring occurrence advances its due date and saved cancellation window once`);
    }
    recurringCompletionFixture = false;
    recurringCompletionRecord = null;
    await command("Fetch.disable");
  } else if (closedExitWindowOnly) {
    closedExitWindowFixture = true;
    await command("Fetch.enable", { patterns: [
      { urlPattern: "*/api/recurring-obligations", requestStage: "Request" },
      { urlPattern: "*/api/guardian-alerts", requestStage: "Request" },
    ] });
    for (const mobile of [false, true]) {
      const label = mobile ? "mobile" : "desktop";
      await command("Emulation.setDeviceMetricsOverride", {
        width: mobile ? 390 : 1280, height: mobile ? 844 : 900, deviceScaleFactor: 1, mobile,
      });
      await go("/recurring-obligations", "Recurring Obligations");
      await waitFor(`Array.from(document.querySelectorAll('[data-testid="section-closed-exit-windows"]'))
        .some(section => section.getClientRects().length)`, `${label} closed cancellation-window warning`);
      assert.equal(await evaluate(`document.body.innerText.includes(${JSON.stringify(closedExitWindowTitle)})
        && document.body.innerText.includes("Check your agreement or contact the provider about your options")
        && document.body.innerText.includes("Window closed")`), true);
      assert.equal(await evaluate(`!!document.querySelector('[data-testid="section-guardian-alerts"]')`), false,
        "Closed windows should not be presented as upcoming alerts");
      await evaluate(`Array.from(document.querySelectorAll('[data-testid="section-closed-exit-windows"]'))
        .find(section => section.getClientRects().length)?.scrollIntoView({ block: "center" })`);
      await screenshot(`${label}-closed-exit-window`);
      results.push(`${label}: closed cancellation windows are clearly warned about separately from upcoming alerts`);
    }
    closedExitWindowFixture = false;
    await command("Fetch.disable");
  } else if (smtpCredentialRemovalOnly) {
    settingsRoleFixture = true;
    smtpCredentialRemovalFixture = true;
    smtpCredentialsRemovedFixture = false;
    smtpCredentialRemovalRequests = 0;
    await command("Fetch.enable", { patterns: [
      { urlPattern: "*/api/account/settings", requestStage: "Request" },
      { urlPattern: "*/api/admin/email-config", requestStage: "Request" },
      { urlPattern: "*/api/admin/email-config/credentials", requestStage: "Request" },
    ] });
    for (const mobile of [false, true]) {
      const label = mobile ? "mobile" : "desktop";
      smtpCredentialsRemovedFixture = false;
      smtpCredentialRemovalRequests = 0;
      await command("Emulation.setDeviceMetricsOverride", {
        width: mobile ? 390 : 1280, height: mobile ? 844 : 900, deviceScaleFactor: 1, mobile,
      });
      await go("/settings", "Email Configuration");
      await waitFor(`Array.from(document.querySelectorAll('[data-testid="button-remove-smtp-credentials"]'))
        .some(button => button.getClientRects().length && !button.disabled)`,
        `${label} saved SMTP credentials control`);

      await click("button-remove-smtp-credentials");
      await waitFor(`document.body.innerText.includes("This removes only the saved SMTP username and password")
        && document.body.innerText.includes("Environment credentials remain active")`,
        `${label} removal consequences`);
      await screenshot(`${label}-smtp-credentials-confirmation`);
      await click("button-cancel-remove-smtp-credentials");
      assert.equal(smtpCredentialRemovalRequests, 0, `${label} cancel must not remove credentials`);
      assert.equal(await evaluate(`Array.from(document.querySelectorAll('[data-testid="saved-smtp-credential-controls"]'))
        .some(section => section.getClientRects().length)`), true);

      await click("button-remove-smtp-credentials");
      await click("button-confirm-remove-smtp-credentials");
      await waitFor(`!Array.from(document.querySelectorAll('[data-testid="saved-smtp-credential-controls"]'))
        .some(section => section.getClientRects().length)
        && document.body.innerText.includes("Environment-provided SMTP credentials are active")`,
        `${label} saved credentials removed with environment fallback retained`);
      assert.equal(smtpCredentialRemovalRequests, 1);
      const visibleInput = (testId: string) => `Array.from(document.querySelectorAll('[data-testid="${testId}"]'))
        .find(input => input.getClientRects().length)`;
      assert.deepEqual(await evaluate(`({
        host: ${visibleInput("input-smtp-host")}?.value,
        port: ${visibleInput("input-smtp-port")}?.value,
        sender: ${visibleInput("input-email-from")}?.value,
        username: ${visibleInput("input-smtp-user")}?.value,
        password: ${visibleInput("input-smtp-pass")}?.value,
      })`), {
        host: "smtp.removal.example.com", port: "587", sender: "notices@example.com", username: "", password: "",
      });
      results.push(`${label}: credential removal requires confirmation and preserves delivery settings and environment fallback`);
    }
    settingsRoleFixture = false;
    smtpCredentialRemovalFixture = false;
    await command("Fetch.disable");
  } else if (smtpGuideOnly) {
    settingsRoleFixture = true;
    await command("Fetch.enable", { patterns: [
      { urlPattern: "*/api/account/settings", requestStage: "Request" },
      { urlPattern: "*/api/admin/email-config", requestStage: "Request" },
    ] });
    for (const mobile of [false, true]) {
      const label = mobile ? "mobile" : "desktop";
      await command("Emulation.setDeviceMetricsOverride", {
        width: mobile ? 390 : 1280, height: mobile ? 844 : 900, deviceScaleFactor: 1, mobile,
      });
      await go("/settings", "Email Configuration");
      await waitFor(`!!document.querySelector('[data-testid="smtp-provider-guide"]')`, `${label} SMTP provider guide`);
      await waitFor(`!document.querySelector('[data-testid="input-smtp-host"]').disabled`, `${label} saved SMTP settings loaded`);
      await click("select-smtp-provider");
      await click("option-smtp-provider-sendgrid");
      await waitFor(`document.body.innerText.includes("smtp.sendgrid.net")
        && document.body.innerText.includes("literal username apikey")`, `${label} SendGrid setup details`);
      await evaluate(`Array.from(document.querySelectorAll('[data-testid="smtp-provider-guide"]'))
        .find(section => section.getClientRects().length)?.scrollIntoView({ block: "center" })`);
      await screenshot(`${label}-smtp-provider-help`);
      await evaluate(`window.__smtpPresetClicks = 0; document.querySelector('[data-testid="button-apply-smtp-provider"]')
        .addEventListener("click", () => window.__smtpPresetClicks++, true)`);
      await click("button-apply-smtp-provider");
      assert.equal(await evaluate("window.__smtpPresetClicks"), 1, `${label} preset button received its click`);
      const visibleInput = (testId: string) => `Array.from(document.querySelectorAll('[data-testid="${testId}"]'))
        .find(input => input.getClientRects().length)`;
      await waitFor(`${visibleInput("input-smtp-host")}?.value === "smtp.sendgrid.net"
        && ${visibleInput("input-smtp-port")}?.value === "587"`, `${label} apply provider preset`);
      assert.deepEqual(await evaluate(`({
        host: ${visibleInput("input-smtp-host")}?.value,
        port: ${visibleInput("input-smtp-port")}?.value,
        username: ${visibleInput("input-smtp-user")}?.value,
        password: ${visibleInput("input-smtp-pass")}?.value,
      })`), { host: "smtp.sendgrid.net", port: "587", username: "", password: "" });

      await click("select-smtp-provider");
      await click("option-smtp-provider-microsoft-365");
      await waitFor(`document.body.innerText.includes("not OAuth")`, `${label} Microsoft authentication warning`);
      await click("select-smtp-provider");
      await click("option-smtp-provider-other");
      await waitFor(`document.body.innerText.includes("This app accepts ports 25, 465, 587, and 2525")`,
        `${label} custom provider port guidance`);
      results.push(`${label}: provider help shows current setup guidance and fills only host and port`);
    }
    settingsRoleFixture = false;
    await command("Fetch.disable");
  } else if (settingsCooldownOnly) {
    settingsRoleFixture = true;
    const navigateWithinApp = async (path: string, text: string, label: string) => {
      await evaluate(`history.pushState({}, "", ${JSON.stringify(path)}); window.dispatchEvent(new PopStateEvent("popstate"));`);
      await waitFor(`location.pathname === ${JSON.stringify(path)}
        && document.body.innerText.toLowerCase().includes(${JSON.stringify(text.toLowerCase())})`, label);
    };
    await command("Fetch.enable", { patterns: [
      { urlPattern: "*/api/account/settings", requestStage: "Request" },
      { urlPattern: "*/api/admin/email-config", requestStage: "Request" },
    ] });
    for (const mobile of [false, true]) {
      const label = mobile ? "mobile" : "desktop";
      await command("Emulation.setDeviceMetricsOverride", {
        width: mobile ? 390 : 1280, height: mobile ? 844 : 900, deviceScaleFactor: 1, mobile,
      });
      settingsCooldownFixtureSeconds = 45;
      await go("/settings", "Email Configuration");
      await waitFor(`document.querySelector('[data-testid="button-send-test-email"]')?.innerText.includes("Try again in")
        && document.querySelector('[data-testid="button-send-test-email"]').disabled`, `${label} initial persisted cooldown`);
      const initialCooldown = await evaluate(`Number(document.querySelector('[data-testid="button-send-test-email"]').innerText.match(/Try again in (\\d+)s/)?.[1])`);
      assert.ok(initialCooldown > 0 && initialCooldown <= 45);
      await evaluate(`document.querySelector('[data-testid="button-send-test-email"]').scrollIntoView({ block: "center" })`);
      await waitFor(`(() => {
        const rect = document.querySelector('[data-testid="button-send-test-email"]').getBoundingClientRect();
        return rect.top >= 0 && rect.bottom <= innerHeight;
      })()`, `${label} visible cooldown control`);
      await screenshot(`${label}-settings-cooldown`);

      await navigateWithinApp("/history", "My Contracts", `${label} left Settings`);
      settingsCooldownFixtureSeconds = 22;
      await navigateWithinApp("/settings", "Email Configuration", `${label} reopened Settings`);
      await waitFor(`(() => {
        const retrySeconds = Number(document.querySelector('[data-testid="button-send-test-email"]')
          ?.innerText.match(/Try again in (\\d+)s/)?.[1]);
        return retrySeconds > 0 && retrySeconds <= 22
          && document.querySelector('[data-testid="button-send-test-email"]').disabled;
      })()`, `${label} cooldown restored after reopening Settings`);
      assert.equal(await evaluate(`Array.from(document.querySelectorAll('[role="status"]'))
        .some(status => status.innerText.includes("You can send another test"))`), true);

      await navigateWithinApp("/history", "My Contracts", `${label} left Settings before expiry`);
      settingsCooldownFixtureSeconds = 0;
      await navigateWithinApp("/settings", "Email Configuration", `${label} reopened Settings after expiry`);
      await waitFor(`!Array.from(document.querySelectorAll('[role="status"]'))
        .some(status => status.innerText.includes("You can send another test"))
        && !document.querySelector('[data-testid="button-send-test-email"]').disabled`,
        `${label} expired cooldown cleared after reopening Settings`);
      results.push(`${label}: the server-provided test-email cooldown restores after reopening Settings and clears when expired`);
    }
    settingsCooldownFixtureSeconds = null;
    settingsRoleFixture = false;
    await command("Fetch.disable");
  } else if (redlineOnly) {
    await command("Fetch.enable", { patterns: [
      { urlPattern: "*/api/contracts/*/export/redlines*", requestStage: "Request" },
      { urlPattern: "*/api/contracts/*/redlines", requestStage: "Request" },
    ] });
    for (const mobile of process.env.ACCEPTANCE_VIEWPORT === "mobile" ? [true] : [false, true]) {
      const label = mobile ? "mobile" : "desktop";
      const customReplacement = mobile
        ? "Annual increases shall not exceed 7 percent."
        : "Annual increases shall not exceed 5 percent.";
      await storage.updateContract(valid.id, id, { redlineStatuses: {} });
      const downloads = await mkdtemp(`${output}/redline-${label}-downloads-`);
      await command("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: join(process.cwd(), downloads) });
      await command("Emulation.setDeviceMetricsOverride", {
        width: mobile ? 390 : 1280, height: mobile ? 844 : 900, deviceScaleFactor: 1, mobile,
      });
      const { redlines: generatedEdits, ...ungeneratedAnalysis } = analysis;
      const generationContract = await storage.createContract({
        userId: id, name: "Fictional Generation Recovery Agreement", extractedText: source,
        status: "completed", analysis: ungeneratedAnalysis as any,
      });
      generationFixture = { id: generationContract.id, version: generationContract.redlineReviewVersion, attempts: 0 };
      await go(`/contract/${generationContract.id}`, "Fictional Generation Recovery Agreement");
      await click("button-generate-redlines");
      await waitFor(`document.body.innerText.includes("No partial edits were saved")`, "incomplete redline explanation");
      assert.equal(await evaluate(`!!document.querySelector('[data-testid="redline-viewer"]')`), false);
      assert.equal(await evaluate(`document.querySelector('[data-testid="button-generate-redlines"]').disabled`), false);
      assert.equal(await evaluate(`document.body.innerText.includes("Uncapped price increases and extended notice")`), true);
      await screenshot(`${label}-redline-generation-incomplete`);
      // UI fixture emulates the successful API retry already covered by audit-api.test.ts.
      await storage.updateContract(generationContract.id, id, { analysis: analysis as any });
      await click("button-generate-redlines");
      await waitFor(`!!document.querySelector('[data-testid="redline-viewer"]')`, "viewer after generation retry");
      assert.equal(generationFixture.attempts, 2);
      await click("button-close-redlines");
      generationFixture = undefined;
      results.push(`${label}: incomplete generation explains the failure, preserves the assessment, and allows a successful retry`);
      const { redlines: _redlines, ...noEditAnalysis } = analysis;
      const noActionRisk = { ...analysis.riskFlags[0] };
      delete (noActionRisk as any).negotiation;
      const emptyContract = await storage.createContract({
        userId: id, name: "Fictional Assessment Without Proposed Edits", extractedText: source,
        status: "completed", analysis: { ...noEditAnalysis, riskFlags: [noActionRisk] } as any,
      });
      await go(`/contract/${emptyContract.id}`, "Fictional Assessment Without Proposed Edits");
      await click("button-generate-redlines");
      await waitFor(`!!document.querySelector('[data-testid="redline-empty-state"]')`, "clear no-edits state");
      assert.equal(await evaluate(`document.querySelector('[data-testid="button-download-docx"]').disabled`), true);
      assert.equal(await evaluate(`document.querySelector('[data-testid="button-copy-redlined-text"]').disabled`), true);
      assert.equal(await evaluate(`document.querySelector('[data-testid="redline-contract-body"]').innerText`), source);
      assert.equal(await evaluate(`!!document.querySelector('[data-testid="button-select-all-redlines"]')`), false);
      await screenshot(`${label}-redline-empty`);
      await click("button-close-redlines");
      results.push(`${label}: no actionable edits shows the unchanged contract and disables empty exports`);
      await go(`/contract/${valid.id}`, "Fictional Acceptance Agreement");
      await click("button-generate-redlines");
      await waitFor(`!!document.querySelector('[data-testid="redline-viewer"]')`, "redline viewer");
      await waitFor(`document.querySelector('[data-testid="redline-save-status"]').innerText.includes("Decisions saved")`, "saved decisions");
      assert.ok(await evaluate(`document.body.innerText.includes("decision copy applies accepted edits only and requires every edit decided")`),
        `${label}: the two Word outputs must have distinct decision rules`);
      await waitFor(`document.querySelector('[data-testid="export-count-pending"]')?.innerText.includes("2 pending")
        && document.querySelector('[data-testid="export-count-included"]')?.innerText.includes("of 2 included")`,
        `${label} export checklist distinguishes pending decisions from included edits`);
      assert.equal(await evaluate(`document.querySelector('[data-testid="export-readiness-blockers"]')?.innerText.includes("Decision copy")`), true,
        `${label}: the checklist should identify why pending decisions block only the decision copy`);
      const beforePendingDecisionCopy = finalCopyDownloadBodies.length;
      await click("button-download-decision-copy");
      await waitFor(`document.querySelector('[data-testid="decision-copy-error"]')?.innerText.includes("Decide every edit first")`,
        `${label} pending edits block a decision copy`);
      assert.equal(finalCopyDownloadBodies.length, beforePendingDecisionCopy,
        `${label}: pending decisions must be blocked before the request`);
      await waitFor(`Math.abs(document.querySelector('[data-testid="redline-viewer"]').getBoundingClientRect().width - innerWidth) < 2`, "full-width redline viewer");
      assert.equal(await evaluate(`(() => {
        const viewer = document.querySelector('[data-testid="redline-viewer"]');
        return viewer.scrollWidth <= viewer.clientWidth + 2;
      })()`), true, `${label}: redline viewer must not overflow horizontally`);

      await setVisibleTextarea("textarea-replacement-1", customReplacement);
      await waitFor(`document.querySelector('[data-testid="button-save-replacement-1"]')?.disabled === false`,
        `${label} custom wording ready to save`);
      const beforeUnsavedWordingExport = redlineDownloadBodies.length;
      await click("button-download-docx");
      await waitFor(`document.querySelector('[data-testid="export-blocker-edit-1"]')?.innerText.includes("Save the edited wording")`,
        `${label} unsaved wording appears in the export checklist`);
      assert.equal(redlineDownloadBodies.length, beforeUnsavedWordingExport,
        `${label}: unsaved custom wording must not be exported`);
      const beforeUnsavedDecisionCopy = finalCopyDownloadBodies.length;
      await click("button-download-decision-copy");
      await waitFor(`document.querySelector('[data-testid="decision-copy-error"]')?.innerText.includes("Save custom wording")`,
        `${label} unsaved wording blocks the decision copy too`);
      assert.equal(finalCopyDownloadBodies.length, beforeUnsavedDecisionCopy,
        `${label}: unsaved custom wording must not enter a decision copy`);
      await evaluate(`document.querySelector('[data-testid="redline-summary-1"]')?.scrollIntoView({ behavior: "instant", block: "center" })`);
      await click("button-save-replacement-1");
      await waitFor(`document.querySelector('[data-testid="redline-edit-1"]')?.innerText.includes(${JSON.stringify(customReplacement)})
        && document.querySelector('[data-testid="assumption-edit-1"]')?.innerText.includes(${JSON.stringify(customReplacement.match(/\d+ percent/)?.[0])})
        && document.querySelector('[data-testid="redline-save-status"]')?.innerText.includes("Decisions saved")`,
        `${label} custom assumption saved and previewed`);
      assert.equal(await evaluate(`document.querySelector('[data-testid="redline-edit-1"]').innerText.includes(${JSON.stringify(analysis.redlines[0].originalText)})`), true,
        `${label}: editing replacement wording must preserve the exact quoted source`);
      await screenshot(`${label}-redline-custom-wording`);

      const commitmentWording = "Annual increases shall not exceed 5 percent. Service credits provide 99.9% uptime and a four-hour support response.";
      await setVisibleTextarea("textarea-replacement-1", commitmentWording);
      await waitFor(`document.querySelector('[data-testid="button-save-replacement-1"]')?.disabled === false`,
        `${label} commitment wording ready to save`);
      await click("button-save-replacement-1");
      await waitFor(`document.querySelector('[data-testid="assumption-edit-1"]')?.innerText.includes("99.9%")
        && document.querySelector('[data-testid="assumption-edit-1"]')?.innerText.includes("four-hour")
        && document.querySelector('[data-testid="redline-save-status"]')?.innerText.includes("Decisions saved")`,
        `${label} flags both uptime and response-time assumptions`);
      await setVisibleTextarea("textarea-replacement-1", customReplacement);
      await waitFor(`document.querySelector('[data-testid="button-save-replacement-1"]')?.disabled === false`,
        `${label} restore accepted custom wording`);
      await click("button-save-replacement-1");
      await waitFor(`document.querySelector('[data-testid="textarea-replacement-1"]')?.value === ${JSON.stringify(customReplacement)}
        && document.querySelector('[data-testid="button-save-replacement-1"]')?.disabled
        && document.querySelector('[data-testid="redline-save-status"]')?.innerText.includes("Decisions saved")`,
        `${label} accepted custom wording saved before reset`);

      await setVisibleTextarea("textarea-replacement-1", analysis.redlines[0].replacementText);
      await waitFor(`document.querySelector('[data-testid="button-save-replacement-1"]')?.disabled === false`,
        `${label} reset wording ready to save`);
      await click("button-save-replacement-1");
      await waitFor(`document.querySelector('[data-testid="redline-edit-1"]')?.innerText.includes(${JSON.stringify(analysis.redlines[0].replacementText)})
        && document.querySelector('[data-testid="button-save-replacement-1"]')?.disabled
        && document.querySelector('[data-testid="redline-save-status"]')?.innerText.includes("Decisions saved")`,
        `${label} custom wording reset to the generated proposal`);

      await setVisibleTextarea("textarea-replacement-1", "Annual increases shall not exceed [X]% per year.");
      await waitFor(`document.querySelector('[data-testid="button-save-replacement-1"]')?.disabled === false`,
        `${label} placeholder wording ready to save`);
      await click("button-save-replacement-1");
      await waitFor(`document.querySelector('[data-testid="placeholder-edit-1"]')?.innerText.includes("[X]")
        && document.querySelector('[data-testid="redline-save-status"]')?.innerText.includes("Decisions saved")`,
        `${label} unresolved placeholder flag`);
      const downloadsBeforePlaceholderAttempt = redlineDownloadBodies.length;
      await click("button-download-docx");
      await waitFor(`!!document.querySelector('[data-testid="button-review-redline-safety"]')`,
        `${label} placeholder export resolution path`);
      assert.equal(redlineDownloadBodies.length, downloadsBeforePlaceholderAttempt,
        `${label}: the client must stop placeholder exports before making the request`);
      await screenshot(`${label}-redline-placeholder-warning`);

      await setVisibleTextarea("textarea-replacement-1", customReplacement);
      await waitFor(`document.querySelector('[data-testid="button-save-replacement-1"]')?.disabled === false`,
        `${label} resolved wording ready to save`);
      await click("button-save-replacement-1");
      await waitFor(`!document.querySelector('[data-testid="placeholder-edit-1"]')
        && document.querySelector('[data-testid="redline-edit-1"]')?.innerText.includes(${JSON.stringify(customReplacement)})
        && document.querySelector('[data-testid="redline-save-status"]')?.innerText.includes("Decisions saved")`,
        `${label} placeholder resolved`);

      const selectionBeforeHideTest = await evaluate(`Array.from(document.querySelectorAll('[data-testid^="checkbox-include-redline-"]'))
        .map(checkbox => checkbox.getAttribute("data-state"))`) as string[];
      if (!selectionBeforeHideTest.every(state => state === "checked")) await click("button-select-all-redlines");
      await waitFor(`Array.from(document.querySelectorAll('[data-testid^="checkbox-include-redline-"]'))
        .every(checkbox => checkbox.getAttribute("data-state") === "checked")`,
        "select all edits before hidden-preview coverage");
      await click("button-select-all-redlines");
      await waitFor(`Array.from(document.querySelectorAll('[data-testid^="checkbox-include-redline-"]'))
        .every(checkbox => checkbox.getAttribute("data-state") === "unchecked")`,
        "deselect all edits for hidden-preview coverage");
      const excludedCountForTest = await evaluate(`Array.from(document.querySelectorAll('[data-testid^="checkbox-include-redline-"]'))
        .filter(checkbox => checkbox.getAttribute("data-state") !== "checked").length`) as number;
      assert.ok(excludedCountForTest > 0, "The excluded-edit test must have at least one edit excluded from download");
      await click("button-toggle-hide-excluded");
      await waitFor(`document.querySelector('[data-testid="badge-hidden-excluded-count"]')?.innerText === "${excludedCountForTest} hidden"
        && document.querySelector('[data-testid="button-excluded-edit-count"]')?.innerText.includes("${excludedCountForTest} edit")`,
        "hidden excluded-edit count");
      assert.equal(await evaluate(`document.querySelector('[data-testid="button-toggle-hide-excluded"]').getAttribute("aria-pressed")`), "true");
      assert.equal(await evaluate(`!!document.querySelector('[data-testid="redline-edit-2"]')`), false,
        "An excluded edit should be absent from the contract preview while hidden");
      await screenshot(`${label}-excluded-hidden-count`);
      await click("button-excluded-edit-count");
      await waitFor(`(() => {
        const summary = document.querySelector('[data-testid="redline-review-count"]');
        if (!summary) return false;
        const rect = summary.getBoundingClientRect();
        return rect.top >= 0 && rect.top < innerHeight;
      })()`, "clickable hidden-edit count opens Edit Summary");
      await click("button-close-redlines");
      await waitFor(`!document.querySelector('[data-testid="redline-viewer"]')
        && !!document.querySelector('[data-testid="button-generate-redlines"]')`, "closed redline viewer");
      await command("Page.reload");
      await waitFor(`document.readyState === "complete"
        && !!document.querySelector('[data-testid="button-generate-redlines"]')`, "contract after preference reload");
      await click("button-generate-redlines");
      await waitFor(`!!document.querySelector('[data-testid="redline-viewer"]')
        && document.querySelector('[data-testid="redline-save-status"]').innerText.includes("Decisions saved")`,
        "redline viewer after preference reload");
      await waitFor(`document.querySelector('[data-testid="button-toggle-hide-excluded"]')?.getAttribute("aria-pressed") === "true"
        && document.querySelector('[data-testid="badge-hidden-excluded-count"]')?.innerText === "${excludedCountForTest} hidden"`,
        "hide-excluded preference after full reload");
      results.push(`${label}: hide-excluded preference persists after a full page reload`);
      await click("button-toggle-hide-excluded");
      await waitFor(`!document.querySelector('[data-testid="badge-hidden-excluded-count"]')
        && !!document.querySelector('[data-testid="redline-edit-2"]')`,
        "show excluded edits again");
      await click("button-select-all-redlines");
      await waitFor(`Array.from(document.querySelectorAll('[data-testid^="checkbox-include-redline-"]'))
        .every(checkbox => checkbox.getAttribute("data-state") === "checked")`,
        "select all edits before restoring prior Word selection");
      for (let index = 0; index < selectionBeforeHideTest.length; index++) {
        if (selectionBeforeHideTest[index] === "unchecked") {
          await click(`checkbox-include-redline-${index + 1}`);
          await waitFor(`document.querySelector('[data-testid="checkbox-include-redline-${index + 1}"]')
            ?.getAttribute("data-state") === "unchecked"`,
            `restore exclusion for edit ${index + 1}`);
        }
      }
      await waitFor(`JSON.stringify(Array.from(document.querySelectorAll('[data-testid^="checkbox-include-redline-"]'))
        .map(checkbox => checkbox.getAttribute("data-state"))) === ${JSON.stringify(JSON.stringify(selectionBeforeHideTest))}`,
        "restore Word selection after hidden-edit preview test");
      results.push(`${label}: hidden excluded count is labeled, clickable, and does not change Word selection`);

      const downloadSelectionBeforeBulk = await evaluate(`Array.from(document.querySelectorAll('[data-testid^="checkbox-include-redline-"]'))
        .map(checkbox => checkbox.getAttribute("data-state"))`);
      await click("button-accept-all-redlines");
      await waitFor(`document.querySelector('[data-testid="redline-review-count"]')?.innerText === "2 accepted · 0 rejected · 0 pending"
        && document.querySelector('[data-testid="redline-save-status"]').innerText.includes("Decisions saved")`,
        "bulk accepted decisions saved");
      await click("button-reject-all-redlines");
      await waitFor(`document.querySelector('[data-testid="redline-review-count"]')?.innerText === "0 accepted · 2 rejected · 0 pending"
        && document.querySelector('[data-testid="redline-save-status"]').innerText.includes("Decisions saved")`,
        "bulk rejected decisions saved");
      const downloadSelectionAfterBulk = await evaluate(`Array.from(document.querySelectorAll('[data-testid^="checkbox-include-redline-"]'))
        .map(checkbox => checkbox.getAttribute("data-state"))`);
      assert.deepEqual(downloadSelectionAfterBulk, downloadSelectionBeforeBulk,
        "Bulk review decisions must not change Word download selection");
      await click("button-accept-all-redlines");
      await waitFor(`document.querySelector('[data-testid="redline-review-count"]')?.innerText === "2 accepted · 0 rejected · 0 pending"
        && document.querySelector('[data-testid="redline-save-status"]').innerText.includes("Decisions saved")`,
        "bulk decision reversal saved");
      await click("button-accept-1");
      await waitFor(`document.querySelector('[data-testid="redline-review-count"]')?.innerText === "1 accepted · 0 rejected · 1 pending"
        && document.querySelector('[data-testid="redline-save-status"]').innerText.includes("Decisions saved")`,
        "bulk review state can return to individual decisions");
      await click("button-accept-2");
      await waitFor(`document.querySelector('[data-testid="redline-review-count"]')?.innerText === "0 accepted · 0 rejected · 2 pending"
        && document.querySelector('[data-testid="redline-save-status"]').innerText.includes("Decisions saved")`,
        "bulk review state reset before individual decision checks");
      results.push(`${label}: bulk accept and reject save every edit without changing Word download selection`);

      await click("button-accept-1");
      await waitFor(`!!document.querySelector('[data-testid="status-accepted-1"]') && document.querySelector('[data-testid="redline-save-status"]').innerText.includes("Decisions saved")`, "first accepted decision saved");
      await click("button-reject-2");
      await waitFor(`!!document.querySelector('[data-testid="status-accepted-1"]') && !!document.querySelector('[data-testid="status-rejected-2"]') && document.querySelector('[data-testid="redline-save-status"]').innerText.includes("Decisions saved")`, "persisted accept/reject decisions");

      const decisionDownloads = await mkdtemp(`${output}/decision-${label}-downloads-`);
      await command("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: join(process.cwd(), decisionDownloads) });
      const beforeDecisionCopy = finalCopyDownloadBodies.length;
      await click("button-download-decision-copy");
      await waitFor(`!!document.querySelector('[data-testid="button-save-prepared-docx"]')
        && document.querySelector('[data-testid="button-save-prepared-docx"]').getAttribute("download").endsWith("_decision_copy.docx")`,
        `${label} prepared decision copy`);
      assert.equal(finalCopyDownloadBodies.length, beforeDecisionCopy + 1);
      assert.equal(finalCopyDownloadBodies[beforeDecisionCopy].version, await evaluate(`fetch("/api/contracts/${valid.id}")
        .then(response => response.json()).then(contract => contract.redlineReviewVersion)`));
      let decisionFiles: string[] = [];
      for (let i = 0; i < 50; i++) {
        decisionFiles = (await readdir(decisionDownloads)).filter(name => name.endsWith("_decision_copy.docx"));
        if (decisionFiles.length) break;
        await delay(100);
      }
      assert.equal(decisionFiles.length, 1, `${label}: decision-copy download must produce a real Word file`);
      const decisionZip = await JSZip.loadAsync(await readFile(join(decisionDownloads, decisionFiles[0])));
      const decisionXml = await decisionZip.file("word/document.xml")!.async("string");
      const decisionSettings = await decisionZip.file("word/settings.xml")!.async("string");
      assert.ok(decisionXml.includes(customReplacement), `${label}: decision copy must apply accepted custom wording`);
      assert.ok(!decisionXml.includes(analysis.redlines[0].originalText), `${label}: accepted source wording must be replaced`);
      assert.ok(decisionXml.includes(analysis.redlines[1].originalText), `${label}: rejected source wording must remain`);
      assert.ok(!decisionXml.includes(analysis.redlines[1].replacementText), `${label}: rejected replacement must stay out`);
      assert.ok(!decisionXml.includes("<w:ins") && !decisionXml.includes("<w:del"));
      assert.ok(!decisionSettings.includes("<w:trackChanges/>"));
      assert.ok(decisionXml.includes("Original fonts, tables, page layout, signatures, and scanned images are not preserved."));
      await command("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: join(process.cwd(), downloads) });
      results.push(`${label}: actual decision-copy DOCX applies accepted custom wording and preserves rejected source text`);

      if (!mobile) {
        const originalSocket = socket!;
        const freshProfile = await mkdtemp(join(tmpdir(), "redline-fresh-browser-"));
        const freshBrowser = spawn("chromium", [
          "--headless", "--no-sandbox", "--disable-dev-shm-usage",
          "--remote-debugging-port=9328", `--user-data-dir=${freshProfile}`, "about:blank",
        ], { stdio: "ignore" });
        try {
          let freshTarget: any;
          for (let i = 0; i < 60; i++) {
            try { freshTarget = (await (await fetch("http://127.0.0.1:9328/json")).json()).find((target: any) => target.type === "page"); } catch {}
            if (freshTarget) break;
            await delay(200);
          }
          assert.ok(freshTarget, "Fresh Chromium session must expose its own page.");
          const freshSocket = new WebSocket(freshTarget.webSocketDebuggerUrl);
          await new Promise<void>((resolve, reject) => { freshSocket.once("open", resolve); freshSocket.once("error", reject); });
          freshSocket.on("message", raw => {
            const message = JSON.parse(String(raw));
            if (!message.id) return;
            const callback = pending.get(message.id);
            pending.delete(message.id);
            if (message.error) callback?.reject(new Error(message.error.message));
            else callback?.resolve(message.result);
          });
          socket = freshSocket;
          await command("Page.enable");
          await command("Runtime.enable");
          await command("Emulation.setDeviceMetricsOverride", {
            width: 1280, height: 900, deviceScaleFactor: 1, mobile: false,
          });
          await command("Page.addScriptToEvaluateOnNewDocument", {
            source: "localStorage.setItem('redlineiq_onboarded', 'true');localStorage.setItem('redlineiq_onboarding_complete', 'true')",
          });
          await go("/login", "Welcome back");
          for (const [field, value] of [["input-email", email], ["input-password", password]]) {
            await evaluate(`document.querySelector('[data-testid="${field}"]').focus()`);
            await command("Input.insertText", { text: value });
          }
          await evaluate("document.querySelector('form').requestSubmit()");
          await waitFor(`!location.pathname.includes("login")`, "fresh-session login");
          await go(`/contract/${valid.id}`, "Fictional Acceptance Agreement");
          await click("button-generate-redlines");
          await waitFor(`!!document.querySelector('[data-testid="status-accepted-1"]')
            && !!document.querySelector('[data-testid="status-rejected-2"]')
            && document.querySelector('[data-testid="redline-save-status"]').innerText.includes("Decisions saved")`,
            "saved choices restored in a fresh browser profile");
          assert.equal(await evaluate(`Array.from(document.querySelectorAll('[data-testid="textarea-replacement-1"]'))
            .find(input => input.getClientRects().length)?.value === ${JSON.stringify(customReplacement)}`), true,
          "Fresh browser session must restore user-authored wording too.");
          await click("button-close-redlines");
          results.push("Fresh Chromium profile and sign-in restore saved decisions and custom wording for the same generation");
          freshSocket.close();
          socket = originalSocket;
        } finally {
          freshBrowser.kill("SIGTERM");
          await rm(freshProfile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
          socket = originalSocket;
        }
      }

      await click("checkbox-include-redline-1");
      // Denied clipboard + false legacy fallback must never claim success.
      await evaluate(`(() => {
        window.__copyShouldFail = true;
        window.__copiedText = null;
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
          writeText: async text => {
            if (window.__copyShouldFail) throw Error('Fictional clipboard denial');
            window.__copiedText = text;
          }
        }});
        Object.defineProperty(document, 'execCommand', { configurable: true, value: () => false });
      })()`);
      await click("button-copy-redlined-text");
      await waitFor(`!!document.querySelector('[data-testid="redline-copy-error"]')`, "visible copy failure");
      assert.equal(await evaluate(`document.querySelector('[data-testid="button-copy-redlined-text"]').innerText.includes("Copied")`), false);
      await screenshot(`${label}-redline-copy-error`);
      await evaluate(`window.__copyShouldFail = false`);
      await click("button-retry-redline-copy");
      await waitFor(`document.querySelector('[data-testid="button-copy-redlined-text"]').innerText.includes("Copied")`, "successful copy retry");
      const copiedText = await evaluate(`window.__copiedText`);
      assert.ok(copiedText.includes(`[ADDED: ${customReplacement}]`), "copy includes the saved custom wording for accepted edits");
      assert.ok(!copiedText.includes(analysis.redlines[1].replacementText), "copy excludes rejected edits");
      assert.equal(await evaluate(`!!document.querySelector('[data-testid="redline-copy-error"]')`), false);
      results.push(`${label}: denied copy shows an error; retry copies accepted edits only without claiming false success`);

      // Restore accepted edit's inclusion and exclude the rejected proposal.
      await click("checkbox-include-redline-1");
      const secondChecked = await evaluate(`document.querySelector('[data-testid="checkbox-include-redline-2"]').getAttribute("data-state") === "checked"`);
      if (secondChecked) await click("checkbox-include-redline-2");
      await click("button-close-redlines");
      await click("button-generate-redlines");
      await waitFor(`!!document.querySelector('[data-testid="status-accepted-1"]') && !!document.querySelector('[data-testid="status-rejected-2"]')`, "restored saved decisions");
      assert.equal(await evaluate(`document.querySelector('[data-testid="checkbox-include-redline-2"]').getAttribute("data-state")`), "unchecked");
      await waitFor(`Array.from(document.querySelectorAll('[data-testid="textarea-replacement-1"]'))
        .find(input => input.getClientRects().length)?.value === ${JSON.stringify(customReplacement)}`,
        `${label} custom wording restored after reopening`);
      assert.equal(await evaluate(`document.querySelector('[data-testid="redline-edit-1"]').innerText.includes(${JSON.stringify(customReplacement)})`), true);
      results.push(`${label}: saved decisions, custom wording, and separate Word selection survive closing and reopening`);

      // Real server version mismatch, not a mocked response.
      const staleVersion = randomUUID();
      await storage.updateContract(valid.id, id, { redlineReviewVersion: staleVersion, redlineStatuses: {} });
      assert.equal((await storage.getContract(valid.id, id))?.redlineReviewVersion, staleVersion);
      // Use the summary's keyboard-accessible control here; the inline hover
      // toolbar can move when its source paragraph is scrolled beneath banners.
      await evaluate(`Array.from(document.querySelectorAll('[data-testid="button-reject-1"]')).at(-1).focus()`);
      await command("Input.dispatchKeyEvent", { type: "keyDown", key: " ", code: "Space", windowsVirtualKeyCode: 32 });
      await command("Input.dispatchKeyEvent", { type: "keyUp", key: " ", code: "Space", windowsVirtualKeyCode: 32 });
      await waitFor(`document.querySelector('[data-testid="redline-save-status"]').innerText.includes("These edits have changed")`, "stale save requires reload");
      assert.equal(await evaluate(`document.querySelector('[data-testid="button-copy-redlined-text"]').disabled`), true);
      assert.equal(await evaluate(`document.querySelector('[data-testid="button-accept-1"]').disabled`), true);
      assert.equal(await evaluate(`document.querySelector('[data-testid="button-accept-all-redlines"]').disabled`), true,
        "Stale review versions must block bulk decisions too");
      results.push(`${label}: stale decision saves block further decisions and copying until reload`);
      await click("button-download-docx");
      await waitFor(`!!document.querySelector('[data-testid="button-reload-redline-review"]')`, "reload recovery action");
      assert.equal(await evaluate(`!!document.querySelector('[data-testid="button-retry-redline-download"]')`), false);
      await screenshot(`${label}-redline-stale`);
      await click("button-reload-redline-review");
      await waitFor(`!document.querySelector('[data-testid="redline-viewer"]')`, "viewer reset after reload");
      await waitFor(`!!document.querySelector('[data-testid="button-generate-redlines"]')`, "contract after reload");
      await click("button-generate-redlines");
      await waitFor(`!!document.querySelector('[data-testid="redline-viewer"]')`, "fresh viewer");
      assert.equal(await evaluate(`!!document.querySelector('[data-testid="redline-download-error"]')`), false);
      results.push(`${label}: stale generation reloads the real contract and clears the old error`);

      // Real incomplete-assessment guard must return the close/reanalyze action.
      await storage.updateContract(valid.id, id, { status: "error" });
      await click("button-download-docx");
      await waitFor(`!!document.querySelector('[data-testid="button-close-redline-review"]')`, "incomplete assessment action");
      await screenshot(`${label}-redline-incomplete`);
      await click("button-close-redline-review");
      await waitFor(`!document.querySelector('[data-testid="redline-viewer"]')`, "closed incomplete viewer");
      await storage.updateContract(valid.id, id, { status: "completed" });
      await click("button-generate-redlines");
      await waitFor(`!!document.querySelector('[data-testid="redline-viewer"]')`, "reopened viewer");
      assert.equal(await evaluate(`!!document.querySelector('[data-testid="redline-download-error"]')`), false);
      results.push(`${label}: incomplete assessment closes review; reopening clears failed download state`);

      failNextRedlineDownload = true;
      const before = redlineDownloadBodies.length;
      await click("button-download-docx");
      await waitFor(`!!document.querySelector('[data-testid="button-retry-redline-download"]')`, "transient retry action");
      assert.equal(redlineDownloadResponseCodes[before], 503, "The first download attempt should receive the controlled temporary failure");
      if (mobile) assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth + 2`), true);
      await screenshot(`${label}-redline-retry`);
      await click("button-retry-redline-download");
      await waitFor(`!document.querySelector('[data-testid="redline-download-error"]')`, "successful download clears error");
      await waitFor(`!!document.querySelector('[data-testid="button-save-prepared-docx"]')`, "manual prepared-DOCX fallback");
      const preparedLink = await evaluate(`(() => {
        const link = document.querySelector('[data-testid="button-save-prepared-docx"]');
        return link ? { href: link.getAttribute('href'), download: link.getAttribute('download') } : null;
      })()`);
      assert.ok(preparedLink?.href?.startsWith("blob:"), "Manual fallback must link to the prepared DOCX blob");
      assert.ok(preparedLink.download.endsWith("_redlined.docx"), "Manual fallback must preserve the DOCX filename");
      const preparedBlob = await evaluate(`(async () => {
        const href = document.querySelector('[data-testid="button-save-prepared-docx"]').href;
        const bytes = await (await fetch(href)).arrayBuffer();
        const digest = await crypto.subtle.digest('SHA-256', bytes);
        return {
          size: bytes.byteLength,
          digest: Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join(''),
          signature: Array.from(new Uint8Array(bytes.slice(0, 4))),
        };
      })()`);
      assert.ok(preparedBlob.size > 0, "Manual fallback must retain a non-empty prepared file");
      assert.deepEqual(preparedBlob.signature, [0x50, 0x4b, 0x03, 0x04], "Manual fallback must retain the DOCX zip payload");
      assert.deepEqual(redlineDownloadBodies[before + 1], redlineDownloadBodies[before], "retry must keep the selection and edit version");
      let files: string[] = [];
      for (let i = 0; i < 50; i++) {
        files = (await readdir(downloads)).filter(name => name.endsWith(".docx"));
        if (files.length) break;
        await delay(100);
      }
      assert.equal(files.length, 1, `${label}: retry must produce a real Word download`);
      const downloadedBytes = await readFile(join(downloads, files[0]));
      assert.equal(createHash("sha256").update(downloadedBytes).digest("hex"), preparedBlob.digest,
        `${label}: manual fallback must link to the exact prepared file`);
      results.push(`${label}: temporary failure retries the identical selection and version; manual link retains the exact prepared DOCX`);
      const zip = await JSZip.loadAsync(await readFile(join(downloads, files[0])));
      const xml = await zip.file("word/document.xml")!.async("string");
      assert.ok(xml.includes(customReplacement));
      assert.ok(xml.includes("Proposed Negotiation Assumptions (not in source contract)"));
      assert.ok(!xml.includes(analysis.redlines[1].replacementText), "Word omits the unchecked proposal");
      assert.ok(xml.includes("<w:ins"));
      await click("button-close-redlines");
      await waitFor(`!document.querySelector('[data-testid="redline-prepared-download"]')`, "prepared DOCX link cleanup after closing review");
      results.push(`${label}: prepared DOCX link cleans up when the viewer closes`);

      const conflictingContract = await storage.createContract({
        userId: id,
        name: "Fictional Overlapping Edit Agreement",
        extractedText: source,
        status: "completed",
        analysis: {
          ...analysis,
          redlines: [
            { ...analysis.redlines[0], id: 1, start: 0, end: analysis.redlines[0].originalText.length },
            {
              ...analysis.redlines[0],
              id: 2,
              replacementText: "The vendor must give written notice before changing prices.",
              reason: "Adds advance notice before a price change.",
              riskFlagTitle: "Price change notice",
              start: undefined,
              end: undefined,
            },
          ],
        } as any,
      });
      await go(`/contract/${conflictingContract.id}`, "Fictional Overlapping Edit Agreement");
      await click("button-generate-redlines");
      await waitFor(`!!document.querySelector('[data-testid="export-readiness-blockers"]')
        && document.querySelector('[data-testid="export-blocker-edit-1"]')?.innerText.includes("Overlaps with Edit 2")
        && document.querySelector('[data-testid="export-blocker-edit-2"]')?.innerText.includes("Overlaps with Edit 1")`,
        `${label} conflicting proposal warning`);
      const beforeBlockedConflictExport = redlineDownloadBodies.length;
      await click("button-download-docx");
      await waitFor(`!!document.querySelector('[data-testid="button-review-redline-safety"]')`,
        `${label} conflicting export resolution`);
      assert.equal(redlineDownloadBodies.length, beforeBlockedConflictExport,
        `${label}: conflicting selections must be resolved before requesting a combined DOCX`);
      await click("button-open-export-blocker-1");
      assert.equal(await evaluate(`document.querySelector('[data-testid="export-blocker-edit-1"]').innerText.includes("Included in tracked DOCX")`), true);
      await click("checkbox-include-redline-2");
      const beforeSingleConflictExport = redlineDownloadBodies.length;
      await click("button-download-docx");
      await waitFor(`!!document.querySelector('[data-testid="button-save-prepared-docx"]')`,
        `${label} non-conflicting selection export`);
      assert.equal(redlineDownloadBodies.length, beforeSingleConflictExport + 1);
      assert.deepEqual(redlineDownloadBodies[beforeSingleConflictExport].ids, [1],
        `${label}: the user can export one proposal after unchecking its conflict`);
      await click("button-open-export-blocker-1");
      await waitFor(`document.querySelector('[data-testid="redline-edit-1"]')?.className.includes("outline")`,
        `${label} checklist link focuses the exact edit`);
      if (mobile) assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth + 2`), true);
      await screenshot(`${label}-redline-conflict-resolution`);
      await click("button-close-redlines");
      results.push(`${label}: overlapping proposals are shown, blocked from combined export, and resolved by selecting one`);
    }
    await command("Fetch.disable");
  } else if (historyBadgesOnly) {
    const seenKey = `redlineiq_seen_completions_${id}`;
    for (const mobile of [false, true]) {
      const label = mobile ? "mobile" : "desktop";
      await command("Emulation.setDeviceMetricsOverride", {
        width: mobile ? 390 : 1280, height: mobile ? 844 : 900, deviceScaleFactor: 1, mobile,
      });
      await evaluate(`localStorage.removeItem(${JSON.stringify(seenKey)})`);
      await go("/history", "My Contracts");
      await waitFor(`!!document.querySelector('[data-testid="contract-card-${valid.id}"]')`, `${label} contract history`);
      await waitFor(`!!document.querySelector('[data-testid="badge-contract-new-${valid.id}"]')`, `${label} unseen completion badge`);
      assert.equal(await evaluate(`document.querySelector('[data-testid="badge-contract-new-${valid.id}"]').innerText`), "New");
      await screenshot(`${label}-history-new-badge`);
      assert.equal(await evaluate(`!!document.querySelector('[data-testid="badge-contract-new-${invalid.id}"]')`), false,
        "Incomplete assessments must not receive a new-completion badge");

      await click(`button-view-${valid.id}`);
      await waitFor(`location.pathname === "/contract/${valid.id}" && !!document.querySelector('[data-testid="text-contract-name"]')`,
        `${label} opened contract`);
      const originalCompletionVersion = await evaluate(`fetch("/api/contracts/${valid.id}")
        .then(response => response.json())
        .then(contract => String(new Date(contract.analysedAt || contract.createdAt).getTime()))`);
      const storedSeen = JSON.parse(await evaluate(`localStorage.getItem(${JSON.stringify(seenKey)})`) || "{}");
      assert.equal(storedSeen[String(valid.id)], originalCompletionVersion,
        "Opening the completed contract should store the displayed completion version as seen");
      await click("button-back");
      await waitFor(`location.pathname === "/history"
        && !!document.querySelector('[data-testid="contract-card-${valid.id}"]')
        && !document.querySelector('[data-testid="badge-contract-new-${valid.id}"]')`,
        `${label} cleared completion badge`);

      const refreshedCompletion = new Date(Date.now() + 60_000);
      await storage.updateContract(valid.id, id, { analysedAt: refreshedCompletion });
      await command("Page.reload");
      await waitFor(`document.readyState === "complete"
        && !!document.querySelector('[data-testid="contract-card-${valid.id}"]')
        && !!document.querySelector('[data-testid="badge-contract-new-${valid.id}"]')`,
        `${label} new completion version badge`);
      const refreshedCompletionVersion = await evaluate(`fetch("/api/contracts/${valid.id}")
        .then(response => response.json())
        .then(contract => String(new Date(contract.analysedAt || contract.createdAt).getTime()))`);
      await click(`button-view-${valid.id}`);
      await waitFor(`location.pathname === "/contract/${valid.id}" && !!document.querySelector('[data-testid="text-contract-name"]')`,
        `${label} reopened updated contract`);
      const refreshedSeen = JSON.parse(await evaluate(`localStorage.getItem(${JSON.stringify(seenKey)})`) || "{}");
      assert.equal(refreshedSeen[String(valid.id)], refreshedCompletionVersion,
        "Re-analysis should show as new until the updated contract is opened");
      await click("button-back");
      await waitFor(`location.pathname === "/history"
        && !document.querySelector('[data-testid="badge-contract-new-${valid.id}"]')`,
        `${label} cleared updated completion badge`);
      results.push(`${label}: a completed analysis shows New until opened, and a later analysis becomes New again`);
    }
  } else if (contractNamesOnly) {
    const requestedTitle = "Fictional QA Agreement 94";
    const renamedTitle = "Customer Renewal 2026";
    await command("Fetch.enable", {
      patterns: [{ urlPattern: "*/api/contracts", requestStage: "Request" }],
    });
    await go("/", "Know What You're Signing");
    await setVisibleInput("input-contract-name", requestedTitle);
    await click("tab-paste");
    await setVisibleTextarea("textarea-paste-contract", source);
    await click("button-analyze");
    await waitFor(`location.pathname.startsWith("/contract/")
      && document.querySelector('[data-testid="text-contract-name"]')?.innerText.includes(${JSON.stringify(requestedTitle)})`,
      "new contract uses the name entered before analysis");
    assert.ok(createdContractForNaming, "the browser POST should be intercepted and saved as a fictional contract fixture");
    assert.equal(submittedContractName, requestedTitle, "the explicit name must be sent with pasted contract text");
    const created = createdContractForNaming!;
    const revision = await storage.createContract({
      userId: id,
      name: created.name,
      extractedText: source,
      parentContractId: created.id,
      version: 2,
      status: "completed",
      analysis: analysis as any,
    });

    for (const mobile of [false, true]) {
      const label = mobile ? "mobile" : "desktop";
      const titleAtStart = mobile ? renamedTitle : requestedTitle;
      const titleAfterEdit = mobile ? "Customer Renewal Mobile" : renamedTitle;
      await command("Emulation.setDeviceMetricsOverride", {
        width: mobile ? 390 : 1280, height: mobile ? 844 : 900, deviceScaleFactor: 1, mobile,
      });
      await go("/history", "My Contracts");
      await waitFor(`!!document.querySelector('[data-testid="contract-card-${created.id}"]')
        && !!document.querySelector('[data-testid="contract-card-${revision.id}"]')`,
        `${label} named version family in history`);
      assert.equal(await evaluate(`document.querySelector('[data-testid="contract-name-${created.id}"]').innerText`), titleAtStart);
      assert.equal(await evaluate(`document.querySelector('[data-testid="contract-name-${revision.id}"]').innerText`), titleAtStart);
      assert.equal(await evaluate(`document.querySelector('[data-testid="badge-contract-version-${created.id}"]').innerText`), "v1");
      assert.equal(await evaluate(`document.querySelector('[data-testid="badge-contract-version-${revision.id}"]').innerText`), "v2");

      await click(`button-view-${created.id}`);
      await waitFor(`location.pathname === "/contract/${created.id}"
        && document.querySelector('[data-testid="text-contract-name"]')?.innerText === ${JSON.stringify(titleAtStart)}
        && document.querySelector('[data-testid="badge-contract-version"]')?.innerText.includes("v1")`,
        `${label} original title and version in review`);
      await click("button-edit-contract-name");
      assert.equal(await evaluate(`document.querySelector('[data-testid="input-edit-contract-name"]').value`), titleAtStart);
      await setVisibleInput("input-edit-contract-name", titleAfterEdit);
      await waitFor(`!document.querySelector('[data-testid="button-save-contract-name"]')?.disabled`,
        `${label} edited title ready to save`);
      await click("button-save-contract-name");
      await waitFor(`document.querySelector('[data-testid="text-contract-name"]')?.innerText === ${JSON.stringify(titleAfterEdit)}`,
        `${label} saved contract title`);
      const familyNames = await evaluate(`Promise.all([${created.id}, ${revision.id}].map(id =>
        fetch('/api/contracts/' + id).then(response => response.json()).then(contract => contract.name)))`);
      assert.deepEqual(familyNames, [titleAfterEdit, titleAfterEdit], `${label}: title correction must keep the owned version family consistent`);
      if (mobile) assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth + 2`), true);
      await screenshot(`${label}-renamed-contract-review`);

      await click("button-back");
      await waitFor(`location.pathname === "/history"
        && document.querySelector('[data-testid="contract-name-${created.id}"]')?.innerText === ${JSON.stringify(titleAfterEdit)}
        && document.querySelector('[data-testid="contract-name-${revision.id}"]')?.innerText === ${JSON.stringify(titleAfterEdit)}`,
        `${label} saved name in contract history`);
      await click(`button-view-${revision.id}`);
      await waitFor(`location.pathname === "/contract/${revision.id}"
        && document.querySelector('[data-testid="badge-contract-version"]')?.innerText.includes("v2")`,
        `${label} revised title and version in review`);
      await click("button-compare-contract");
      await waitFor(`location.pathname === "/compare/${revision.id}"
        && !!document.querySelector('[data-testid="version-history-${created.id}"]')
        && !!document.querySelector('[data-testid="version-history-${revision.id}"]')`,
        `${label} comparison version history`);
      const historyLabels = await evaluate(`[
        document.querySelector('[data-testid="version-history-${created.id}"]').innerText,
        document.querySelector('[data-testid="version-history-${revision.id}"]').innerText
      ]`);
      assert.ok(historyLabels[0].includes(`${titleAfterEdit}`) && historyLabels[0].includes("Original · v1"));
      assert.ok(historyLabels[1].includes(`${titleAfterEdit}`) && historyLabels[1].includes("Revised · v2"));
      if (mobile) assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth + 2`), true);
      await screenshot(`${label}-contract-version-history`);
      results.push(`${label}: explicit names, saved title corrections, history labels, and original/revised versions stay consistent`);
    }
    await command("Fetch.disable");
  } else if (clarificationOnly) {
    const reviewContext = {
      additionalContext: "The customer needs predictable monthly costs.",
      situation: { role: "Customer", leverage: "Small account", concern: "Price increases" },
    };
    const clarificationContract = await storage.createContract({
      userId: id,
      name: "Fictional Clarification Recovery Agreement",
      extractedText: source,
      status: "completed",
      analysis: {
        ...analysis,
        clarifyingQuestions: [{ id: "q1", question: "What is your role?" }],
        reviewContext,
      } as any,
      jurisdiction: "United States — California",
      riskPreferences: {
        riskTolerance: "risk_averse",
        prioritizeFlexibility: true,
        tolerateArbitration: false,
        wantEasyTermination: true,
      },
    });
    clarificationFixture = {
      id: clarificationContract.id,
      attempts: 0,
      requests: [],
      pendingAnalysis: {
        ...analysis,
        clarifyingQuestions: [{ id: "q1", question: "What is your role?" }],
        reviewContext,
      },
      completedAnalysis: { ...analysis, clarifyingQuestions: [], reviewContext },
    };
    await command("Fetch.enable", { patterns: [
      { urlPattern: `*/api/contracts/${clarificationContract.id}/answers`, requestStage: "Request" },
    ] });
    await go(`/contract/${clarificationContract.id}`, "What is your role?");
    await evaluate(`(() => {
      const input = document.querySelector('[data-testid="input-answer-q1-0"]');
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      setValue.call(input, "A customer");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await click("button-submit-answers");
    await waitFor(`!!document.querySelector('[data-testid="panel-analysis-error"]')`, "failed clarification update");
    assert.equal(clarificationFixture.attempts, 1);
    assert.deepEqual(clarificationFixture.requests[0], { q1: "A customer" },
      "The first answer submission must contain the user's response");
    assert.equal(await evaluate(`document.body.innerText.includes("Your answers are saved")`), true);
    assert.equal(await evaluate(`document.querySelector('[data-testid="input-answer-q1-0"]').value`), "A customer",
      "The answer must remain visible after the failed update");
    assert.equal(await evaluate(`document.querySelector('[data-testid="button-retry-analysis"]').innerText.includes("Retry with saved answers")`), true);
    await screenshot("clarification-answer-failure");
    await click("button-retry-analysis");
    await waitFor(`!document.querySelector('[data-testid="panel-analysis-error"]') && !!document.querySelector('[data-testid="tab-risks"]')`,
      "completed assessment after saved-answer retry");
    assert.equal(clarificationFixture.attempts, 2);
    assert.deepEqual(clarificationFixture.requests[1], { q1: "A customer" },
      "Retry must resubmit the saved answer without requiring the user to re-enter it");
    await click("tab-risks");
    assert.equal(await evaluate(`document.body.innerText.includes("Unrestricted price increases")`), true);
    results.push("Signed-in clarification failure preserves the answer and retries with the same saved answer to a completed assessment");
    await command("Fetch.disable");
    clarificationFixture = undefined;
  } else if (filteredScansOnly) {
    quickScanFixture = true;
    quickScanHistory = [
      {
        id: 98001,
        inputText: "Fictional filter sentinel: cobalt renewal clause.",
        inputType: "text",
        sourceFileName: null,
        analysis: {
          ...quickScanAnalysis,
          whatItIs: "Fictional cobalt renewal scan",
          summary: "Fictional cobalt renewal scan for filter coverage.",
        },
        createdAt: "2026-11-30T12:00:00.000Z",
      },
      {
        id: 98002,
        inputText: "A separate fictional invoice notice.",
        inputType: "text",
        sourceFileName: null,
        analysis: { ...quickScanAnalysis, whatItIs: "Fictional invoice notice", summary: "A different sample." },
        createdAt: "2026-11-30T11:00:00.000Z",
      },
    ];
    await command("Fetch.enable", { patterns: [
      { urlPattern: "*/api/quick-scans*", requestStage: "Request" },
    ] });
    await go("/quick-scan", "Screenshot Intelligence");
    await waitFor(`!!document.querySelector('[data-testid="history-item-98001"]') && !!document.querySelector('[data-testid="history-item-98002"]')`,
      "seeded Quick Scan history");
    await evaluate(`(() => {
      const input = document.querySelector('[data-testid="input-search-saved-scans"]');
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      setValue.call(input, "cobalt");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await waitFor(`(() => {
      const visibleIds = Array.from(document.querySelectorAll('[data-testid^="history-item-"]'))
        .filter(element => element.getClientRects().length)
        .map(element => element.getAttribute("data-testid"));
      return visibleIds.length === 1 && visibleIds[0] === "history-item-98001";
    })()`,
      "filtered scan list");
    const visibleFilteredScans = await evaluate(`Array.from(document.querySelectorAll('[data-testid^="history-item-"]'))
      .filter(element => element.getClientRects().length)
      .map(element => element.getAttribute("data-testid"))`);
    assert.deepEqual(visibleFilteredScans, ["history-item-98001"]);
    const highlightedMatches = await evaluate(`Array.from(document.querySelectorAll('[data-testid="history-search-highlight-98001"]'))
      .map(element => element.innerText)`);
    assert.deepEqual(highlightedMatches, ["cobalt", "cobalt"],
      "Search terms should be highlighted in both the matching summary and source preview");
    assert.equal(await evaluate(`document.querySelector('[data-testid="history-source-preview-98001"]')?.innerText.includes("cobalt")`), true);
    const highlightColors = await evaluate(`(() => {
      const root = document.documentElement;
      const mark = document.querySelector('[data-testid="history-search-highlight-98001"]');
      const wasDark = root.classList.contains("dark");
      root.classList.remove("dark");
      const light = getComputedStyle(mark).backgroundColor;
      root.classList.add("dark");
      const dark = getComputedStyle(mark).backgroundColor;
      if (!wasDark) root.classList.remove("dark");
      return { light, dark };
    })()`);
    assert.notEqual(highlightColors.light, highlightColors.dark,
      "Match highlighting should remain visibly distinct in light and dark themes");
    assert.equal(await evaluate(`document.querySelector('[data-testid="input-search-saved-scans"]').value`), "cobalt");
    await click("history-item-98001");
    await waitFor(`!!document.querySelector('[data-testid="scan-result"]')`, "filtered saved scan reopened");
    assert.equal(await evaluate(`document.querySelector('[data-testid="text-what-it-is"]').innerText`), "Fictional cobalt renewal scan");
    assert.equal(await evaluate(`document.querySelector('[data-testid="input-search-saved-scans"]').value`), "cobalt",
      "Reopening a filtered scan must leave the active filter intact");
    await click("button-delete-scan-98001");
    await waitFor(`document.body.innerText.includes("Delete this saved scan?")`, "filtered scan delete confirmation");
    await click("button-confirm-delete-scan-98001");
    await waitFor(`!Array.from(document.querySelectorAll('[data-testid^="history-item-"]'))
      .some(element => element.getClientRects().length && element.getAttribute("data-testid") === "history-item-98001")
      && !document.querySelector('[data-testid="scan-result"]')`,
      "deleted filtered scan removed from the result and filtered history");
    await waitFor(`!!document.querySelector('[data-testid="text-no-scan-search-results"]')`, "empty state for active filter");
    assert.equal(await evaluate(`document.querySelector('[data-testid="input-search-saved-scans"]').value`), "cobalt");
    assert.equal(quickScanHistory.some(scan => scan.id === 98001), false, "Delete must remove the saved item from the filtered fixture");
    await command("Page.reload");
    await waitFor(`document.body.innerText.includes("Screenshot Intelligence")`, "Quick Scan after filtered deletion reload");
    await waitFor(`(() => {
      const visibleIds = Array.from(document.querySelectorAll('[data-testid^="history-item-"]'))
        .filter(element => element.getClientRects().length)
        .map(element => element.getAttribute("data-testid"));
      return visibleIds.length === 1 && visibleIds[0] === "history-item-98002";
    })()`,
      "deleted scan stays absent after reload");
    results.push("Signed-in saved-scan search highlights summary and source matches in both themes; filtered reopen, delete, and reload behavior still passes");
    await command("Fetch.disable");
    quickScanFixture = false;
  } else if (riskFiltersOnly) {
    assert.ok(riskFilterContract);
    await go(`/contract/${riskFilterContract.id}`, "Fictional Risk Filter Agreement");
    await waitFor(`!!document.querySelector('[data-testid="tab-risks"]')`, "risk filter assessment tab");
    await click("tab-risks");
    await waitFor(`document.querySelector('[data-testid="risk-filter-count"]')?.innerText === "Showing 3 of 3 risks"`,
      "all seeded risks in severity order");
    const initialOrder = await evaluate(`Array.from(document.querySelectorAll('[data-testid^="risk-flag-"]'))
      .map(element => element.innerText.match(/High|Medium|Low/)?.[0])`);
    assert.deepEqual(initialOrder, ["High", "Medium", "Low"], "Severity sorting should remain unchanged");

    await evaluate(`(() => {
      const input = document.querySelector('[data-testid="input-search-risk-flags"]');
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      setValue.call(input, "90 days");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await waitFor(`document.querySelector('[data-testid="risk-filter-count"]')?.innerText === "Showing 1 of 3 risks"`,
      "keyword search across risk evidence");
    assert.equal(await evaluate(`document.querySelector('[data-testid="risk-flag-0"]')?.innerText.includes("Long cancellation notice")`), true);
    assert.equal(await evaluate(`!!document.querySelector('[data-testid="risk-flag-1"]')`), false);
    results.push("Risk keyword search matches clause evidence and keeps severity ordering");

    await click("button-clear-risk-filters");
    await waitFor(`document.querySelector('[data-testid="risk-filter-count"]')?.innerText === "Showing 3 of 3 risks"`,
      "cleared risk keyword search");
    await click("select-risk-severity");
    await click("option-risk-severity-high");
    await waitFor(`document.querySelector('[data-testid="risk-filter-count"]')?.innerText === "Showing 1 of 3 risks"`,
      "High severity filter");
    assert.equal(await evaluate(`document.querySelector('[data-testid="risk-flag-0"]')?.innerText.includes("Unrestricted price increases")`), true);

    await evaluate(`(() => {
      const input = document.querySelector('[data-testid="input-search-risk-flags"]');
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      setValue.call(input, "customer");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await waitFor(`document.querySelector('[data-testid="risk-filter-count"]')?.innerText === "Showing 0 of 3 risks"`,
      "combined keyword and severity filters");
    assert.equal(await evaluate(`!!document.querySelector('[data-testid="risk-filter-empty"]')`), true);

    await click("button-clear-risk-filters");
    await waitFor(`document.querySelector('[data-testid="risk-filter-count"]')?.innerText === "Showing 3 of 3 risks"`,
      "all risk filters reset");
    await click("select-risk-severity");
    await click("option-risk-severity-medium");
    await waitFor(`document.querySelector('[data-testid="risk-filter-count"]')?.innerText === "Showing 1 of 3 risks"`,
      "Medium severity filter");
    assert.equal(await evaluate(`document.querySelector('[data-testid="risk-flag-0"]')?.innerText.includes("Long cancellation notice")`), true);
    await click("button-clear-risk-filters");
    await click("select-risk-severity");
    await click("option-risk-severity-low");
    await waitFor(`document.querySelector('[data-testid="risk-filter-count"]')?.innerText === "Showing 1 of 3 risks"`,
      "Low severity filter");
    assert.equal(await evaluate(`document.querySelector('[data-testid="risk-flag-0"]')?.innerText.includes("Data return period")`), true);
    await screenshot("risk-filters");
    results.push("Risk severity filter supports High, Medium, and Low; combined filters show an accessible empty state and can be cleared");
  } else {
  await go(`/contract/${valid.id}`, "Fictional Acceptance Agreement");
  await waitFor(`!!document.querySelector('[data-testid="tab-risks"]')`, "completed assessment tabs");
  await click("tab-terms");
  await waitFor(`document.body.innerText.includes("90 days notice")`, "saved key terms");
  await click("tab-risks");
  await waitFor(`document.body.innerText.includes("Unrestricted price increases")`, "grounded risk");
  await screenshot("desktop-risk");
  results.push("Saved contract reopens with populated terms and source-grounded risks");

  const pdf = await evaluate(`(async () => {
    const r = await fetch('/api/contracts/${valid.id}/export/pdf');
    if (!r.ok) throw Error('PDF export failed');
    const bytes = new Uint8Array(await r.arrayBuffer());
    let binary = ''; for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  })()`);
  await writeFile(`${output}/fictional-contract.pdf`, Buffer.from(pdf, "base64"));
  results.push("Authenticated PDF download");

  await go(`/contract/${invalid.id}`, "Analysis incomplete");
  assert.equal(await evaluate(`!!document.querySelector('[data-testid="panel-analysis-error"]')`), true);
  assert.equal(await evaluate(`!!document.querySelector('[data-testid="tab-risks"]')`), false);
  await screenshot("incomplete-assessment");
  results.push("Legacy incomplete assessment is visibly blocked, without reassuring risk tabs");

  await go("/settings", "Your usage");
  assert.equal(await evaluate(`!!document.querySelector('[data-testid="card-email-config"]')`), false);
  const toggle = await evaluate(`Array.from(document.querySelectorAll('[role="switch"]')).find(e => e.getClientRects().length)?.outerHTML`);
  assert.ok(toggle, "Notification preference switch must exist");
  await evaluate(`Array.from(document.querySelectorAll('[role="switch"]')).find(e => e.getClientRects().length).click()`);
  await waitFor(`Array.from(document.querySelectorAll('[role="switch"]')).find(e => e.getClientRects().length)?.getAttribute('aria-checked') === 'false'`, "persisted preference");
  await go("/settings", "Your usage");
  await waitFor(`Array.from(document.querySelectorAll('[role="switch"]')).find(e => e.getClientRects().length)?.getAttribute('aria-checked') === 'false'`, "preference after reload");
  await screenshot("settings");
  results.push("Notification setting persists after a full reload; ordinary users cannot see SMTP credentials");
  assert.equal(await evaluate(`!!document.querySelector('a[href="/templates"]')`), false, "Unavailable templates are not advertised in desktop navigation");
  await command("Fetch.enable", { patterns: [
    { urlPattern: "*/api/account/settings", requestStage: "Request" },
    { urlPattern: "*/api/admin/email-config", requestStage: "Request" },
    { urlPattern: "*/api/templates", requestStage: "Request" },
    { urlPattern: "*/api/screenshot-intelligence", requestStage: "Request" },
    { urlPattern: "*/api/quick-scans*", requestStage: "Request" },
  ] });
  settingsRoleFixture = true;
  await go("/settings", "Email Configuration");
  await waitFor(`!!document.querySelector('[data-testid="input-smtp-host"]')`, "administrator setup form");
  await waitFor(`!document.querySelector('[data-testid="input-smtp-host"]').disabled`, "administrator settings loaded");
  assert.equal(await evaluate(`document.querySelector('[data-testid="input-smtp-user"]').value`), "");
  assert.equal(await evaluate(`document.querySelector('[data-testid="input-smtp-pass"]').value`), "");
  await screenshot("admin-settings-fixture");
  results.push("Administrator UI fixture exposes setup for later configuration without returning credentials");
  settingsRoleFixture = false;
  emptyTemplatesFixture = true;
  await go("/templates", "No templates available");
  assert.equal(await evaluate(`document.body.innerText.includes("Analyze your own document")`), true);
  await screenshot("unavailable-templates-fixture");
  emptyTemplatesFixture = false;
  results.push("Unavailable template UI fixture explains availability and provides a useful exit");

  quickScanFixture = true;
  await go("/quick-scan", "Screenshot Intelligence");
  await evaluate(`(() => {
    const textarea = document.querySelector('[data-testid="input-paste-text"]');
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
    setValue.call(textarea, ${JSON.stringify(quickScanSource)});
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  assert.equal(await evaluate(`document.querySelector('[data-testid="input-paste-text"]').value`), quickScanSource, "Browser fixture must enter the fictional source");
  await click("button-analyze");
  await waitFor(`Array.from(document.querySelectorAll('[role="alert"]')).some(e => e.innerText.includes("fictional scan service is unavailable"))`, "recoverable Quick Scan error");
  assert.equal(await evaluate(`document.querySelector('[data-testid="input-paste-text"]').value`), quickScanSource, "Failed scans must preserve the pasted source");
  await evaluate(`Array.from(document.querySelectorAll('[role="alert"] button')).find(button => button.innerText.includes("Retry request"))?.click()`);
  await waitFor(`!!document.querySelector('[data-testid="scan-result"]')`, "completed Quick Scan result");
  assert.equal(await evaluate(`document.querySelector('[data-testid="text-what-it-is"]').innerText`), quickScanAnalysis.whatItIs);
  assert.equal(await evaluate(`document.querySelector('[data-testid="input-paste-text"]').value`), "", "Successful scans clear the input after saving the result");
  assert.equal(quickScanHistory.length, 1);
  await command("Page.reload");
  await waitFor(`document.readyState === "complete" && !document.querySelector('[data-testid="scan-result"]')`, "Quick Scan page reset after text scan reload");
  await waitFor(`!!document.querySelector('[data-testid="history-item-98001"]')`, "saved Quick Scan after reload");
  await click("history-item-98001");
  await waitFor(`!!document.querySelector('[data-testid="scan-result"]')`, "reopened Quick Scan result");
  await evaluate(`document.querySelector('[data-testid="button-toggle-scan-source"]').click()`);
  await waitFor(`!!document.querySelector('[data-testid="text-scan-source"]')`, "reopened Quick Scan source");
  assert.equal(await evaluate(`document.querySelector('[data-testid="text-scan-source"]').innerText`), quickScanSource);
  assert.equal(await evaluate(`document.querySelector('[data-testid="text-what-it-is"]').innerText`), quickScanAnalysis.whatItIs);
  await evaluate(`(() => {
    const original = URL.createObjectURL.bind(URL);
    window.__quickScanExportBlob = null;
    URL.createObjectURL = (blob) => { window.__quickScanExportBlob = blob; return original(blob); };
  })()`);
  await click("button-download-scan-98001");
  await waitFor(`!!window.__quickScanExportBlob`, "saved Quick Scan download");
  const downloadedScan = await evaluate(`window.__quickScanExportBlob.text()`);
  assert.ok(downloadedScan.includes(quickScanSource), "Download must include the original source");
  assert.ok(downloadedScan.includes("Risk level: Caution"), "Download must include the risk level");
  assert.ok(downloadedScan.includes(quickScanAnalysis.whatItIs), "Download must include the assessment");
  assert.ok(downloadedScan.includes("Renewal deadline"), "Download must include flags");
  results.push("Saved Quick Scan can be downloaded with its original source, assessment, risk level, and flags");
  results.push("Quick Scan failure preserves source and retries; completed result and original source reopen from history after reload");
  await waitFor(`!document.querySelector('[data-testid="button-delete-scan-98001"]').disabled`, "Quick Scan download completion");

  const uploadedQuickScans = [
    {
      id: 98003,
      filename: "fictional-renewal.pdf",
      mimeType: "application/pdf",
      inputType: "file",
      source: "Fictional PDF: A renewal notice says cancel by June 30.",
      tab: "tab-upload",
      input: "input-file-upload",
      selected: "text-selected-file",
    },
    {
      id: 98004,
      filename: "fictional-renewal.docx",
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      inputType: "file",
      source: "Fictional DOCX: Written notice is required before renewal.",
      tab: "tab-upload",
      input: "input-file-upload",
      selected: "text-selected-file",
    },
    {
      id: 98005,
      filename: "fictional-renewal.jpg",
      mimeType: "image/jpeg",
      inputType: "image",
      source: "Fictional photo: Cancel by June 30 to avoid renewal.",
      tab: "tab-camera",
      input: "input-camera-capture",
      selected: "text-camera-file",
    },
  ];
  for (const [index, scan] of uploadedQuickScans.entries()) {
    await click(scan.tab);
    await waitFor(`!!document.querySelector('[data-testid="${scan.input}"]')`, `${scan.filename} input`);
    await evaluate(`(() => {
      const input = document.querySelector('[data-testid="${scan.input}"]');
      const file = new File([new Uint8Array([37, 80, 68, 70])], ${JSON.stringify(scan.filename)}, { type: ${JSON.stringify(scan.mimeType)} });
      const transfer = new DataTransfer();
      transfer.items.add(file);
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await waitFor(`document.querySelector('[data-testid="${scan.selected}"]')?.innerText === ${JSON.stringify(scan.filename)}`, `${scan.filename} selection`);
    quickScanFileFixture = {
      id: scan.id,
      inputText: scan.source,
      inputType: scan.inputType,
      sourceFileName: scan.filename,
      analysis: quickScanAnalysis,
      createdAt: `2026-11-30T12:0${index}:00.000Z`,
    };
    quickScanFileAttempt = 0;
    await click("button-analyze");
    await waitFor(`Array.from(document.querySelectorAll('[role="alert"]')).some(e => e.innerText.includes("selected file is preserved"))`, `${scan.filename} recoverable extraction error`);
    assert.equal(await evaluate(`document.querySelector('[data-testid="${scan.selected}"]')?.innerText`), scan.filename, "A failed upload must retain the selected file");
    assert.equal(await evaluate(`Array.from(document.querySelectorAll('[role="alert"] button')).some(button => button.innerText.includes("Retry request"))`), true, "A failed upload must offer a clear retry");
    await evaluate(`Array.from(document.querySelectorAll('[role="alert"] button')).find(button => button.innerText.includes("Retry request"))?.click()`);
    await waitFor(`!!document.querySelector('[data-testid="scan-result"]')`, `${scan.filename} retry result`);
    assert.equal(await evaluate(`document.querySelector('[data-testid="text-what-it-is"]').innerText`), quickScanAnalysis.whatItIs);
    assert.equal(await evaluate(`document.querySelector('[data-testid="${scan.selected}"]')`), null, "A successful scan clears the selected file");
    quickScanFileFixture = null;
  }

  await command("Page.reload");
  await waitFor(`document.readyState === "complete" && !document.querySelector('[data-testid="scan-result"]')`, "Quick Scan page reset after reload");
  for (const scan of uploadedQuickScans) {
    await waitFor(`!!document.querySelector('[data-testid="history-item-${scan.id}"]')`, `${scan.filename} in history after reload`);
    await click(`history-item-${scan.id}`);
    await waitFor(`!!document.querySelector('[data-testid="scan-result"]')`, `${scan.filename} reopened from history`);
    assert.ok(await evaluate(`document.querySelector('[data-testid="button-toggle-scan-source"]')?.innerText.includes(${JSON.stringify(scan.filename)})`), "The original filename must reopen with its assessment");
    if (!(await evaluate(`!!document.querySelector('[data-testid="text-scan-source"]')`))) {
      await click("button-toggle-scan-source");
    }
    assert.equal(await evaluate(`document.querySelector('[data-testid="text-scan-source"]')?.innerText`), scan.source, "The extracted source must reopen unchanged");
    assert.equal(await evaluate(`document.querySelector('[data-testid="text-what-it-is"]')?.innerText`), quickScanAnalysis.whatItIs, "The saved assessment must reopen unchanged");
  }
  results.push("PDF, DOCX, and photo scans preserve the selected file on failure, retry, and reopen the extracted source and assessment after reload");

  await click("button-delete-scan-98001");
  await waitFor(`document.body.innerText.includes("Delete this saved scan?")`, "Quick Scan delete confirmation");
  assert.equal(await evaluate(`document.body.innerText.includes("permanently removes the assessment and its original source text")`), true);
  await evaluate(`Array.from(document.querySelectorAll("button")).find(button => button.innerText.includes("Keep scan"))?.click()`);
  assert.equal(await evaluate(`!!document.querySelector('[data-testid="history-item-98001"]')`), true, "Cancelling deletion must preserve the scan");
  assert.equal(await evaluate(`!!document.querySelector('[data-testid="scan-result"]')`), true, "Cancelling deletion must preserve the open result");
  await evaluate(`document.querySelector('[data-testid="button-delete-scan-98001"]').click()`);
  await waitFor(`!!document.querySelector('[data-testid="button-confirm-delete-scan-98001"]')`, "delete confirmation action");
  await evaluate(`document.querySelector('[data-testid="button-confirm-delete-scan-98001"]').click()`);
  await waitFor(`!document.querySelector('[data-testid="history-item-98001"]') && !document.querySelector('[data-testid="scan-result"]')`, "deleted Quick Scan removal");
  assert.equal(quickScanHistory.some(scan => scan.id === 98001), false);
  await command("Page.reload");
  await waitFor(`document.body.innerText.includes("Screenshot Intelligence")`, "Quick Scan page after deletion reload");
  await delay(300);
  assert.equal(await evaluate(`!!document.querySelector('[data-testid="history-item-98001"]')`), false, "Deleted scan must stay absent after reload");
  const retryAfterDelete = await evaluate(`(async () => (await fetch('/api/quick-scans/98001/retry', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status)()`);
  assert.equal(retryAfterDelete, 404, "Deleted scans cannot be retried");
  results.push("Quick Scan deletion requires confirmation, can be cancelled, removes the selected result, and blocks future retries");

  await command("Fetch.disable");
  quickScanFixture = false;

  await command("Fetch.enable", { patterns: [
    { urlPattern: "*/api/negotiation-coach/sessions", requestStage: "Request" },
  ] });
  coachHistoryFixture = true;
  await go("/negotiation-coach", "Negotiation Coach");
  await waitFor(`!!document.querySelector('[data-testid="coach-session-98002"]')`, "saved Coach draft history");
  assert.equal(await evaluate(`document.querySelector('[data-testid="coach-session-98002"]').innerText.includes("Fictional counterparty rejected the proposed price cap.")`), true);
  await evaluate(`document.querySelector('[data-testid="button-open-coach-session-98002"]').click()`);
  await waitFor(`!!document.querySelector('[data-testid="negotiation-result"]')`, "reopened Coach strategy and replies");
  const reopenedDraft = await evaluate(`document.querySelector('[data-testid="negotiation-result"]').innerText`);
  assert.ok(reopenedDraft.includes(coachSavedDraft.aiStrategy));
  assert.ok(reopenedDraft.includes(coachSavedDraft.draftReplies[2].message));
  assert.equal(await evaluate(`document.querySelector('[data-testid="input-counterparty-message"]').value`), coachSavedDraft.counterpartyMessage);
  results.push("Saved Coach draft reopens its strategy, replies, and original message after loading history");
  await command("Fetch.disable");
  coachHistoryFixture = false;

  for (const [path, heading] of [
    ["/dashboard", "Command Center"], ["/history", "Fictional Acceptance Agreement"],
    ["/quick-scan", "Screenshot"], ["/advocate", "Advocate"],
    ["/negotiation-coach", "Negotiation Coach"], ["/emergency", "Emergency"],
    ["/signed-contracts", "No Signed Contracts Yet"], ["/recurring-obligations", "Recurring"],
    ["/notifications", "Notifications"], ["/weekly-digest", "Weekly"],
    ["/templates", "Template Library"], [`/compare/${valid.id}`, "Compare Contracts"],
  ]) {
    await go(path, heading);
    results.push(`Signed-in page loads: ${path.split("/")[1]}`);
  }
  await go("/weekly-digest", "What monitoring covers");
  assert.equal(await evaluate(`/No signed contracts are being monitored/.test(document.body.innerText)`), true);
  assert.equal(await evaluate(`/Contract assessment score unavailable/.test(document.body.innerText)`), true);
  assert.equal(await evaluate(`/All your obligations are on track|Your obligations are well managed/.test(document.body.innerText)`), false);
  await screenshot("desktop-digest");
  results.push("Digest shows missing coverage and unavailable score without blanket reassurance");
  await command("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await go("/weekly-digest", "What monitoring covers");
  assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth + 2`), true, "Mobile digest must not overflow horizontally");
  await screenshot("mobile-digest");
  await go("/dashboard", "What monitoring covers");
  await click("mobile-nav-more");
  await waitFor(`!!document.querySelector('[role="menu"]')`, "mobile more menu");
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('[role="menu"] a')).some(a => a.getAttribute('href') === '/templates')`), false);
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  results.push("Desktop and mobile navigation omit unavailable template links");
  await screenshot("mobile-dashboard");
  assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth + 2`), true, "Mobile document must not overflow horizontally");
  assert.equal(await evaluate(`/not legal advice/i.test(document.body.innerText)`), true, "Mobile legal disclaimer remains visible");
  results.push("Mobile layout and legal disclaimer");
  }
  assert.deepEqual(browserErrors, [], "No uncaught browser exceptions");
  await writeFile(resultPath, JSON.stringify({ passed: results, browserErrors }, null, 2));
  console.log(JSON.stringify({ passed: results, browserErrors }, null, 2));
} catch (error) {
  if (socket?.readyState === WebSocket.OPEN) {
    await screenshot("failure").catch(() => {});
    console.error("Visible page excerpt:", await evaluate("document.body?.innerText.slice(-2500)").catch(() => "Unavailable"));
  }
  await writeFile(resultPath, JSON.stringify({ passed: results, failure: String(error), browserErrors }, null, 2)).catch(() => {});
  throw error;
} finally {
  socket?.close();
  browser?.kill("SIGTERM");
  if (profile) await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  await storage.deleteAllUserData(id);
  await db.delete(sessions).where(sql`${sessions.sess}->>'userId' = ${id}`);
  await db.delete(users).where(eq(users.id, id));
  await (db as any).$client.end();
}
