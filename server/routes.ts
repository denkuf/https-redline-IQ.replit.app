import type { Express, Request as ExpressRequest, Response } from "express";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "http";
import multer from "multer";
import session from "express-session";
import connectPg from "connect-pg-simple";
import { storage } from "./storage";
import { analyzeContract, analyzeContractChunked, explainClause, reanalyzeWithAnswers, compareContracts, generateClauseAnnotations, generateRedlines } from "./ai";
import { parseFile, parseFileWithQuality, generateContractName, UnreadableUploadError } from "./fileParser";
import { generatePdfExport, generateTextExport, generateNegotiationPackPdf, generateRedlineDocx, generateFinalRedlineDocx, generateQuickScanTextExport, generateQuickScanHistoryTextExport } from "./export";
import {
  registerAuthRoutes,
  isAuthenticated,
  setupAuth,
  getSession as getAuthSession,
} from "./replit_integrations/auth";
import { getSmtpConfig, removeSavedSmtpCredentials, saveSmtpConfig } from "./config";
import { sendEmail, isEmailConfigured } from "./email";
import { isValidSmtpHostname, resolvePublicSmtpDestination, SmtpDnsTimeoutError } from "./smtpDestination";
import { isAdminUser, requireAdmin } from "./admin";
import {
  finishTestEmailAttempt,
  getActiveTestEmailCooldownSeconds,
  getTestEmailRetryAfterSeconds,
  reserveTestEmailAttempt,
} from "./testEmailCooldown";
import { z } from "zod";
import { users } from "@shared/models/auth";
import { screenshotResultSchema } from "@shared/aiResults";
import { MAX_UPLOAD_FILE_SIZE_BYTES } from "@shared/uploadLimits";
import { advanceRecurringDate } from "@shared/recurringDates";
import { AggregateLimitedMemoryStorage, UploadRequestTooLargeError } from "./uploadStorage";
import { createUploadAdmissionMiddleware, UploadAdmission } from "./uploadAdmission";
import type { AnalysisResult, IndustryMode, Redline, RiskPreferences, ReviewContext } from "@shared/schema";
import type { Contract } from "@shared/schema";
import { isAssessmentComplete, assessedRiskScore } from "@shared/assessment";
import { getMonitoringCoverage, extractSignedObligations } from "./monitoring";
import { aiReplay, rememberCreatedRecord } from "./aiReplay";
import { IncompleteRedlinesError, RedlineSourceTooLargeError } from "./redline-validation";
import { effectiveReplacementText, findRedlineConflicts, unresolvedRedlinePlaceholders } from "@shared/redlineSafety";
import { db } from "./db";
import { and, eq, or, ne, lt, isNull, inArray, sql } from "drizzle-orm";
import { quickScans, advocateMessages, userSettings, notifications, insertRecurringObligationSchema, contracts as contractRecords, reviewContextSchema } from "@shared/schema";
import {
  contractBaseName,
  contractExportFilename,
  contractExportTitle,
  contractVersionNumber,
  MAX_CONTRACT_NAME_LENGTH,
  sanitizeContractName,
} from "@shared/contractNaming";

// These routes use named parameters, not Express 5 wildcard parameter arrays.
type Request = ExpressRequest<Record<string, string>>;

const upload = multer({
  storage: new AggregateLimitedMemoryStorage(),
  limits: { fileSize: MAX_UPLOAD_FILE_SIZE_BYTES, files: 5, fields: 20, fieldSize: 64 * 1024 },
});
const uploadAdmission = new UploadAdmission();
const admitUpload = createUploadAdmissionMiddleware(uploadAdmission);

function handleUploadError(error: unknown, res: Response, next: (error?: unknown) => void) {
  if (error instanceof UploadRequestTooLargeError) {
    return res.status(error.status).json({ message: error.message });
  }
  if (error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE") {
    return res.status(413).json({
      message: `Each file must be no larger than ${MAX_UPLOAD_FILE_SIZE_BYTES / (1024 * 1024)} MB.`,
    });
  }
  next(error);
}

function respondToUnreadableUpload(error: unknown, res: Response): boolean {
  if (!(error instanceof UnreadableUploadError)) return false;
  res.status(422).json({ code: error.code, message: error.message });
  return true;
}

function withUploadErrorHandling(parser: ReturnType<typeof upload.fields>) {
  return (req: Request, res: Response, next: (error?: unknown) => void) => {
    admitUpload(req, res, () => {
      parser(req, res, (error) => handleUploadError(error, res, next));
    });
  };
}

/** Convert a caught analysis error into a short, user-readable reason string. */
function getErrorReason(error: unknown): string {
  if (error instanceof Error) {
    const msg = error.message.toLowerCase();
    if (msg.includes("incomplete") || msg.includes("zod") || msg.includes("validation")) {
      return "Analysis incomplete—no assessment available. The AI response was missing required findings. Please retry.";
    }
    if (msg.includes("timeout") || msg.includes("timed out")) {
      return "Analysis timed out — the contract may be too long. Try again or split it into sections.";
    }
    if (msg.includes("rate limit") || msg.includes("429")) {
      return "AI service is busy right now. Please try again in a minute.";
    }
    if (msg.includes("context length") || msg.includes("token") || msg.includes("maximum")) {
      return "Contract is too long to analyse in one pass. Try uploading a shorter section.";
    }
    if (msg.includes("network") || msg.includes("fetch") || msg.includes("econnrefused")) {
      return "Could not reach the AI service. Check your connection and try again.";
    }
    if (msg.includes("invalid json") || msg.includes("parse") || msg.includes("unexpected token")) {
      return "The AI returned an unexpected response. Please try again.";
    }
  }
  return "Something went wrong during analysis. Please try again.";
}

function normalizeReviewContext(additionalContext: unknown, situation: unknown): ReviewContext | undefined {
  const source = situation && typeof situation === "object" && !Array.isArray(situation)
    ? situation as Record<string, unknown>
    : {};
  const cleanValue = (value: unknown) => typeof value === "string" ? value.trim() || undefined : undefined;
  const candidate = {
    additionalContext: cleanValue(additionalContext),
    situation: {
      role: cleanValue(source.role),
      leverage: cleanValue(source.leverage),
      concern: cleanValue(source.concern),
    },
  };
  const parsed = reviewContextSchema.safeParse(candidate);
  if (!parsed.success) return undefined;
  const result = parsed.data;
  return result.additionalContext || result.situation?.role || result.situation?.leverage || result.situation?.concern
    ? result
    : undefined;
}

function contextOnlyAnalysis(reviewContext: ReviewContext): AnalysisResult {
  return {
    summary: { whatItIs: "", partiesInvolved: [], userObligations: [], otherPartyObligations: [] },
    keyTerms: [],
    riskFlags: [],
    reviewContext,
  };
}

function retainReviewContext(result: AnalysisResult, reviewContext?: ReviewContext): AnalysisResult {
  return reviewContext ? { ...result, reviewContext } : result;
}

/** Interactive helpers should report retryable AI errors without contract-specific wording. */
function getInteractiveAIErrorReason(error: unknown): string {
  if (error instanceof z.ZodError) {
    return "The AI response was incomplete or invalid. Your input is still here. Please retry.";
  }
  if (error instanceof Error) {
    const msg = error.message.toLowerCase();
    const status = (error as Error & { status?: unknown }).status;
    if (status === 429 || msg.includes("rate limit") || msg.includes("429")) {
      return "The AI service is busy. Your input is still here. Please retry in a minute.";
    }
    if (msg.includes("timeout") || msg.includes("timed out")) {
      return "The AI service timed out. Your input is still here. Please retry.";
    }
    if (status === 408 || status === 504) {
      return "The AI service timed out. Your input is still here. Please retry.";
    }
    if (msg.includes("incomplete") || msg.includes("truncated") || msg.includes("invalid json")
      || msg.includes("unexpected token") || msg.includes("unexpected end") || msg.includes("unterminated")) {
      return "The AI response was incomplete or invalid. Your input is still here. Please retry.";
    }
    if (status === 500 || status === 502 || status === 503) {
      return "The AI service is temporarily unavailable. Your input is still here. Please retry in a moment.";
    }
  }
  return "The AI service could not complete this request. Your input is still here. Please retry.";
}

const uploadMulti = withUploadErrorHandling(upload.fields([
  { name: "files", maxCount: 5 },
  { name: "file", maxCount: 1 },
]));

function setRetryAfter(res: Response, retryAfterSeconds: number) {
  const boundedRetryAfter = Math.max(1, Math.ceil(retryAfterSeconds));
  res.setHeader("Retry-After", String(boundedRetryAfter));
  return boundedRetryAfter;
}

// Helper to get userId from authenticated session
function getUserId(req: ExpressRequest): string {
  const userId = getAuthSession(req)?.userId;
  if (!userId) {
    throw new Error("Authenticated request is missing a user identity");
  }
  return userId;
}

async function claimAnalysis(id: number, userId: string): Promise<boolean> {
  const claimed = await db.update(contractRecords)
    .set({ status: "analyzing", analysisStartedAt: new Date(), errorReason: null })
    .where(and(eq(contractRecords.id, id), eq(contractRecords.userId, userId), or(
      ne(contractRecords.status, "analyzing"), isNull(contractRecords.analysisStartedAt),
      lt(contractRecords.analysisStartedAt, new Date(Date.now() - 180000)),
    ))).returning({ id: contractRecords.id });
  return claimed.length > 0;
}

function parseOptionalContractName(value: unknown): { name?: string; error?: string } {
  if (value === undefined || (typeof value === "string" && !value.trim())) return {};
  const parsed = z.string().trim().min(1).max(MAX_CONTRACT_NAME_LENGTH).safeParse(value);
  if (!parsed.success) return { error: `Contract name must be 1–${MAX_CONTRACT_NAME_LENGTH} characters.` };
  const name = sanitizeContractName(parsed.data);
  return name ? { name } : { error: "Enter a contract name with at least one letter or number." };
}

function getContractVersionFamily(contracts: Contract[], contractId: number): Contract[] {
  const byId = new Map(contracts.map(contract => [contract.id, contract]));
  const rootIdFor = (id: number) => {
    let current = byId.get(id);
    const visited = new Set<number>();
    while (current?.parentContractId && byId.has(current.parentContractId) && !visited.has(current.id)) {
      visited.add(current.id);
      current = byId.get(current.parentContractId);
    }
    return current?.id ?? id;
  };
  const rootId = rootIdFor(contractId);
  return contracts
    .filter(contract => rootIdFor(contract.id) === rootId)
    .sort((a, b) => contractVersionNumber(a.version) - contractVersionNumber(b.version));
}

export async function registerRoutes(
  httpServer: Server,
  app: Express
): Promise<Server> {
  
  // Setup session middleware BEFORE auth routes
  const sessionTtl = 7 * 24 * 60 * 60 * 1000; // 1 week
  const pgStore = connectPg(session);
  const sessionStore = new pgStore({
    conString: process.env.DATABASE_URL,
    createTableIfMissing: true,
    ttl: sessionTtl,
    tableName: "sessions",
  });
  
  app.set("trust proxy", 1);
  app.use(session({
    secret: process.env.SESSION_SECRET!,
    store: sessionStore,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      maxAge: sessionTtl,
    },
  }));

  // Add Replit OIDC on top of the existing session middleware.
  await setupAuth(app, { sessionAlreadyConfigured: true });

  // Register auth routes (login, register, logout, user)
  registerAuthRoutes(app);
  app.use(aiReplay);

  // Never export an unassessed result as a completed review.
  app.use("/api/contracts/:id/export", isAuthenticated, async (req, res, next) => {
    try {
      const contract = await storage.getContract(Number(req.params.id), getUserId(req));
      if (!contract) return res.status(404).json({ message: "Contract not found" });
      if (contract.status !== "completed" || !isAssessmentComplete(contract.analysis, contract.extractedText)) {
        return res.status(409).json({
          code: "ASSESSMENT_INCOMPLETE",
          message: "Analysis incomplete—no assessment available. Retry analysis before exporting.",
        });
      }
      next();
    } catch (error) { next(error); }
  });
  
  // Get all contracts (requires auth)
  app.get("/api/contracts", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      const contracts = await storage.getAllContracts(userId);
      res.json(contracts);
    } catch (error) {
      console.error("Error fetching contracts:", error);
      res.status(500).json({ message: "Failed to fetch contracts" });
    }
  });

  // Get single contract (requires auth)
  app.get("/api/contracts/:id", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const id = parseInt(req.params.id);
      const userId = getUserId(req);
      const contract = await storage.getContract(id, userId);
      if (!contract) {
        return res.status(404).json({ message: "Contract not found" });
      }
      res.json(contract);
    } catch (error) {
      console.error("Error fetching contract:", error);
      res.status(500).json({ message: "Failed to fetch contract" });
    }
  });

  app.patch("/api/contracts/:id/name", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ message: "Invalid contract ID." });
      const parsed = z.object({
        name: z.string().trim().min(1).max(MAX_CONTRACT_NAME_LENGTH),
      }).safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ message: `Contract name must be 1–${MAX_CONTRACT_NAME_LENGTH} characters.` });
      const name = sanitizeContractName(parsed.data.name);
      if (!name) return res.status(400).json({ message: "Enter a contract name with at least one letter or number." });
      const userId = getUserId(req);
      const family = getContractVersionFamily(await storage.getAllContracts(userId), id);
      if (family.length === 0) return res.status(404).json({ message: "Contract not found." });
      const updated = await db.update(contractRecords)
        .set({ name })
        .where(and(
          eq(contractRecords.userId, userId),
          inArray(contractRecords.id, family.map(version => version.id)),
        ))
        .returning();
      const contract = updated.find(version => version.id === id);
      if (!contract) return res.status(404).json({ message: "Contract not found." });
      res.json(contract);
    } catch (error) {
      console.error("Contract name update error:", error);
      res.status(500).json({ message: "Failed to update contract name." });
    }
  });

  // Upload file(s) and create contract (requires auth) — supports up to 5 files
  app.post("/api/contracts/upload", isAuthenticated, uploadMulti, async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      const requestedName = parseOptionalContractName(req.body.name);
      if (requestedName.error) return res.status(400).json({ message: requestedName.error });
      const industryMode = (req.body.industryMode || "general") as IndustryMode;
      const riskPreferences = req.body.riskPreferences ? JSON.parse(req.body.riskPreferences) : undefined;
      const userContext = req.body.context ? String(req.body.context).trim() : undefined;
      const jurisdiction = req.body.jurisdiction ? String(req.body.jurisdiction).trim() : undefined;
      let situation: { role?: string; leverage?: string; concern?: string } | undefined;
      try { situation = req.body.situation ? JSON.parse(req.body.situation) : undefined; } catch { situation = undefined; }
      const reviewContext = normalizeReviewContext(userContext, situation);

      // Collect all uploaded files (multi-file "files" field + legacy single "file" field)
      const fileFields = req.files as Record<string, Express.Multer.File[]> | undefined;
      const multiFiles = fileFields?.files || [];
      const legacyFile = fileFields?.file?.[0];
      const allFiles = multiFiles.length > 0 ? multiFiles : legacyFile ? [legacyFile] : [];

      if (allFiles.length === 0) {
        return res.status(400).json({ message: "No file uploaded" });
      }

      // Parse each file and concatenate text with section headers
      let combinedText = "";
      let anyLowQuality = false;
      const primaryFilename = allFiles[0].originalname;

      for (const f of allFiles) {
        const { text, lowQuality } = await parseFileWithQuality(f.buffer, f.mimetype, f.originalname);
        delete (f as any).buffer;
        if (lowQuality) anyLowQuality = true;
        combinedText += allFiles.length > 1
          ? `\n\n[FILE: ${f.originalname}]\n${text}`
          : text;
      }

      if (!combinedText.trim()) {
        return res.status(400).json({ message: "Could not extract text from the uploaded file(s)" });
      }

      const name = generateContractName(combinedText, primaryFilename, requestedName.name);

      // Build AI prompt context block
      const contextParts: string[] = [];
      if (userContext) contextParts.push(`[USER CONTEXT]\n${userContext}`);
      if (jurisdiction || situation) {
        const sitLines: string[] = [];
        if (jurisdiction) sitLines.push(`Jurisdiction: ${jurisdiction}`);
        if (situation?.role) sitLines.push(`Role: ${situation.role}`);
        if (situation?.leverage) sitLines.push(`Leverage: ${situation.leverage}`);
        if (situation?.concern) sitLines.push(`Top concern: ${situation.concern}`);
        contextParts.push(`[USER SITUATION]\n${sitLines.join("\n")}`);
      }
      contextParts.push(`[CONTRACT TEXT]\n${combinedText}`);
      const textForAnalysis = contextParts.join("\n\n");

      // Create contract record (persist riskPreferences so re-analysis can reuse them)
      const contract = await storage.createContract({
        name,
        extractedText: combinedText,
        originalFileName: primaryFilename,
        industryMode,
        jurisdiction: jurisdiction || null,
        riskPreferences: riskPreferences || null,
        analysis: reviewContext ? contextOnlyAnalysis(reviewContext) : null,
        status: "analyzing",
        userId,
      });

      await rememberCreatedRecord(req, contract);
      // Await completion so autoscaling cannot suspend processing after the response.
      await analyzeContractChunked(textForAnalysis, industryMode, riskPreferences)
        .then(async (result) => {
          await storage.updateContractAnalysis(contract.id, retainReviewContext(result, reviewContext), "completed");
          if ("contractType" in result && typeof result.contractType === "string") {
            await storage.updateContract(contract.id, userId, { type: result.contractType });
          }
        })
        .catch(async (error) => {
          console.error("Analysis failed:", error);
          const reason = getErrorReason(error);
          await storage.updateContract(contract.id, userId, { status: "error", errorReason: reason });
        });

      res.status(201).json({ ...await storage.getContract(contract.id, userId), lowQualityWarning: anyLowQuality });
    } catch (error) {
      if (respondToUnreadableUpload(error, res)) return;
      console.error("Upload error:", error);
      res.status(500).json({ message: "Failed to upload file" });
    }
  });

  // Create contract from pasted text (requires auth)
  app.post("/api/contracts", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      const { text, industryMode = "general", riskPreferences, context, jurisdiction, situation } = req.body;
      if (!text || typeof text !== "string") {
        return res.status(400).json({ message: "Contract text is required" });
      }
      const requestedName = parseOptionalContractName(req.body.name);
      if (requestedName.error) return res.status(400).json({ message: requestedName.error });

      const userContext = context && typeof context === "string" ? context.trim() : undefined;
      const jurisdictionStr = jurisdiction && typeof jurisdiction === "string" ? jurisdiction.trim() : undefined;
      const situationParsed = situation && typeof situation === "object" && !Array.isArray(situation)
        ? situation as { role?: string; leverage?: string; concern?: string }
        : undefined;
      const reviewContext = normalizeReviewContext(userContext, situationParsed);

      const name = generateContractName(text, undefined, requestedName.name);

      // Build AI prompt context block
      const contextParts: string[] = [];
      if (userContext) contextParts.push(`[USER CONTEXT]\n${userContext}`);
      if (jurisdictionStr || situationParsed) {
        const sitLines: string[] = [];
        if (jurisdictionStr) sitLines.push(`Jurisdiction: ${jurisdictionStr}`);
        if (situationParsed?.role) sitLines.push(`Role: ${situationParsed.role}`);
        if (situationParsed?.leverage) sitLines.push(`Leverage: ${situationParsed.leverage}`);
        if (situationParsed?.concern) sitLines.push(`Top concern: ${situationParsed.concern}`);
        contextParts.push(`[USER SITUATION]\n${sitLines.join("\n")}`);
      }
      contextParts.push(`[CONTRACT TEXT]\n${text}`);
      const textForAnalysis = contextParts.join("\n\n");

      const contract = await storage.createContract({
        name,
        extractedText: text,
        industryMode,
        jurisdiction: jurisdictionStr || null,
        riskPreferences: riskPreferences || null,
        analysis: reviewContext ? contextOnlyAnalysis(reviewContext) : null,
        status: "analyzing",
        userId,
      });

      await rememberCreatedRecord(req, contract);
      await analyzeContractChunked(textForAnalysis, industryMode as IndustryMode, riskPreferences)
        .then(async (result) => {
          await storage.updateContractAnalysis(contract.id, retainReviewContext(result, reviewContext), "completed");
          if (result.contractType) {
            await storage.updateContract(contract.id, userId, { type: result.contractType });
          }
        })
        .catch(async (error) => {
          console.error("Analysis failed:", error);
          const reason = getErrorReason(error);
          await storage.updateContract(contract.id, userId, { status: "error", errorReason: reason });
        });

      res.status(201).json(await storage.getContract(contract.id, userId));
    } catch (error) {
      console.error("Create error:", error);
      res.status(500).json({ message: "Failed to create contract" });
    }
  });

  // Refresh analysis on existing contract (same text, new AI run) — does NOT create a new record
  // Accepts optional overrides: context, jurisdiction, riskPreferences, situation
  // Falls back to stored values when overrides are not provided
  app.post("/api/contracts/:id/reanalyze", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const id = parseInt(req.params.id);
      const userId = getUserId(req);

      const contract = await storage.getContract(id, userId);
      if (!contract) {
        return res.status(404).json({ message: "Contract not found" });
      }
      if (!contract.extractedText) {
        return res.status(400).json({ message: "No contract text stored to re-analyse" });
      }

      // Merge: request body overrides take precedence over stored values
      const overrideContext = req.body?.context && typeof req.body.context === "string"
        ? req.body.context.trim() : undefined;
      const overrideJurisdiction = req.body?.jurisdiction && typeof req.body.jurisdiction === "string"
        ? req.body.jurisdiction.trim() : undefined;
      const overrideSituation = req.body?.situation && typeof req.body.situation === "object"
        ? req.body.situation as { role?: string; leverage?: string; concern?: string }
        : undefined;
      let overrideRiskPreferences: RiskPreferences | undefined;
      if (req.body?.riskPreferences) {
        try {
          overrideRiskPreferences = typeof req.body.riskPreferences === "string"
            ? JSON.parse(req.body.riskPreferences)
            : req.body.riskPreferences;
        } catch {
          return res.status(400).json({ message: "Invalid riskPreferences: must be a valid JSON object" });
        }
      }

      // Fall back to stored values
      const effectiveJurisdiction = overrideJurisdiction ?? (contract.jurisdiction || undefined);
      const effectiveRiskPreferences: RiskPreferences | undefined =
        overrideRiskPreferences ?? (contract.riskPreferences as RiskPreferences | null | undefined) ?? undefined;
      const industryMode = (contract.industryMode || "general") as IndustryMode;
      const savedReviewContext = contract.analysis?.reviewContext;
      const reviewContext = normalizeReviewContext(
        overrideContext ?? savedReviewContext?.additionalContext,
        overrideSituation ?? savedReviewContext?.situation
      );
      const effectiveSituation = reviewContext?.situation;

      // Persist any jurisdiction override back to the contract record
      if (overrideJurisdiction) {
        await storage.updateContract(id, userId, { jurisdiction: overrideJurisdiction });
      }

      // Set status to analyzing immediately so frontend can show loading state
      if (!await claimAnalysis(id, userId)) return res.status(409).json({ message: "This contract is already being analyzed. Wait for it to finish before retrying." });

      let analysisForReanalysis = contract.analysis;
      if (reviewContext) {
        analysisForReanalysis = contract.analysis
          ? { ...contract.analysis, reviewContext }
          : contextOnlyAnalysis(reviewContext);
        await storage.updateContract(id, userId, { analysis: analysisForReanalysis });
      }
      if (overrideRiskPreferences) {
        await storage.updateContract(id, userId, { riskPreferences: overrideRiskPreferences });
      }

      // Build context block matching the same format used at initial analysis
      const contextParts: string[] = [];
      if (reviewContext?.additionalContext) contextParts.push(`[USER CONTEXT]\n${reviewContext.additionalContext}`);
      if (effectiveJurisdiction || effectiveSituation) {
        const sitLines: string[] = [];
        if (effectiveJurisdiction) sitLines.push(`Jurisdiction: ${effectiveJurisdiction}`);
        if (effectiveSituation?.role) sitLines.push(`Role: ${effectiveSituation.role}`);
        if (effectiveSituation?.leverage) sitLines.push(`Leverage: ${effectiveSituation.leverage}`);
        if (effectiveSituation?.concern) sitLines.push(`Top concern: ${effectiveSituation.concern}`);
        contextParts.push(`[USER SITUATION]\n${sitLines.join("\n")}`);
      }
      contextParts.push(`[CONTRACT TEXT]\n${contract.extractedText}`);
      const textForAnalysis = contextParts.join("\n\n");

      // Clear any previous error reason when starting a fresh analysis
      await storage.updateContract(id, userId, { errorReason: null });

      await rememberCreatedRecord(req, contract);
      const pendingAnswers = analysisForReanalysis?.pendingClarificationAnswers;
      const analysisRun = pendingAnswers && Object.keys(pendingAnswers).length > 0
        ? reanalyzeWithAnswers(contract.extractedText, analysisForReanalysis!, pendingAnswers, {
            industryMode,
            jurisdiction: effectiveJurisdiction,
            riskPreferences: effectiveRiskPreferences,
            reviewContext,
          })
        : analyzeContractChunked(textForAnalysis, industryMode, effectiveRiskPreferences);
      await analysisRun
        .then(async (result) => {
          await storage.updateContractAnalysis(id, retainReviewContext(result, reviewContext), "completed");
          if ("contractType" in result && typeof result.contractType === "string") {
            await storage.updateContract(id, userId, { type: result.contractType });
          }
        })
        .catch(async (error) => {
          console.error("Re-analysis failed:", error);
          const reason = getErrorReason(error);
          await storage.updateContract(id, userId, { status: "error", errorReason: reason });
        });

      const updated = await storage.getContract(id, userId);
      res.json(updated);
    } catch (error) {
      console.error("Reanalyze error:", error);
      res.status(500).json({ message: "Failed to start re-analysis" });
    }
  });

  // Explain selected text (requires auth)
  app.post("/api/contracts/:id/explain", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const { text } = req.body;
      if (!text) {
        return res.status(400).json({ message: "Text selection is required" });
      }

      const explanation = await explainClause(text);
      res.json({ explanation });
    } catch (error) {
      console.error("Explain error:", error);
      res.status(500).json({ message: "Failed to explain text" });
    }
  });

  // Load per-redline decisions for a contract (requires auth)
  app.get("/api/contracts/:id/redline-statuses", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ message: "Invalid contract ID" });
      const userId = getUserId(req);
      const contract = await storage.getContract(id, userId);
      if (!contract) return res.status(404).json({ message: "Contract not found" });

      if (req.query.version !== undefined && req.query.version !== contract.redlineReviewVersion) {
        return res.status(409).json({ message: "These edits have changed. Reload the contract before reviewing them." });
      }
      const redlineIds = new Set((contract.analysis?.redlines || []).map(redline => redline.id));
      const statuses = Object.fromEntries(
        Object.entries(contract.redlineStatuses || {}).filter(([redlineId, status]) =>
          redlineIds.has(Number(redlineId)) && (status === "accepted" || status === "rejected")
        ),
      );
      res.json({ statuses, version: contract.redlineReviewVersion });
    } catch (error) {
      console.error("Redline status fetch error:", error);
      res.status(500).json({ message: "Failed to fetch redline decisions" });
    }
  });

  // Save one per-redline decision (requires auth)
  app.put("/api/contracts/:id/redline-statuses/:redlineId", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      const redlineId = Number(req.params.redlineId);
      if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(redlineId) || redlineId <= 0) {
        return res.status(400).json({ message: "Invalid contract or redline ID" });
      }
      const parsed = z.object({
        status: z.enum(["accepted", "rejected", "pending"]),
        version: z.string().min(1).max(100),
      }).safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ message: "A valid status and edit version are required" });

      const userId = getUserId(req);
      const contract = await storage.getContract(id, userId);
      if (!contract) return res.status(404).json({ message: "Contract not found" });
      if (contract.redlineReviewVersion !== parsed.data.version || contract.status !== "completed") {
        return res.status(409).json({ message: "These edits have changed. Reopen the redline viewer before reviewing them." });
      }
      if (!(contract.analysis?.redlines || []).some(redline => redline.id === redlineId)) {
        return res.status(404).json({ message: "Redline not found" });
      }

      const redlineStatuses = parsed.data.status === "pending"
        ? sql`COALESCE(${contractRecords.redlineStatuses}, '{}'::jsonb) - ${String(redlineId)}`
        : sql`jsonb_set(
            COALESCE(${contractRecords.redlineStatuses}, '{}'::jsonb),
            ARRAY[${String(redlineId)}]::text[],
            ${JSON.stringify(parsed.data.status)}::jsonb,
            true
          )`;
      const [updated] = await db.update(contractRecords)
        .set({ redlineStatuses })
        .where(and(
          eq(contractRecords.id, id), eq(contractRecords.userId, userId),
          eq(contractRecords.redlineReviewVersion, parsed.data.version),
          eq(contractRecords.status, "completed"),
        ))
        .returning({ redlineStatuses: contractRecords.redlineStatuses });
      if (!updated) return res.status(409).json({ message: "These edits have changed. Reopen the redline viewer." });
      res.json({ statuses: updated.redlineStatuses || {} });
    } catch (error) {
      console.error("Redline status save error:", error);
      res.status(500).json({ message: "Failed to save redline decision" });
    }
  });

  // Save custom proposed wording only against the edit generation displayed by the user.
  app.put("/api/contracts/:id/redlines/:redlineId/replacement", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      const redlineId = Number(req.params.redlineId);
      if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(redlineId) || redlineId <= 0) {
        return res.status(400).json({ message: "Invalid contract or redline ID" });
      }
      const parsed = z.object({
        replacementText: z.string().trim().min(1).max(20000),
        version: z.string().min(1).max(100),
      }).safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ message: "Provide replacement wording and the displayed edit version." });

      const userId = getUserId(req);
      const result = await db.transaction(async (tx): Promise<
        | { error: { status: number; code: string; message: string } }
        | { redline: Redline }
      > => {
        const [contract] = await tx.select().from(contractRecords)
          .where(and(eq(contractRecords.id, id), eq(contractRecords.userId, userId)))
          .for("update");
        if (!contract) {
          return { error: { status: 404, code: "CONTRACT_NOT_FOUND", message: "Contract not found" } };
        }
        if (contract.status !== "completed" || contract.redlineReviewVersion !== parsed.data.version) {
          return {
            error: {
              status: 409,
              code: "REDLINE_VERSION_CONFLICT",
              message: "These edits have changed. Reload the contract before saving custom wording.",
            },
          };
        }
        const currentRedlines = contract.analysis?.redlines || [];
        const target = currentRedlines.find(redline => redline.id === redlineId);
        if (!target) {
          return { error: { status: 404, code: "REDLINE_NOT_FOUND", message: "Proposed edit not found" } };
        }

        const replacementText = parsed.data.replacementText;
        const updatedRedlines = currentRedlines.map(redline => {
          if (redline.id !== redlineId) return redline;
          const updated = { ...redline };
          if (replacementText === redline.replacementText) delete updated.customReplacementText;
          else updated.customReplacementText = replacementText;
          return updated;
        });
        const [updated] = await tx.update(contractRecords)
          .set({ analysis: { ...contract.analysis!, redlines: updatedRedlines } })
          .where(and(
            eq(contractRecords.id, id),
            eq(contractRecords.userId, userId),
            eq(contractRecords.redlineReviewVersion, parsed.data.version),
            eq(contractRecords.status, "completed"),
          ))
          .returning({ id: contractRecords.id });
        if (!updated) {
          return {
            error: {
              status: 409,
              code: "REDLINE_VERSION_CONFLICT",
              message: "These edits have changed. Reload the contract before saving custom wording.",
            },
          };
        }
        const savedRedline = updatedRedlines.find(redline => redline.id === redlineId);
        if (!savedRedline) throw new Error("Saved redline disappeared during update");
        return { redline: savedRedline };
      });

      if ("error" in result) {
        return res.status(result.error.status).json({ code: result.error.code, message: result.error.message });
      }
      res.json({
        version: parsed.data.version,
        redline: {
          ...result.redline,
          replacementText: effectiveReplacementText(result.redline),
        },
      });
    } catch (error) {
      console.error("Custom redline wording save error:", error);
      res.status(500).json({ message: "Failed to save custom wording" });
    }
  });

  // Generate redlines for a contract (cached; requires auth)
  app.post("/api/contracts/:id/redlines", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const id = parseInt(req.params.id);
      const userId = getUserId(req);
      const contract = await storage.getContract(id, userId);
      if (!contract) return res.status(404).json({ message: "Contract not found" });
      if (contract.status !== "completed" || !isAssessmentComplete(contract.analysis, contract.extractedText)) return res.status(409).json({ message: "Analysis incomplete—no assessment available. Retry analysis first." });

      // Return cached redlines if already generated (including empty array = no edits needed).
      // Distinguish from undefined (= never generated) to avoid repeated AI calls.
      if (contract.analysis.redlines !== undefined && contract.analysis.redlines !== null) {
        return res.json({ redlines: contract.analysis.redlines, version: contract.redlineReviewVersion });
      }

      // Generate redlines from existing risk flags
      const redlines = await generateRedlines(
        contract.extractedText,
        contract.analysis.riskFlags || []
      );

      // Persist into analysis so subsequent calls are served from cache
      const updatedAnalysis = { ...contract.analysis, redlines };
      const statusesCleared = Object.keys(contract.redlineStatuses || {}).length > 0;
      const updatedContract = await storage.updateContract(id, userId, {
        analysis: updatedAnalysis,
        redlineStatuses: {},
        redlineReviewVersion: randomUUID(),
      });
      if (!updatedContract) return res.status(404).json({ message: "Contract not found" });

      res.json({ redlines, statusesCleared, version: updatedContract.redlineReviewVersion });
    } catch (error) {
      console.error("Redline generation error:", error);
      if (error instanceof IncompleteRedlinesError) {
        return res.status(502).json({ code: "REDLINES_INCOMPLETE", message: error.message });
      }
      if (error instanceof RedlineSourceTooLargeError) {
        return res.status(413).json({ code: "REDLINE_SOURCE_TOO_LARGE", message: error.message });
      }
      res.status(500).json({ message: "Failed to generate redlines" });
    }
  });

  // Generate clause annotations for annotated reader (cached; requires auth)
  app.post("/api/contracts/:id/clauses", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const id = parseInt(req.params.id);
      const userId = getUserId(req);
      const contract = await storage.getContract(id, userId);
      if (!contract) return res.status(404).json({ message: "Contract not found" });
      if (contract.status !== "completed" || !isAssessmentComplete(contract.analysis, contract.extractedText)) return res.status(409).json({ message: "Analysis incomplete—no assessment available. Retry analysis first." });

      // Return cached clauses if already generated
      if (contract.analysis.clauses && contract.analysis.clauses.length > 0) {
        return res.json({ clauses: contract.analysis.clauses });
      }

      // Generate clause annotations
      const clauses = await generateClauseAnnotations(
        contract.extractedText,
        contract.analysis.riskFlags || [],
        (contract.industryMode as any) || "general"
      );

      // Persist into analysis so subsequent calls are served from cache
      const updatedAnalysis = { ...contract.analysis, clauses };
      await storage.updateContractAnalysis(id, updatedAnalysis, contract.status || "completed");

      res.json({ clauses });
    } catch (error) {
      console.error("Clause annotation error:", error);
      res.status(500).json({ message: "Failed to generate clause annotations" });
    }
  });

  // Answer clarifying questions (requires auth)
  app.post("/api/contracts/:id/answers", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const id = parseInt(req.params.id);
      const userId = getUserId(req);
      const { answers } = req.body;

      const contract = await storage.getContract(id, userId);
      if (!contract) {
        return res.status(404).json({ message: "Contract not found" });
      }

      if (!contract.analysis) {
        return res.status(400).json({ message: "No analysis to update" });
      }

      const checkedAnswers = z.record(z.string(), z.string().max(4000)).safeParse(answers);
      if (!checkedAnswers.success) return res.status(400).json({ message: "Provide answers as question and answer pairs." });
      if (!await claimAnalysis(id, userId)) return res.status(409).json({ message: "This contract is already being analyzed. Please wait." });

      const analysisWithPendingAnswers: AnalysisResult = {
        ...contract.analysis,
        pendingClarificationAnswers: checkedAnswers.data,
      };
      await storage.updateContract(id, userId, { analysis: analysisWithPendingAnswers });

      // Re-analyze with answers
      const updatedAnalysis = await reanalyzeWithAnswers(
        contract.extractedText,
        analysisWithPendingAnswers,
        checkedAnswers.data,
        {
          industryMode: (contract.industryMode || contract.analysis.industryMode || "general") as IndustryMode,
          jurisdiction: contract.jurisdiction,
          riskPreferences: contract.riskPreferences,
          reviewContext: contract.analysis.reviewContext,
        }
      );

      await storage.updateContractAnalysis(id, updatedAnalysis, "completed");

      res.json({ success: true });
    } catch (error) {
      console.error("Answer error:", error);
      await storage.updateContract(Number(req.params.id), getUserId(req), { status: "error", errorReason: getErrorReason(error) });
      res.status(502).json({ message: getErrorReason(error) });
    }
  });

  // Export as PDF (requires auth)
  app.get("/api/contracts/:id/export/pdf", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const id = parseInt(req.params.id);
      const userId = getUserId(req);
      const contract = await storage.getContract(id, userId);
      
      if (!contract) {
        return res.status(404).json({ message: "Contract not found" });
      }

      const pdfBuffer = generatePdfExport({
        ...contract,
        name: contractExportTitle(contract.name, contract.version),
      });
      
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${contractExportFilename(contract.name, contract.version, "analysis.pdf")}"`
      );
      res.send(pdfBuffer);
    } catch (error) {
      console.error("PDF export error:", error);
      res.status(500).json({ message: "Failed to export PDF" });
    }
  });

  // Export as text (requires auth)
  app.get("/api/contracts/:id/export/text", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const id = parseInt(req.params.id);
      const userId = getUserId(req);
      const contract = await storage.getContract(id, userId);
      
      if (!contract) {
        return res.status(404).json({ message: "Contract not found" });
      }

      const textContent = generateTextExport({
        ...contract,
        name: contractExportTitle(contract.name, contract.version),
      });
      
      res.setHeader("Content-Type", "text/plain");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${contractExportFilename(contract.name, contract.version, "analysis.txt")}"`
      );
      res.send(textContent);
    } catch (error) {
      console.error("Text export error:", error);
      res.status(500).json({ message: "Failed to export text" });
    }
  });

  // Export redlines as .docx with native Word track changes
  // POST body: { ids?: number[], version: string } — version binds the export to the displayed edit generation.
  app.post("/api/contracts/:id/export/redlines", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const id = parseInt(req.params.id);
      const userId = getUserId(req);
      const contract = await storage.getContract(id, userId);

      if (!contract) return res.status(404).json({ message: "Contract not found" });
      if (contract.status !== "completed" || !isAssessmentComplete(contract.analysis, contract.extractedText)) {
        return res.status(409).json({
          code: "ASSESSMENT_INCOMPLETE",
          message: "Analysis incomplete—no assessment available. Retry analysis before exporting edits.",
        });
      }
      if (!contract.analysis?.redlines || contract.analysis.redlines.length === 0) {
        return res.status(400).json({ message: "No redlines available. Generate redlines first." });
      }

      // Optional ID filter:
      //   ids absent/undefined  → include all redlines (no filtering)
      //   ids: number[]         → include only those IDs (empty array = include none)
      const selection = z.object({
        ids: z.array(z.number().int().positive()).optional(),
        version: z.string().min(1).max(100),
      }).safeParse(req.body);
      if (!selection.success) return res.status(400).json({ message: "Provide a valid edit selection and version." });
      const { ids, version } = selection.data;
      if (version !== contract.redlineReviewVersion) {
        return res.status(409).json({
          code: "REDLINE_VERSION_CONFLICT",
          message: "These edits have changed. Reload the contract before downloading.",
        });
      }
      let redlines = contract.analysis.redlines;
      if (ids !== undefined) {
        const available = new Set(redlines.map(edit => edit.id));
        if (ids.some(id => !available.has(id))) {
          return res.status(400).json({ message: "The selection contains edits that are no longer available. Reload the contract." });
        }
        const idSet = new Set(ids);
        redlines = redlines.filter(r => idSet.has(r.id));
      }

      const unresolved = redlines.flatMap(redline =>
        unresolvedRedlinePlaceholders(effectiveReplacementText(redline))
          .map(placeholder => ({ redlineId: redline.id, placeholder })),
      );
      if (unresolved.length > 0) {
        return res.status(400).json({
          code: "UNRESOLVED_REDLINE_PLACEHOLDERS",
          message: "Resolve bracketed placeholders in the selected edits before downloading.",
          unresolved,
        });
      }

      const selectedIds = new Set(redlines.map(redline => redline.id));
      const conflicts = findRedlineConflicts(contract.extractedText, contract.analysis.redlines)
        .map(group => group.redlineIds.filter(redlineId => selectedIds.has(redlineId)))
        .filter(group => group.length > 1);
      if (conflicts.length > 0) {
        return res.status(409).json({
          code: "REDLINE_CONFLICTS",
          message: "The selected edits overlap the same source wording. Include only one conflicting edit in each DOCX.",
          conflicts,
        });
      }

      // If filtering results in an empty list, generateRedlineDocx still returns
      // a valid .docx containing the unmodified contract text with no tracked changes.

      const docxBuffer = await generateRedlineDocx(
        contract.extractedText,
        redlines,
        contractExportTitle(contract.name, contract.version)
      );

      const filename = contractExportFilename(contract.name, contract.version, "redlined.docx");
      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      res.send(docxBuffer);
    } catch (error) {
      console.error("Redline .docx export error:", error);
      res.status(500).json({ message: "Failed to export redlined document" });
    }
  });

  // Create a clean decision copy from saved server-side Accept/Reject choices.
  // The existing /export/redlines endpoint remains the tracked-changes review copy.
  app.post("/api/contracts/:id/export/redlines/final-copy", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ message: "Invalid contract ID" });
      const userId = getUserId(req);
      const contract = await storage.getContract(id, userId);
      if (!contract) return res.status(404).json({ message: "Contract not found" });
      if (contract.status !== "completed" || !isAssessmentComplete(contract.analysis, contract.extractedText)) {
        return res.status(409).json({
          code: "ASSESSMENT_INCOMPLETE",
          message: "Analysis incomplete—no decision copy is available. Retry analysis before exporting.",
        });
      }
      const parsed = z.object({ version: z.string().min(1).max(100) }).safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ message: "Provide the displayed edit version." });
      if (parsed.data.version !== contract.redlineReviewVersion) {
        return res.status(409).json({
          code: "REDLINE_VERSION_CONFLICT",
          message: "These edits have changed. Reload the contract before creating a decision copy.",
        });
      }
      const redlines = contract.analysis?.redlines || [];
      if (redlines.length === 0) return res.status(400).json({ message: "Generate proposed edits before creating a decision copy." });
      const statuses = contract.redlineStatuses || {};
      const pendingIds = redlines
        .filter(redline => statuses[String(redline.id)] !== "accepted" && statuses[String(redline.id)] !== "rejected")
        .map(redline => redline.id);
      if (pendingIds.length > 0) {
        return res.status(409).json({
          code: "REDLINE_DECISIONS_PENDING",
          pendingIds,
          message: `Decide every proposed edit before creating a decision copy. Pending edits: ${pendingIds.join(", ")}.`,
        });
      }

      const accepted = redlines.filter(redline => statuses[String(redline.id)] === "accepted");
      const placeholders = accepted.flatMap(redline =>
        unresolvedRedlinePlaceholders(effectiveReplacementText(redline))
          .map(placeholder => ({ redlineId: redline.id, placeholder })),
      );
      if (placeholders.length > 0) {
        return res.status(400).json({
          code: "UNRESOLVED_REDLINE_PLACEHOLDERS",
          message: "Resolve placeholders in accepted edits before creating a decision copy.",
          unresolved: placeholders,
        });
      }
      const conflicts = findRedlineConflicts(contract.extractedText, accepted);
      if (conflicts.length > 0) {
        return res.status(409).json({
          code: "REDLINE_CONFLICTS",
          message: "Only one overlapping proposal may be accepted in a decision copy.",
          conflicts: conflicts.map(group => group.redlineIds),
        });
      }

      const docxBuffer = await generateFinalRedlineDocx(
        contract.extractedText,
        redlines,
        statuses,
        contractExportTitle(contract.name, contract.version),
      );
      const filename = contractExportFilename(contract.name, contract.version, "decision_copy.docx");
      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      res.send(docxBuffer);
    } catch (error) {
      if (error instanceof Error && error.message.includes("unambiguous source location")) {
        return res.status(409).json({
          code: "REDLINE_SOURCE_LOCATION_AMBIGUOUS",
          message: error.message,
        });
      }
      console.error("Decision-copy DOCX export error:", error);
      res.status(500).json({ message: "Failed to create decision copy" });
    }
  });

  // Purge all contracts (requires auth - must be before :id route)
  app.delete("/api/contracts/purge-all", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      await storage.deleteAllContracts(userId);
      res.status(204).send();
    } catch (error) {
      console.error("Purge error:", error);
      res.status(500).json({ message: "Failed to purge contracts" });
    }
  });

  // Delete single contract (requires auth)
  app.delete("/api/contracts/:id", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const id = parseInt(req.params.id);
      const userId = getUserId(req);
      await storage.deleteContract(id, userId);
      res.status(204).send();
    } catch (error) {
      console.error("Delete error:", error);
      res.status(500).json({ message: "Failed to delete contract" });
    }
  });

  // Compare two contract versions (requires auth)
  app.post("/api/contracts/:id/compare", isAuthenticated, withUploadErrorHandling(upload.single("file")), async (req: Request, res: Response) => {
    try {
      const id = parseInt(req.params.id);
      const userId = getUserId(req);
      const originalContract = await storage.getContract(id, userId);
      
      if (!originalContract) {
        return res.status(404).json({ message: "Original contract not found" });
      }

      if (originalContract.status !== "completed" || !isAssessmentComplete(originalContract.analysis, originalContract.extractedText)) {
        return res.status(409).json({ message: "Analysis incomplete—no assessment available. Complete the original analysis before comparing versions." });
      }

      if (!req.file) {
        return res.status(400).json({ message: "No comparison file uploaded" });
      }

      const { buffer, mimetype, originalname } = req.file;
      const requestedName = parseOptionalContractName(req.body.name);
      if (requestedName.error) return res.status(400).json({ message: requestedName.error });
      const newText = await parseFile(buffer, mimetype, originalname);

      if (!newText.trim()) {
        return res.status(400).json({ message: "Could not extract text from file" });
      }
      if (originalContract.extractedText.length > 25000 || newText.length > 25000) {
        return res.status(400).json({ message: "Comparison supports up to 25,000 characters per version. Compare shorter sections instead." });
      }

      // Compare the contracts
      const comparison = await compareContracts(
        originalContract.extractedText,
        newText,
        originalContract.analysis!
      );

      // Both outputs must be usable before creating a new version. A failed
      // analysis must not look like a successful comparison or leave duplicates.
      const newAnalysis = await analyzeContractChunked(newText, (originalContract.industryMode || "general") as IndustryMode);
      if (!isAssessmentComplete(newAnalysis, newText)) {
        throw new Error("Analysis incomplete—no assessment available for the revised version.");
      }
      comparison.previousRiskScore = originalContract.analysis!.verdict!.riskScore;
      comparison.newRiskScore = newAnalysis.verdict.riskScore;
      const versions = getContractVersionFamily(await storage.getAllContracts(userId), originalContract.id);
      const nextVersion = Math.max(0, ...versions.map(contract => contractVersionNumber(contract.version))) + 1;

      const newContract = await storage.createContract({
        name: requestedName.name || contractBaseName(originalContract.name, originalContract.version),
        extractedText: newText,
        originalFileName: originalname,
        industryMode: originalContract.industryMode,
        parentContractId: originalContract.id,
        version: nextVersion,
        status: "completed",
        analysis: newAnalysis,
        userId,
      });

      await rememberCreatedRecord(req, { comparison, newContractId: newContract.id });
      res.json({
        comparison,
        newContractId: newContract.id,
      });
    } catch (error) {
      if (respondToUnreadableUpload(error, res)) return;
      console.error("Compare error:", error);
      res.status(502).json({ message: getErrorReason(error) });
    }
  });

  // Export negotiation pack as PDF (requires auth)
  app.get("/api/contracts/:id/export/negotiation-pack", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const id = parseInt(req.params.id);
      const userId = getUserId(req);
      const contract = await storage.getContract(id, userId);
      
      if (!contract) {
        return res.status(404).json({ message: "Contract not found" });
      }

      const pdfBuffer = generateNegotiationPackPdf({
        ...contract,
        name: contractExportTitle(contract.name, contract.version),
      });
      
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${contractExportFilename(contract.name, contract.version, "negotiation_pack.pdf")}"`
      );
      res.send(pdfBuffer);
    } catch (error) {
      console.error("Negotiation pack export error:", error);
      res.status(500).json({ message: "Failed to export negotiation pack" });
    }
  });


  // --------------------------------------------
  // V3 - Living Legal Guardian Layer
  // --------------------------------------------

  // Quick Scan (Red Flag Shield) - instant clause analysis (requires auth)
  app.post("/api/quick-scan", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      const { text } = req.body;
      if (!text || typeof text !== "string") {
        return res.status(400).json({ message: "Text is required" });
      }

      // Quick analysis using AI
      const { screenshotIntelligence } = await import("./ai");
      const analysis = await screenshotIntelligence(text);

      // Save scan to history
      const scan = await storage.createQuickScan({
        userId,
        inputText: text,
        analysis,
      });

      res.json(scan);
    } catch (error) {
      console.error("Quick scan error:", error);
      res.status(502).json({ message: getErrorReason(error) });
    }
  });

  // Get quick scan history (requires auth)
  app.post("/api/quick-scans/:id/retry", isAuthenticated, async (req, res) => {
    try {
      const userId = getUserId(req);
      const [scan] = await db.select().from(quickScans).where(and(
        eq(quickScans.id, Number(req.params.id)),
        eq(quickScans.userId, userId),
        isNull(quickScans.deletedAt),
      ));
      if (!scan) return res.status(404).json({ message: "Scan not found" });
      const { screenshotIntelligence } = await import("./ai");
      const analysis = await screenshotIntelligence(scan.inputText, scan.inputType || "text");
      const [updated] = await db.update(quickScans).set({ analysis }).where(and(
        eq(quickScans.id, scan.id),
        eq(quickScans.userId, userId),
        isNull(quickScans.deletedAt),
      )).returning();
      if (!updated) return res.status(404).json({ message: "Scan not found" });
      res.json(updated);
    } catch (error) { res.status(502).json({ message: getErrorReason(error) }); }
  });

  app.patch("/api/quick-scans/:id/note", isAuthenticated, async (req: Request, res: Response) => {
    const scanId = Number(req.params.id);
    if (!Number.isSafeInteger(scanId) || scanId <= 0) {
      return res.status(404).json({ message: "Scan not found" });
    }
    const parsed = z.object({ privateNote: z.string().max(2000) }).strict().safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: "Private notes must be plain text with no more than 2,000 characters." });
    }
    try {
      const note = parsed.data.privateNote.trim() ? parsed.data.privateNote : null;
      const updated = await storage.updateQuickScanNote(scanId, getUserId(req), note);
      if (!updated) return res.status(404).json({ message: "Scan not found" });
      return res.json({ id: updated.id, privateNote: updated.privateNote });
    } catch (error) {
      console.error("Error saving Quick Scan private note:", error);
      return res.status(500).json({ message: "Failed to save private note" });
    }
  });

  app.get("/api/quick-scans", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      const scans = await storage.getQuickScans(userId);
      res.json(scans);
    } catch (error) {
      console.error("Error fetching quick scans:", error);
      res.status(500).json({ message: "Failed to fetch quick scans" });
    }
  });

  app.get("/api/quick-scans/trash", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const scans = await storage.getTrashedQuickScans(getUserId(req));
      res.setHeader("Cache-Control", "no-store");
      return res.json(scans);
    } catch (error) {
      console.error("Error fetching Quick Scan recovery bin:", error);
      return res.status(500).json({ message: "Failed to fetch recovery bin" });
    }
  });

  app.delete("/api/quick-scans", isAuthenticated, async (req: Request, res: Response) => {
    try {
      await storage.trashQuickScans(getUserId(req));
      return res.status(204).end();
    } catch (error) {
      console.error("Error moving Quick Scan history to recovery bin:", error);
      return res.status(500).json({ message: "Failed to move scan history to the recovery bin" });
    }
  });

  app.get("/api/quick-scans/export/txt", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const scans = await storage.getQuickScans(getUserId(req));
      if (scans.length === 0) return res.status(404).json({ message: "There are no saved Quick Scans to export." });
      const exportDate = new Date().toISOString().slice(0, 10);
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="quick-scan-history-${exportDate}.txt"`);
      res.setHeader("Cache-Control", "no-store");
      return res.send(generateQuickScanHistoryTextExport(scans));
    } catch (error) {
      console.error("Error exporting Quick Scan history:", error);
      return res.status(500).json({ message: "Failed to export Quick Scan history" });
    }
  });

  app.get("/api/quick-scans/:id/export/txt", isAuthenticated, async (req: Request, res: Response) => {
    const scanId = Number(req.params.id);
    if (!Number.isSafeInteger(scanId) || scanId <= 0) {
      return res.status(404).json({ message: "Scan not found" });
    }
    try {
      const scan = await storage.getQuickScan(scanId, getUserId(req));
      if (!scan) return res.status(404).json({ message: "Scan not found" });
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="quick-scan-${scan.id}.txt"`);
      res.setHeader("Cache-Control", "no-store");
      return res.send(generateQuickScanTextExport(scan));
    } catch (error) {
      console.error("Error exporting quick scan:", error);
      return res.status(500).json({ message: "Failed to export Quick Scan" });
    }
  });

  app.post("/api/quick-scans/:id/restore", isAuthenticated, async (req: Request, res: Response) => {
    const scanId = Number(req.params.id);
    if (!Number.isSafeInteger(scanId) || scanId <= 0) {
      return res.status(404).json({ message: "Scan not found" });
    }
    try {
      const restored = await storage.restoreQuickScan(scanId, getUserId(req));
      if (!restored) return res.status(404).json({ message: "Scan not found in the recovery bin" });
      return res.json(restored);
    } catch (error) {
      console.error("Error restoring Quick Scan:", error);
      return res.status(500).json({ message: "Failed to restore Quick Scan" });
    }
  });

  app.delete("/api/quick-scans/:id/permanent", isAuthenticated, async (req: Request, res: Response) => {
    const scanId = Number(req.params.id);
    if (!Number.isSafeInteger(scanId) || scanId <= 0) {
      return res.status(404).json({ message: "Scan not found" });
    }
    try {
      const deleted = await storage.permanentlyDeleteTrashedQuickScan(scanId, getUserId(req));
      if (!deleted) return res.status(404).json({ message: "Scan not found in the recovery bin" });
      return res.status(204).end();
    } catch (error) {
      console.error("Error permanently deleting Quick Scan:", error);
      return res.status(500).json({ message: "Failed to permanently delete Quick Scan" });
    }
  });

  app.delete("/api/quick-scans/:id", isAuthenticated, async (req: Request, res: Response) => {
    const scanId = Number(req.params.id);
    if (!Number.isSafeInteger(scanId) || scanId <= 0) {
      return res.status(404).json({ message: "Scan not found" });
    }
    try {
      const moved = await storage.trashQuickScan(scanId, getUserId(req));
      if (!moved) return res.status(404).json({ message: "Scan not found" });
      return res.status(204).end();
    } catch (error) {
      console.error("Error moving Quick Scan to recovery bin:", error);
      return res.status(500).json({ message: "Failed to move Quick Scan to the recovery bin" });
    }
  });

  // Mark contract as signed (requires auth)
  app.post("/api/contracts/:id/sign", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const contractId = parseInt(req.params.id);
      const userId = getUserId(req);
      const { counterpartyName, counterpartyEmail, signedDate, notes } = req.body;

      const contract = await storage.getContract(contractId, userId);
      if (!contract) {
        return res.status(404).json({ message: "Contract not found" });
      }

      const existingSigned = (await storage.getSignedContracts(userId)).find(s => s.contractId === contractId && s.status === "active");
      if (existingSigned) return res.json(await extractSignedObligations(existingSigned.id, userId));
      // Signing and extraction have separate outcomes. Never lose the signed record on AI failure.
      const signedContract = await storage.createSignedContract({
        contractId,
        userId,
        counterpartyName,
        counterpartyEmail,
        signedDate: signedDate ? new Date(signedDate) : new Date(),
        notes,
      });

      res.status(201).json(await extractSignedObligations(signedContract.id, userId));
    } catch (error) {
      console.error("Sign contract error:", error);
      res.status(500).json({ message: "Failed to mark contract as signed" });
    }
  });

  // Get all signed contracts (requires auth)
  app.post("/api/signed-contracts/:id/extract", isAuthenticated, async (req, res) => {
    try {
      const id = Number(req.params.id);
      const userId = getUserId(req);
      if (!await storage.getSignedContract(id, userId)) return res.status(404).json({ message: "Signed contract not found" });
      res.json(await extractSignedObligations(id, userId));
    } catch (error) { res.status(502).json({ message: getErrorReason(error) }); }
  });

  app.get("/api/signed-contracts", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      const signedContracts = await storage.getSignedContracts(userId);
      res.json(signedContracts);
    } catch (error) {
      console.error("Error fetching signed contracts:", error);
      res.status(500).json({ message: "Failed to fetch signed contracts" });
    }
  });

  // Get single signed contract with obligations (requires auth)
  app.get("/api/signed-contracts/:id", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const id = parseInt(req.params.id);
      const userId = getUserId(req);
      const signedContract = await storage.getSignedContract(id, userId);
      if (!signedContract) {
        return res.status(404).json({ message: "Signed contract not found" });
      }

      const obligations = await storage.getObligations(id, userId);
      const contract = await storage.getContract(signedContract.contractId, userId);

      res.json({ ...signedContract, obligations, contract });
    } catch (error) {
      console.error("Error fetching signed contract:", error);
      res.status(500).json({ message: "Failed to fetch signed contract" });
    }
  });

  // Get upcoming obligations (requires auth)
  app.get("/api/obligations/upcoming", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      const days = parseInt(req.query.days as string) || 30;
      const obligations = await storage.getUpcomingObligations(userId, days);
      res.json(obligations);
    } catch (error) {
      console.error("Error fetching upcoming obligations:", error);
      res.status(500).json({ message: "Failed to fetch obligations" });
    }
  });

  // Update obligation status (requires auth)
  app.patch("/api/obligations/:id", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const id = parseInt(req.params.id);
      const userId = getUserId(req);
      const parsed = z.object({ status: z.enum(["pending", "completed", "missed", "dismissed"]) }).strict().safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ message: "Only an obligation status can be updated." });
      const updates = { ...parsed.data, completedAt: parsed.data.status === "completed" ? new Date() : null };

      const updated = await storage.updateObligation(id, userId, updates);
      if (!updated) {
        return res.status(404).json({ message: "Obligation not found" });
      }
      res.json(updated);
    } catch (error) {
      console.error("Error updating obligation:", error);
      res.status(500).json({ message: "Failed to update obligation" });
    }
  });

  // Negotiation coach - get draft replies (requires auth)
  app.post("/api/negotiation-coach", isAuthenticated, withUploadErrorHandling(upload.single("file")), async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      let { message, contractId, context } = req.body;

      if (req.file) {
        const { parseFile } = await import("./fileParser");
        const extractedText = await parseFile(req.file.buffer, req.file.mimetype, req.file.originalname);
        message = message ? `${message}\n\n${extractedText}` : extractedText;
      }

      if (typeof message !== "string" || !message.trim()) {
        return res.status(400).json({ message: "Message is required" });
      }

      const { generateNegotiationReplies } = await import("./ai");
      const result = await generateNegotiationReplies(message, context);

      // Save session
      const session = await storage.createNegotiationSession({
        userId,
        contractId,
        counterpartyMessage: message,
        aiStrategy: result.strategy,
        draftReplies: result.replies,
      });

      // Keep the persisted session fields and return the shape the Coach page renders.
      res.json({ ...session, strategy: result.strategy, replies: result.replies });
    } catch (error) {
      if (respondToUnreadableUpload(error, res)) return;
      console.error("Negotiation coach error:", error);
      res.status(502).json({ message: getInteractiveAIErrorReason(error) });
    }
  });

  app.get("/api/negotiation-coach/sessions", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const sessions = await storage.getNegotiationSessions(getUserId(req));
      return res.json(sessions);
    } catch (error) {
      console.error("Error fetching negotiation coach sessions:", error);
      return res.status(500).json({ message: "Failed to fetch saved Coach drafts" });
    }
  });

  // Get user legal score (requires auth)
  app.get("/api/legal-score", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      const contracts = await storage.getAllContracts(userId);
      res.json({ currentScore: assessedRiskScore(contracts), assessedCount: contracts.filter(c => c.status === "completed").length, totalCount: contracts.length });
    } catch (error) {
      console.error("Error fetching legal score:", error);
      res.status(500).json({ message: "Failed to fetch legal score" });
    }
  });

  // Get clause patterns (requires auth)
  app.get("/api/clause-patterns", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      const clauseType = req.query.type as string | undefined;

      const patterns = clauseType
        ? await storage.getClausePatternsByType(clauseType, userId)
        : await storage.getClausePatterns(userId);

      res.json(patterns);
    } catch (error) {
      console.error("Error fetching clause patterns:", error);
      res.status(500).json({ message: "Failed to fetch clause patterns" });
    }
  });

  // Record clause decision (requires auth)
  app.post("/api/clause-patterns", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      const pattern = await storage.createClausePattern({ ...req.body, userId });
      res.status(201).json(pattern);
    } catch (error) {
      console.error("Error creating clause pattern:", error);
      res.status(500).json({ message: "Failed to record clause decision" });
    }
  });

  // Get company intelligence (public - anonymized data)
  app.get("/api/company-intelligence/:name", async (req: Request, res: Response) => {
    try {
      const companyName = decodeURIComponent(req.params.name);
      const intel = await storage.getCompanyIntelligence(companyName);
      res.json(intel || { companyName, contractCount: 0 });
    } catch (error) {
      console.error("Error fetching company intel:", error);
      res.status(500).json({ message: "Failed to fetch company intelligence" });
    }
  });

  // Emergency mode (requires auth)
  app.post("/api/emergency", isAuthenticated, withUploadErrorHandling(upload.single("file")), async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      let { issue } = req.body;

      if (req.file) {
        const { parseFile } = await import("./fileParser");
        const extractedText = await parseFile(req.file.buffer, req.file.mimetype, req.file.originalname);
        issue = issue ? `${issue}\n\n${extractedText}` : extractedText;
      }

      if (typeof issue !== "string" || !issue.trim()) {
        return res.status(400).json({ message: "Issue description is required" });
      }

      // Get user's signed contracts
      const signedContracts = await storage.getSignedContracts(userId);
      
      // Find relevant contracts and clauses
      const { emergencyAnalysis } = await import("./ai");
      const sources = await Promise.all(signedContracts.map(async signed => {
        const contract = await storage.getContract(signed.contractId, userId);
        return {
          id: signed.id,
          name: contract?.name || signed.counterpartyName || "Signed contract",
          counterpartyName: signed.counterpartyName,
          signedDate: signed.signedDate,
          sourceText: contract?.extractedText || null,
        };
      }));
      const analysis = await emergencyAnalysis(issue, sources);

      res.json(analysis);
    } catch (error) {
      if (respondToUnreadableUpload(error, res)) return;
      console.error("Emergency analysis error:", error);
      res.status(502).json({ message: getInteractiveAIErrorReason(error) });
    }
  });

  // Explain Like I'm 12 (requires auth)
  app.post("/api/explain-simple", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const { clauseText, riskTitle } = req.body;
      if (!clauseText) {
        return res.status(400).json({ message: "Clause text is required" });
      }

      const { explainLikeImTwelve } = await import("./ai");
      const explanation = await explainLikeImTwelve(clauseText, riskTitle);

      res.json(explanation);
    } catch (error) {
      console.error("Simple explanation error:", error);
      res.status(500).json({ message: "Failed to generate simple explanation" });
    }
  });

  // Is This Normal? (requires auth)
  app.post("/api/is-normal", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const { clauseText, contractType, industryMode } = req.body;
      if (!clauseText) {
        return res.status(400).json({ message: "Clause text is required" });
      }

      const { isThisNormal } = await import("./ai");
      const result = await isThisNormal(clauseText, contractType || "general", industryMode);

      res.json(result);
    } catch (error) {
      console.error("Is normal check error:", error);
      res.status(500).json({ message: "Failed to check clause" });
    }
  });

  // What If? Simulator (requires auth)
  app.post("/api/what-if", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      const { scenario, contractId } = req.body;
      if (!scenario || !contractId) {
        return res.status(400).json({ message: "Scenario and contract ID are required" });
      }

      const contract = await storage.getContract(contractId, userId);
      if (!contract) {
        return res.status(404).json({ message: "Contract not found" });
      }

      const { whatIfSimulator } = await import("./ai");
      const result = await whatIfSimulator(scenario, contract.extractedText, contract.type || "general");

      res.json(result);
    } catch (error) {
      console.error("What if simulation error:", error);
      res.status(500).json({ message: "Failed to simulate scenario" });
    }
  });

  // Share link (shortcut route used by contract detail page)
  app.post("/api/contracts/:id/share", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const contractId = parseInt(req.params.id);
      const userId = getUserId(req);
      const contract = await storage.getContract(contractId, userId);
      if (!contract || !contract.analysis) {
        return res.status(404).json({ message: "Contract not found or not analyzed" });
      }
      const analysis = contract.analysis as any;
      const crypto = await import("crypto");
      const token = crypto.randomBytes(32).toString("hex");
      const summary = {
        contractName: contract.name,
        verdict: analysis.verdict?.verdict || "Unknown",
        riskScore: analysis.verdict?.riskScore || 0,
        topRisks: analysis.verdict?.topRisks?.map((r: any) => r.title) || [],
        keyPoints: [
          analysis.summary?.whatItIs || "",
          ...(analysis.summary?.userObligations?.slice(0, 2) || []),
        ].filter(Boolean),
        recommendation: analysis.verdict?.reasoning || analysis.overallAssessment || "",
      };
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
      const link = await storage.createShareLink({ userId, contractId, token, summary, expiresAt });
      res.status(201).json({ shareUrl: `/shared/${link.token}` });
    } catch (error) {
      console.error("Error creating share link:", error);
      res.status(500).json({ message: "Failed to create share link" });
    }
  });

  // Share-Safe Summary (requires auth)
  app.get("/api/contracts/:id/share-summary", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const id = parseInt(req.params.id);
      const userId = getUserId(req);
      const contract = await storage.getContract(id, userId);
      
      if (!contract || !contract.analysis) {
        return res.status(404).json({ message: "Contract not found or not analyzed" });
      }

      const { generateShareSafeSummary } = await import("./ai");
      const summary = await generateShareSafeSummary(contract.name, contract.analysis);

      res.json(summary);
    } catch (error) {
      console.error("Share summary error:", error);
      res.status(500).json({ message: "Failed to generate shareable summary" });
    }
  });

  // Get upcoming contract expirations (requires auth)
  app.get("/api/expiry-radar", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      const days = parseInt(req.query.days as string) || 30;
      
      const signedContracts = await storage.getSignedContracts(userId);
      const upcomingObligations = await storage.getUpcomingObligations(userId, days);
      
      const expiryAlerts = upcomingObligations.filter(o => 
        o.type === 'renewal' || o.type === 'termination_window'
      );

      res.json({
        alerts: expiryAlerts,
        activeContracts: signedContracts.filter(sc => sc.status === 'active').length,
      });
    } catch (error) {
      console.error("Expiry radar error:", error);
      res.status(500).json({ message: "Failed to check expiry radar" });
    }
  });

  // --------------------------------------------
  // V2 - Life Command Center + New Features
  // --------------------------------------------

  // Command Center - aggregated dashboard data
  app.get("/api/command-center", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      
      const [guardianAlerts, recentScans, recentChats, recurringObs, allContracts, legalScore] = await Promise.all([
        storage.getGuardianAlerts(userId),
        storage.getQuickScans(userId),
        storage.getAdvocateMessages(userId, 10),
        storage.getRecurringObligations(userId),
        storage.getAllContracts(userId),
        storage.getUserLegalScore(userId),
      ]);

      res.json({
        alerts: guardianAlerts,
        recentScans: recentScans.slice(0, 5).map(scan => ({ ...scan, analysis: screenshotResultSchema.safeParse(scan.analysis).success ? scan.analysis : null })),
        recentChats: recentChats.slice(-5),
        recurringObligations: recurringObs.filter(r => r.status === "active"),
        contractsCount: allContracts.length,
        analyzedCount: allContracts.filter(c => c.status === "completed").length,
        legalScore: assessedRiskScore(allContracts),
        coverage: await getMonitoringCoverage(userId),
      });
    } catch (error) {
      console.error("Command center error:", error);
      res.status(500).json({ message: "Failed to load command center" });
    }
  });

  // Screenshot Intelligence - analyze uploaded image/screenshot
  app.post("/api/screenshot-intelligence", isAuthenticated, withUploadErrorHandling(upload.single("file")), async (req: Request, res: Response) => {
    let stage: "source" | "analysis" | "save" = "source";
    try {
      const userId = getUserId(req);
      let text = req.body.text || "";
      let inputType = "text";
      let sourceFileName: string | undefined;

      if (req.file) {
        const { buffer, mimetype, originalname } = req.file;
        sourceFileName = originalname;
        inputType = mimetype.startsWith("image/") ? "image" : "file";
        
        const { parseFile } = await import("./fileParser");
        text = await parseFile(buffer, mimetype, originalname);
      }

      if (!text?.trim()) {
        return res.status(400).json({ message: "No text could be extracted" });
      }

      stage = "analysis";
      const { screenshotIntelligence } = await import("./ai");
      const analysis = await screenshotIntelligence(text, inputType);

      stage = "save";
      const scan = await storage.createQuickScan({
        userId,
        inputText: text,
        inputType,
        sourceFileName,
        analysis,
      });

      res.json(scan);
    } catch (error) {
      if (respondToUnreadableUpload(error, res)) return;
      if (stage === "analysis") {
        console.error("Screenshot intelligence analysis error:", error);
        res.status(502).json({ message: getInteractiveAIErrorReason(error) });
      } else if (stage === "save") {
        console.error("Quick Scan save error:", error);
        res.status(503).json({ message: "The assessment is ready, but the scan could not be saved. Your input is still here. Please retry." });
      } else {
        console.error("Screenshot intelligence input error:", error);
        res.status(502).json({ message: getErrorReason(error) });
      }
    }
  });

  // Advocate Chat - send message
  app.post("/api/advocate-chat", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      const { message } = req.body;
      if (!message) {
        return res.status(400).json({ message: "Message is required" });
      }

      // Gather context
      const [allContracts, obligations, recurringObs, memories, chatHistory] = await Promise.all([
        storage.getAllContracts(userId),
        storage.getUpcomingObligations(userId, 60),
        storage.getRecurringObligations(userId),
        storage.getUserMemory(userId),
        storage.getAdvocateMessages(userId, 30),
      ]);

      const context = {
        contracts: allContracts.slice(0, 10).map(c => ({
          id: c.id,
          name: c.name,
          type: c.type || "unknown",
          riskScore: c.status === "completed" ? c.analysis?.verdict?.riskScore : undefined,
          status: c.status || "unknown",
          sourceExcerpt: c.extractedText.slice(0, 12000),
        })),
        obligations: obligations.map(o => ({
          title: o.title,
          dueDate: o.dueDate?.toISOString(),
          status: o.status || "pending",
          type: o.type,
        })),
        recurringObligations: recurringObs.filter(r => r.status === "active").map(r => ({
          title: r.title,
          category: r.category,
          nextDueDate: r.nextDueDate?.toISOString(),
          amount: r.amount || undefined,
          provider: r.provider || undefined,
        })),
        memories: memories.slice(0, 20).map(m => ({
          category: m.category,
          title: m.title,
          content: m.content,
        })),
      };

      const { advocateChat: chatFn } = await import("./ai");
      const result = await chatFn(
        message,
        chatHistory.map(m => ({ role: m.role, content: m.content })),
        context
      );

      // Save assistant response
      // Save the exchange atomically only after the AI returned a usable reply.
      const saved = await db.insert(advocateMessages).values([
        { userId, role: "user", content: message },
        { userId, role: "assistant", content: result.response, metadata: { referencedContracts: result.referencedContracts } },
      ]).returning();
      const assistantMsg = saved[1];

      // Auto-save memory if AI suggests one
      if (result.memoryUpdate) {
        await storage.createUserMemory({
          userId,
          category: result.memoryUpdate.category,
          title: result.memoryUpdate.title,
          content: result.memoryUpdate.content,
          source: "advocate_chat",
        }).catch(() => console.warn("Optional chat memory update failed"));
      }

      res.json(assistantMsg);
    } catch (error) {
      console.error("Advocate chat error:", error);
      res.status(502).json({ message: getErrorReason(error) });
    }
  });

  // Get advocate chat history
  app.get("/api/advocate-chat", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      const messages = await storage.getAdvocateMessages(userId);
      res.json(messages);
    } catch (error) {
      console.error("Error fetching chat history:", error);
      res.status(500).json({ message: "Failed to fetch chat history" });
    }
  });

  // Clear advocate chat
  app.delete("/api/advocate-chat", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      await storage.clearAdvocateMessages(userId);
      res.status(204).send();
    } catch (error) {
      console.error("Error clearing chat:", error);
      res.status(500).json({ message: "Failed to clear chat" });
    }
  });

  // User Memory CRUD
  app.get("/api/memory", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      const category = req.query.category as string | undefined;
      const memories = await storage.getUserMemory(userId, category);
      res.json(memories);
    } catch (error) {
      console.error("Error fetching memory:", error);
      res.status(500).json({ message: "Failed to fetch memory" });
    }
  });

  app.post("/api/memory", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      const { category, title, content, source } = req.body;
      if (!category || !title || !content) {
        return res.status(400).json({ message: "Category, title, and content are required" });
      }
      const entry = await storage.createUserMemory({ userId, category, title, content, source });
      res.status(201).json(entry);
    } catch (error) {
      console.error("Error creating memory:", error);
      res.status(500).json({ message: "Failed to create memory" });
    }
  });

  app.delete("/api/memory/:id", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      const id = parseInt(req.params.id);
      await storage.deleteUserMemory(id, userId);
      res.status(204).send();
    } catch (error) {
      console.error("Error deleting memory:", error);
      res.status(500).json({ message: "Failed to delete memory" });
    }
  });

  // Recurring Obligations CRUD
  app.get("/api/recurring-obligations", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      const obligations = await storage.getRecurringObligations(userId);
      res.json(obligations);
    } catch (error) {
      console.error("Error fetching recurring obligations:", error);
      res.status(500).json({ message: "Failed to fetch recurring obligations" });
    }
  });

  app.post("/api/recurring-obligations", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      const { title, description, category, amount, frequency, nextDueDate, provider, autoRenew, cancellationNoticeDays, exitWindowStart, exitWindowEnd, penaltyForMissing, linkedContractId, notes } = req.body;
      if (!title || !category || !frequency) {
        return res.status(400).json({ message: "Title, category, and frequency are required" });
      }
      if (linkedContractId != null && (!Number.isInteger(linkedContractId) || !await storage.getContract(linkedContractId, userId))) {
        return res.status(404).json({ message: "Linked contract not found" });
      }
      const obligation = await storage.createRecurringObligation({
        userId,
        title,
        description,
        category,
        amount,
        frequency,
        nextDueDate: nextDueDate ? new Date(nextDueDate) : null,
        provider,
        autoRenew: autoRenew || false,
        cancellationNoticeDays,
        exitWindowStart: exitWindowStart ? new Date(exitWindowStart) : null,
        exitWindowEnd: exitWindowEnd ? new Date(exitWindowEnd) : null,
        penaltyForMissing,
        linkedContractId,
        notes,
      });
      res.status(201).json(obligation);
    } catch (error) {
      console.error("Error creating recurring obligation:", error);
      res.status(500).json({ message: "Failed to create recurring obligation" });
    }
  });

  app.patch("/api/recurring-obligations/:id", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      const id = parseInt(req.params.id);
      const parsed = insertRecurringObligationSchema.omit({ userId: true }).extend({
        nextDueDate: z.coerce.date().nullable().optional(),
        exitWindowStart: z.coerce.date().nullable().optional(),
        exitWindowEnd: z.coerce.date().nullable().optional(),
      }).partial().strict().safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ message: "Provide valid obligation fields; ownership and record IDs cannot be changed." });
      const updates = parsed.data;
      if (updates.linkedContractId != null && !await storage.getContract(updates.linkedContractId, userId)) {
        return res.status(404).json({ message: "Linked contract not found" });
      }
      const updated = await storage.updateRecurringObligation(id, userId, updates);
      if (!updated) {
        return res.status(404).json({ message: "Recurring obligation not found" });
      }
      res.json(updated);
    } catch (error) {
      console.error("Error updating recurring obligation:", error);
      res.status(500).json({ message: "Failed to update recurring obligation" });
    }
  });

  app.post("/api/recurring-obligations/:id/complete", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id < 1) return res.status(404).json({ message: "Recurring obligation not found" });

      const parsed = z.object({ expectedDueDate: z.coerce.date() }).strict().safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Refresh the obligation and confirm the scheduled due date before completing it." });
      }

      const current = await storage.getRecurringObligation(id, userId);
      if (!current) return res.status(404).json({ message: "Recurring obligation not found" });
      if (current.status !== "active") {
        return res.status(409).json({ message: "Only active recurring obligations can be completed." });
      }
      if (!current.nextDueDate) {
        return res.status(400).json({ message: "Set a next due date before completing this occurrence." });
      }
      if (current.nextDueDate.getTime() !== parsed.data.expectedDueDate.getTime()) {
        return res.status(409).json({ message: "This occurrence changed. Refresh the item and try again." });
      }

      const nextDueDate = advanceRecurringDate(current.nextDueDate, current.frequency);
      if (!nextDueDate) {
        return res.status(400).json({ message: "Use a supported recurrence of weekly, monthly, quarterly, or yearly." });
      }
      const nextExitWindowStart = current.exitWindowStart
        ? advanceRecurringDate(current.exitWindowStart, current.frequency)
        : null;
      const nextExitWindowEnd = current.exitWindowEnd
        ? advanceRecurringDate(current.exitWindowEnd, current.frequency)
        : null;
      if ((current.exitWindowStart && !nextExitWindowStart) || (current.exitWindowEnd && !nextExitWindowEnd)) {
        return res.status(400).json({ message: "Could not advance the saved cancellation window." });
      }

      const updated = await storage.advanceRecurringOccurrence(current, {
        nextDueDate,
        exitWindowStart: nextExitWindowStart,
        exitWindowEnd: nextExitWindowEnd,
      });
      if (!updated) {
        return res.status(409).json({ message: "This occurrence changed. Refresh the item and try again." });
      }
      res.json({ completedDueDate: current.nextDueDate, obligation: updated });
    } catch (error) {
      console.error("Error completing recurring occurrence:", error);
      res.status(500).json({ message: "Failed to advance recurring obligation" });
    }
  });

  app.delete("/api/recurring-obligations/:id", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      const id = parseInt(req.params.id);
      await storage.deleteRecurringObligation(id, userId);
      res.status(204).send();
    } catch (error) {
      console.error("Error deleting recurring obligation:", error);
      res.status(500).json({ message: "Failed to delete recurring obligation" });
    }
  });

  // --------------------------------------------
  // V1 Release - Sticky Features
  // --------------------------------------------

  // Notifications - list
  app.get("/api/notifications", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      const limit = parseInt(req.query.limit as string) || 50;
      const notifications = await storage.getNotifications(userId, limit);
      const unreadCount = await storage.getUnreadNotificationCount(userId);
      res.json({ notifications, unreadCount });
    } catch (error) {
      console.error("Error fetching notifications:", error);
      res.status(500).json({ message: "Failed to fetch notifications" });
    }
  });

  // Notifications - mark read
  app.patch("/api/notifications/:id/read", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      const id = parseInt(req.params.id);
      await storage.markNotificationRead(id, userId);
      res.json({ success: true });
    } catch (error) {
      console.error("Error marking notification read:", error);
      res.status(500).json({ message: "Failed to mark notification read" });
    }
  });

  // Notifications - mark all read
  app.post("/api/notifications/mark-all-read", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      await storage.markAllNotificationsRead(userId);
      res.json({ success: true });
    } catch (error) {
      console.error("Error marking all notifications read:", error);
      res.status(500).json({ message: "Failed to mark all notifications read" });
    }
  });

  // Notifications - generate deadline reminders on demand
  app.post("/api/notifications/generate-reminders", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      const alerts = await storage.getGuardianAlerts(userId);
      let created = 0;

      for (const item of [...alerts.urgent, ...alerts.dueSoon]) {
        const existing = await db.select({ id: notifications.id }).from(notifications).where(and(
          eq(notifications.userId, userId),
          eq(notifications.type, "deadline_reminder"),
          eq(notifications.relatedId, item.id),
          eq(notifications.relatedType, item.itemType || "obligation"),
          eq(notifications.isRead, false),
        )).limit(1);
        if (existing.length) continue;

        await storage.createNotification({
          userId,
          type: "deadline_reminder",
          title: item.title || "Upcoming Deadline",
          message: item.alertReason || "You have an upcoming deadline",
          relatedId: item.id,
          relatedType: item.itemType || "obligation",
        });
        created++;
      }

      res.json({ created });
    } catch (error) {
      console.error("Error generating reminders:", error);
      res.status(500).json({ message: "Failed to generate reminders" });
    }
  });

  // Favorites - list
  app.get("/api/favorites", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      const favorites = await storage.getFavorites(userId);
      res.json(favorites);
    } catch (error) {
      console.error("Error fetching favorites:", error);
      res.status(500).json({ message: "Failed to fetch favorites" });
    }
  });

  // Favorites - check
  app.get("/api/favorites/:contractId", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      const contractId = parseInt(req.params.contractId);
      const isFav = await storage.isFavorite(userId, contractId);
      res.json({ isFavorite: isFav });
    } catch (error) {
      console.error("Error checking favorite:", error);
      res.status(500).json({ message: "Failed to check favorite" });
    }
  });

  // Favorites - add
  app.post("/api/favorites", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      const { contractId } = req.body;
      if (!contractId) {
        return res.status(400).json({ message: "Contract ID is required" });
      }
      if (!await storage.getContract(contractId, userId)) {
        return res.status(404).json({ message: "Contract not found" });
      }
      const favorite = await storage.addFavorite({ userId, contractId });
      res.status(201).json(favorite);
    } catch (error) {
      console.error("Error adding favorite:", error);
      res.status(500).json({ message: "Failed to add favorite" });
    }
  });

  // Favorites - remove
  app.delete("/api/favorites/:contractId", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      const contractId = parseInt(req.params.contractId);
      await storage.removeFavorite(userId, contractId);
      res.status(204).send();
    } catch (error) {
      console.error("Error removing favorite:", error);
      res.status(500).json({ message: "Failed to remove favorite" });
    }
  });

  // Share links - create
  app.post("/api/share-links", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      const { contractId } = req.body;
      if (!contractId) {
        return res.status(400).json({ message: "Contract ID is required" });
      }

      const contract = await storage.getContract(contractId, userId);
      if (!contract || !contract.analysis) {
        return res.status(404).json({ message: "Contract not found or not analyzed" });
      }

      if (contract.status !== "completed" || !isAssessmentComplete(contract.analysis, contract.extractedText)) {
        return res.status(409).json({ message: "Analysis incomplete—no assessment available. Complete the analysis before sharing." });
      }
      const analysis = contract.analysis as any;
      const crypto = await import("crypto");
      const token = crypto.randomBytes(32).toString("hex");

      const summary = {
        contractName: contract.name,
        verdict: analysis.verdict?.verdict || "Unknown",
        riskScore: analysis.verdict?.riskScore || 0,
        topRisks: analysis.verdict?.topRisks?.map((r: any) => r.title) || [],
        keyPoints: [
          analysis.summary?.whatItIs || "",
          ...(analysis.summary?.userObligations?.slice(0, 2) || []),
        ].filter(Boolean),
        recommendation: analysis.verdict?.reasoning || analysis.overallAssessment || "",
      };

      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 days

      const link = await storage.createShareLink({
        userId,
        contractId,
        token,
        summary,
        expiresAt,
      });

      res.status(201).json(link);
    } catch (error) {
      console.error("Error creating share link:", error);
      res.status(500).json({ message: "Failed to create share link" });
    }
  });

  // Share links - list user's links
  app.get("/api/share-links", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      const links = await storage.getShareLinks(userId);
      res.json(links);
    } catch (error) {
      console.error("Error fetching share links:", error);
      res.status(500).json({ message: "Failed to fetch share links" });
    }
  });

  // Share links - public view (no auth required)
  app.get("/api/shared/:token", async (req: Request, res: Response) => {
    try {
      const { token } = req.params;
      const link = await storage.getShareLinkByToken(token);
      if (!link) {
        return res.status(404).json({ message: "Share link not found" });
      }
      if (link.expiresAt && new Date(link.expiresAt) < new Date()) {
        return res.status(410).json({ message: "Share link has expired" });
      }
      await storage.incrementShareLinkViews(token);
      res.json({ summary: link.summary, createdAt: link.createdAt, viewCount: (link.viewCount || 0) + 1 });
    } catch (error) {
      console.error("Error fetching shared summary:", error);
      res.status(500).json({ message: "Failed to fetch shared summary" });
    }
  });

  // Templates - list
  app.get("/api/templates", async (req: Request, res: Response) => {
    try {
      const templates = await storage.getTemplates();
      res.json(templates);
    } catch (error) {
      console.error("Error fetching templates:", error);
      res.status(500).json({ message: "Failed to fetch templates" });
    }
  });

  // Templates - single
  app.get("/api/templates/:id", async (req: Request, res: Response) => {
    try {
      const id = parseInt(req.params.id);
      const template = await storage.getTemplate(id);
      if (!template) {
        return res.status(404).json({ message: "Template not found" });
      }
      res.json(template);
    } catch (error) {
      console.error("Error fetching template:", error);
      res.status(500).json({ message: "Failed to fetch template" });
    }
  });

  // Templates - use template (creates contract from template)
  app.post("/api/templates/:id/use", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      const id = parseInt(req.params.id);
      const template = await storage.getTemplate(id);
      if (!template) {
        return res.status(404).json({ message: "Template not found" });
      }

      const contract = await storage.createContract({
        name: `${template.name} (from template)`,
        extractedText: template.content,
        industryMode: template.industryMode || "general",
        status: "analyzing",
        userId,
      });

      await analyzeContract(template.content, (template.industryMode || "general") as IndustryMode)
        .then(async (result) => {
          await storage.updateContractAnalysis(contract.id, result, "completed");
        })
        .catch(async (error) => {
          console.error("Template analysis failed:", error);
          await storage.updateContract(contract.id, userId, { status: "error" });
        });

      res.status(201).json(contract);
    } catch (error) {
      console.error("Error using template:", error);
      res.status(500).json({ message: "Failed to use template" });
    }
  });

  // Weekly Legal Health Digest - computed on demand
  app.get("/api/digest", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);

      const [alerts, contracts, recurringObs, legalScore, signedContracts] = await Promise.all([
        storage.getGuardianAlerts(userId),
        storage.getAllContracts(userId),
        storage.getRecurringObligations(userId),
        storage.getUserLegalScore(userId),
        storage.getSignedContracts(userId),
      ]);

      const activeRecurring = recurringObs.filter(r => r.status === "active");
      const recentContracts = contracts.filter(c => {
        const created = new Date(c.createdAt);
        const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
        return created >= weekAgo;
      });
      const coverage = await getMonitoringCoverage(userId);

      res.json({
        legalScore: assessedRiskScore(contracts),
        coverage,
        urgentAlerts: alerts.urgent.length,
        dueSoonAlerts: alerts.dueSoon.length,
        activeObligations: coverage.trackedObligations + coverage.manualItems,
        contractsAnalyzedThisWeek: recentContracts.filter(c => c.status === "completed").length,
        totalContracts: contracts.length,
        activeSignedContracts: signedContracts.filter(s => s.status === "active").length,
        upcomingDeadlines: [...alerts.urgent, ...alerts.dueSoon].slice(0, 10),
        autoRenewWarnings: activeRecurring.filter(r => r.autoRenew && r.exitWindowEnd).map(r => ({
          title: r.title,
          provider: r.provider,
          exitWindowEnd: r.exitWindowEnd,
          cancellationNoticeDays: r.cancellationNoticeDays,
        })),
      });
    } catch (error) {
      console.error("Error generating digest:", error);
      res.status(500).json({ message: "Failed to generate digest" });
    }
  });

  // Contract version comparison (re-analysis)
  app.get("/api/contracts/:id/versions", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const id = parseInt(req.params.id);
      const userId = getUserId(req);
      const contract = await storage.getContract(id, userId);
      if (!contract) {
        return res.status(404).json({ message: "Contract not found" });
      }

      const allContracts = await storage.getAllContracts(userId);
      const versions = getContractVersionFamily(allContracts, id);

      res.json(versions);
    } catch (error) {
      console.error("Error fetching versions:", error);
      res.status(500).json({ message: "Failed to fetch versions" });
    }
  });

  app.get("/api/account/settings", isAuthenticated, async (req, res) => {
    try {
      const userId = getUserId(req);
      const [settings] = await db.select().from(userSettings).where(eq(userSettings.userId, userId)).limit(1);
      const [contracts, scans, signed] = await Promise.all([
        storage.getAllContracts(userId), storage.getQuickScans(userId), storage.getSignedContracts(userId),
      ]);
      let emailStatus: "configured" | "not_configured" | "unavailable";
      try { emailStatus = await isEmailConfigured() ? "configured" : "not_configured"; }
      catch { emailStatus = "unavailable"; }
      res.json({
        notificationsEnabled: settings?.notificationsEnabled !== "false",
        isAdmin: isAdminUser(userId),
        emailStatus,
        scheduledEmailReminders: false,
        usage: { savedContracts: contracts.length, completedAssessments: contracts.filter(c => c.status === "completed").length, savedScans: scans.length, signedContracts: signed.length },
      });
    } catch { res.status(503).json({ message: "Could not load account settings. Please retry." }); }
  });

  app.patch("/api/account/settings", isAuthenticated, async (req, res) => {
    const parsed = z.object({ notificationsEnabled: z.boolean() }).strict().safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Provide a notification preference." });
    try {
      const userId = getUserId(req);
      await db.transaction(async tx => {
        await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update");
        const [existing] = await tx.select().from(userSettings).where(eq(userSettings.userId, userId)).limit(1);
        const value = String(parsed.data.notificationsEnabled);
        if (existing) await tx.update(userSettings).set({ notificationsEnabled: value }).where(eq(userSettings.userId, userId));
        else await tx.insert(userSettings).values({ userId, notificationsEnabled: value });
      });
      res.json(parsed.data);
    } catch { res.status(503).json({ message: "Your notification preference was not saved. Please retry." }); }
  });

  // ── Email / SMTP configuration (server-authorized administrators only) ──

  // Get current SMTP config (passwords masked)
  app.get("/api/admin/email-config", isAuthenticated, requireAdmin, async (req: Request, res: Response) => {
    try {
      const config = await getSmtpConfig();
      res.json({
        SMTP_HOST: config.SMTP_HOST || process.env.SMTP_HOST || "",
        SMTP_PORT: config.SMTP_PORT || process.env.SMTP_PORT || "587",
        EMAIL_FROM: config.EMAIL_FROM || process.env.EMAIL_FROM || "",
        usernameConfigured: !!(config.SMTP_USER || process.env.SMTP_USER),
        passwordConfigured: !!(config.SMTP_PASS || process.env.SMTP_PASS),
        savedCredentialsConfigured: !!(config.SMTP_USER || config.SMTP_PASS),
        environmentCredentialsConfigured: !!(process.env.SMTP_USER || process.env.SMTP_PASS),
        configured: await isEmailConfigured(),
        testEmailCooldownSeconds: await getActiveTestEmailCooldownSeconds(getUserId(req)),
      });
    } catch (error) {
      res.status(500).json({ message: "Failed to load email configuration" });
    }
  });

  app.delete("/api/admin/email-config/credentials", isAuthenticated, requireAdmin, async (_req: Request, res: Response) => {
    try {
      const removed = await removeSavedSmtpCredentials();
      res.json({
        removed,
        environmentCredentialsConfigured: !!(process.env.SMTP_USER || process.env.SMTP_PASS),
      });
    } catch {
      res.status(500).json({ message: "Failed to remove saved SMTP credentials" });
    }
  });

  // Save SMTP config
  app.post("/api/admin/email-config", isAuthenticated, requireAdmin, async (req: Request, res: Response) => {
    try {
      const fields = z.object({
        SMTP_HOST: z.string().trim().min(1).max(253).refine(isValidSmtpHostname),
        SMTP_PORT: z.string().regex(/^\d+$/).refine(v => Number(v) >= 1 && Number(v) <= 65535),
        SMTP_USER: z.string().max(320).refine(v => !/[\r\n]/.test(v)),
        SMTP_PASS: z.string().max(4096),
        EMAIL_FROM: z.string().trim().email(),
      }).strict().safeParse(req.body);
      if (!fields.success) return res.status(400).json({ message: "Enter a valid SMTP host, port, username, and sender email. Leave saved credentials blank to keep them." });
      const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, EMAIL_FROM } = fields.data;
      try {
        await resolvePublicSmtpDestination(SMTP_HOST, Number(SMTP_PORT));
      } catch (error) {
        if (error instanceof SmtpDnsTimeoutError) {
          return res.status(504).json({ message: error.message });
        }
        return res.status(400).json({
          message: "Use a public SMTP host that resolves only to public addresses, on port 25, 465, 587, or 2525.",
        });
      }
      const existing = await getSmtpConfig();
      await saveSmtpConfig({
        SMTP_HOST, SMTP_PORT, EMAIL_FROM,
        SMTP_USER: SMTP_USER || existing.SMTP_USER || "",
        SMTP_PASS: SMTP_PASS || existing.SMTP_PASS || "",
      });
      res.json({ message: "Email configuration saved" });
    } catch (error) {
      res.status(500).json({ message: "Failed to save email configuration" });
    }
  });

  // Send a test email to verify the configuration
  app.post("/api/admin/email-config/test", isAuthenticated, requireAdmin, async (req: Request, res: Response) => {
    const userId = getUserId(req);
    const recipient = z.object({ email: z.string().email().optional() }).strict().safeParse(req.body || {});
    if (!recipient.success) {
      return res.status(400).json({ message: "Test emails can only be sent to your own administrator account." });
    }

    let email: string | undefined;
    try {
      const [account] = await db.select({ email: users.email }).from(users).where(eq(users.id, userId));
      email = account?.email || undefined;
    } catch {
      return res.status(503).json({ message: "Could not verify your administrator email. Please retry." });
    }
    if (!email) return res.status(400).json({ message: "Recipient email is required" });
    if (recipient.data.email && recipient.data.email.toLowerCase() !== email.toLowerCase()) {
      return res.status(400).json({ message: "Test emails can only be sent to your own administrator account." });
    }

    let reservation;
    try {
      // Atomic database reservation prevents concurrent sends across server instances.
      reservation = await reserveTestEmailAttempt(userId);
    } catch (error) {
      console.error("Failed to reserve administrator test-email cooldown:", error);
      return res.status(503).json({ message: "Test email sending is temporarily unavailable. Please retry shortly." });
    }

    const { attempt } = reservation;
    if (!reservation.reserved) {
      const retryAfterSeconds = setRetryAfter(res, attempt.retryAfterSeconds);
      return res.status(429).json({
        message: attempt.inFlight
          ? `A test email is already being sent. Retry in ${retryAfterSeconds} seconds.`
          : `A test email was recently attempted. Retry in ${retryAfterSeconds} seconds.`,
        retryAfterSeconds,
      });
    }

    try {
      await sendEmail({
        to: email,
        subject: "RedlineIQ — SMTP test email",
        text: "Your RedlineIQ email configuration is working correctly.\n\nThis is a test message sent from your Settings page.",
        requireDelivery: true,
      });
      let cooldownSeconds = attempt.retryAfterSeconds;
      try {
        cooldownSeconds = await getTestEmailRetryAfterSeconds(userId, attempt.reservationId);
      } catch (error) {
        console.error("Failed to refresh administrator test-email cooldown display:", error);
      }
      res.json({ message: "Test email sent successfully", cooldownSeconds });
    } catch (error: any) {
      let remainingSeconds = attempt.retryAfterSeconds;
      try {
        remainingSeconds = await getTestEmailRetryAfterSeconds(userId, attempt.reservationId);
      } catch (cooldownError) {
        console.error("Failed to refresh administrator test-email retry time:", cooldownError);
      }
      const retryAfterSeconds = setRetryAfter(res, remainingSeconds);
      if (error instanceof SmtpDnsTimeoutError) {
        return res.status(504).json({
          message: `${error.message} Retry in ${retryAfterSeconds} seconds.`,
          retryAfterSeconds,
        });
      }
      res.status(502).json({
        message: `Email delivery failed. Check the SMTP host, port, credentials and sender settings. No delivery was confirmed. Retry in ${retryAfterSeconds} seconds.`,
        retryAfterSeconds,
      });
    } finally {
      try {
        await finishTestEmailAttempt(userId, attempt.reservationId);
      } catch (error) {
        // The cooldown still expires in the database; a failed release cannot allow a duplicate send.
        console.error("Failed to release administrator test-email in-flight marker:", error);
      }
    }
  });

  // Guardian alerts
  app.get("/api/guardian-alerts", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = getUserId(req);
      const alerts = await storage.getGuardianAlerts(userId);
      res.json(alerts);
    } catch (error) {
      console.error("Error fetching guardian alerts:", error);
      res.status(500).json({ message: "Failed to fetch guardian alerts" });
    }
  });

  return httpServer;
}
