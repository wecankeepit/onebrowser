/** Card NU7: what onebrowser doesn't do on Windows yet, one sentence each, said where it would be used and once at the start. Questions are answered without any of it. */
export const NOT_ON_WINDOWS = {
  chrome: "onebrowser's own browser profiles aren't available on Windows yet.",
  windows: "Keeping browser windows in their place isn't available on Windows yet.",
  ocr: "Reading text out of pictures isn't available on Windows yet.",
  keys: "Keeping keys in onebrowser isn't available on Windows yet.",
} as const;

export const notYetWords = (platform: NodeJS.Platform = process.platform): string | null =>
  platform === "win32" ? `${Object.values(NOT_ON_WINDOWS).join(" ")} Questions are answered without them.` : null;
