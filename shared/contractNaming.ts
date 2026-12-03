export const MAX_CONTRACT_NAME_LENGTH = 100;

export function sanitizeContractName(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_CONTRACT_NAME_LENGTH)
    .trim();
}

export function contractVersionNumber(version: number | null | undefined): number {
  return Number.isSafeInteger(version) && (version as number) > 0 ? version as number : 1;
}

export function contractBaseName(name: string, version?: number | null): string {
  const safeName = sanitizeContractName(name);
  const versionNumber = contractVersionNumber(version);
  if (versionNumber <= 1) return safeName;
  // Older versions were stored with this suffix in the title. Strip only the
  // exact version suffix so they remain readable beside the version badge.
  return safeName.replace(new RegExp(`\\s*\\(v${versionNumber}\\)$`, "i"), "").trim() || safeName;
}

export function contractExportTitle(name: string, version?: number | null): string {
  const versionNumber = contractVersionNumber(version);
  return `${contractBaseName(name, versionNumber)} — Version ${versionNumber}`;
}

export function contractExportFilename(
  name: string,
  version: number | null | undefined,
  suffix: string,
): string {
  const versionNumber = contractVersionNumber(version);
  const base = contractBaseName(name, versionNumber)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 80) || "Contract";
  const versionSuffix = versionNumber > 1 ? `_v${versionNumber}` : "";
  return `${base}${versionSuffix}_${suffix}`;
}
