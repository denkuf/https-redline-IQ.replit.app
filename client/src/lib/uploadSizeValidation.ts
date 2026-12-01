import { MAX_UPLOAD_FILE_SIZE_BYTES, MAX_UPLOAD_FILE_SIZE_LABEL } from "@shared/uploadLimits";

export type UploadCandidate = Pick<File, "name" | "size">;

export function getOversizedFileMessage(file: UploadCandidate): string | null {
  if (file.size <= MAX_UPLOAD_FILE_SIZE_BYTES) return null;
  const actualSize = (Math.ceil(file.size / (1024 * 1024) * 100) / 100).toFixed(2);
  return `"${file.name}" is ${actualSize} MB. Each file must be ${MAX_UPLOAD_FILE_SIZE_LABEL} or smaller. Choose a smaller file.`;
}

export function partitionUploadFiles<T extends UploadCandidate>(files: T[]) {
  const accepted: T[] = [];
  const oversized: T[] = [];
  for (const file of files) {
    if (file.size > MAX_UPLOAD_FILE_SIZE_BYTES) oversized.push(file);
    else accepted.push(file);
  }
  return { accepted, oversized };
}

export function mergeSelectedFiles<T extends UploadCandidate>(
  current: T[],
  incoming: T[],
  maximumCount = Number.MAX_SAFE_INTEGER,
): T[] {
  const existing = new Set(current.map(file => `${file.name}\0${file.size}`));
  const fresh = incoming.filter(file => {
    const key = `${file.name}\0${file.size}`;
    if (existing.has(key)) return false;
    existing.add(key);
    return true;
  });
  return [...current, ...fresh].slice(0, maximumCount);
}
