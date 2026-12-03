import { createRequire } from "module";
const _require = createRequire(import.meta.url);
const pdfParse: (buffer: Buffer, options?: object) => Promise<{ text: string; numpages: number }> =
  _require("pdf-parse/lib/pdf-parse.js");
import * as mammoth from "mammoth";
import { extractTextFromImage } from "./ai";
import { sanitizeContractName } from "@shared/contractNaming";

export interface ParseResult {
  text: string;
  lowQuality: boolean;
}

export class UnreadableUploadError extends Error {
  readonly code = "UPLOAD_UNREADABLE";

  constructor(filename: string, reason: "empty" | "parse") {
    const safeFilename = filename.replace(/[\r\n"]/g, "").slice(0, 120) || "the uploaded file";
    const guidance = reason === "empty"
      ? "No readable text was found. If this is a scanned PDF, upload a clear JPG or PNG of the page, or paste the text instead."
      : "The file may be damaged or unreadable. Try saving it again as a PDF or DOCX, upload a clear JPG or PNG, or paste the text instead.";
    super(`We couldn't read text from "${safeFilename}". ${guidance} Your other entered text is still here.`);
    this.name = "UnreadableUploadError";
  }
}

function assessOcrQuality(text: string): boolean {
  if (!text || text.length < 500) return false;
  const chars = text.length;
  const words = text.split(/\s+/).filter(w => /[a-zA-Z]{2,}/.test(w));
  if (words.length < 20) return false;
  const wordsPerThousandChars = (words.length / chars) * 1000;
  return wordsPerThousandChars < 30;
}

export async function parseFile(buffer: Buffer, mimetype: string, filename: string): Promise<string> {
  const result = await parseFileWithQuality(buffer, mimetype, filename);
  return result.text;
}

export async function parseFileWithQuality(buffer: Buffer, mimetype: string, filename: string): Promise<ParseResult> {
  let text: string;
  let lowQuality = false;
  try {
    if (mimetype === "application/pdf") {
      text = await parsePdf(buffer);
    } else if (
      mimetype === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
      mimetype === "application/msword" ||
      filename.toLowerCase().endsWith(".docx") ||
      filename.toLowerCase().endsWith(".doc")
    ) {
      text = await parseDocx(buffer);
    } else if (mimetype.startsWith("image/")) {
      text = await parseImage(buffer, mimetype);
      lowQuality = assessOcrQuality(text);
    } else {
      text = buffer.toString("utf-8");
    }
  } catch (error) {
    if (error instanceof UnreadableUploadError) throw error;
    throw new UnreadableUploadError(filename, "parse");
  }

  if (!text.trim()) throw new UnreadableUploadError(filename, "empty");
  return { text, lowQuality };
}

async function parsePdf(buffer: Buffer): Promise<string> {
  try {
    const data = await pdfParse(buffer);
    return data.text || "";
  } catch (error) {
    console.error("PDF parsing error:", error);
    throw new Error("Failed to parse PDF file");
  }
}

async function parseDocx(buffer: Buffer): Promise<string> {
  try {
    const result = await mammoth.extractRawText({ buffer });
    return result.value || "";
  } catch (error) {
    console.error("DOCX parsing error:", error);
    throw new Error("Failed to parse Word document");
  }
}

async function parseImage(buffer: Buffer, mimetype: string): Promise<string> {
  try {
    return await extractTextFromImage(buffer, mimetype);
  } catch (error) {
    console.error("Image OCR error:", error);
    throw new Error("Failed to extract text from image");
  }
}

function isGenericContractName(value: string): boolean {
  return /^(?:untitled(?:\s+contract)?|document|file|scan|image|upload|pasted text|contract|agreement)$/i.test(value);
}

function extractDocumentHeading(text: string): string | undefined {
  for (const line of text.split(/\r?\n/).slice(0, 20)) {
    const candidate = sanitizeContractName(
      line.trim()
        .replace(/^#{1,6}\s*/, "")
        .replace(/^\[FILE:\s*.+\]\s*$/i, "")
        .replace(/^\(?\d{1,3}[.)]\s*/, "")
        .replace(/^[IVXLCDM]{1,8}[.)]\s*/i, ""),
    );
    if (
      candidate.length >= 5
      && candidate.length <= 90
      && !isGenericContractName(candidate)
      && !/[.!?]$/.test(candidate)
      && !/\b(?:is entered into|is made between|shall mean|hereby agrees)\b/i.test(candidate)
      && /\b(?:agreement|contract|lease|amendment|terms of service|statement of work|order form|non[- ]disclosure|nda|license|licence|policy|notice)\b/i.test(candidate)
    ) {
      return candidate;
    }
  }
  return undefined;
}

function filenameContractName(filename?: string): string | undefined {
  if (!filename) return undefined;
  const candidate = sanitizeContractName(
    filename.replace(/\.[^/.]+$/, "").replace(/[_-]+/g, " "),
  );
  return candidate.length >= 3 && !isGenericContractName(candidate) ? candidate : undefined;
}

export function generateContractName(text: string, filename?: string, explicitName?: string): string {
  const requestedName = explicitName ? sanitizeContractName(explicitName) : "";
  if (requestedName) return requestedName;

  return extractDocumentHeading(text)
    || filenameContractName(filename)
    || "Contract Review";
}
