/** How long `page()` waits for Playwright to see a claimed tab unless `pageTimeoutMs` or `BROWSER_MCP_PAGE_TIMEOUT_MS` says otherwise */
export const DEFAULT_PAGE_TIMEOUT_MS = 15_000;

/** A positive whole number of milliseconds that `setTimeout` can wait, or undefined for anything else */
export function parsePageTimeoutMs(value: unknown): number | undefined {
  const ms =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value)
        : NaN;
  return Number.isInteger(ms) && ms > 0 && ms <= 0x7fffffff ? ms : undefined;
}

/** `BROWSER_MCP_PAGE_TIMEOUT_MS`: how long `page()` waits for Playwright to see a claimed tab, in milliseconds */
export function pageTimeoutMsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): number | undefined {
  return parsePageTimeoutMs(env.BROWSER_MCP_PAGE_TIMEOUT_MS);
}
