/** Only report success when a clipboard method actually succeeds. */
export async function copyText(
  text: string,
  writeClipboard: ((text: string) => Promise<void>) | undefined,
  legacyCopy: (text: string) => boolean,
): Promise<void> {
  if (writeClipboard) {
    try {
      await writeClipboard(text);
      return;
    } catch {
      // Browsers may deny clipboard access; try the user-initiated fallback.
    }
  }
  try {
    if (legacyCopy(text)) return;
  } catch {
    // Present the same actionable error for unsupported or denied methods.
  }
  throw new Error("The browser could not copy these edits. Allow clipboard access and try again.");
}
