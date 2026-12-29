/**
 * CDP commands the extension never relays, whatever the daemon asks, because they reach beyond the attached page: other sites' storage, other tabs and targets, and requests to any URL with the user's cookies. Playwright's page handling and the daemon's commands don't need them: `Network.loadNetworkResource` is only for the bodies of prefetch and service worker responses, and `Network.clearBrowserCache` when routing stops, none of which the engine uses. Raw `cdp` (`--caps cdp`) gets the same refusal.
 *
 * Cookie commands (`Network.*Cookie*` and `Storage.*Cookies`) are separate. They stay refused until the user clicks **Allow cookies** in the popup. That choice is stored, and afterwards those commands are relayed as asked, including other sites' cookies and HttpOnly ones.
 */
const DENIED_METHODS = new Set([
  "Network.clearBrowserCache",
  // Fetches any URL with the user's cookies, without CORS
  "Network.loadNetworkResource",
  // Other tabs and targets, and the browser itself (`chrome.debugger` refuses some of these, but not all, and not in every Chromium)
  "Target.attachToTarget",
  "Target.attachToBrowserTarget",
  "Target.activateTarget",
  "Target.closeTarget",
  "Target.createTarget",
  "Target.createBrowserContext",
  "Target.disposeBrowserContext",
  "Target.exposeDevToolsProtocol",
  "Target.getTargets",
  "Target.sendMessageToTarget",
  "Target.setDiscoverTargets",
  "Target.setRemoteLocations",
]);

/** Domains that take any origin or storage key as a parameter: storage, IndexedDB, Cache Storage and local storage of other sites. Cookie methods of `Storage` are listed separately */
const DENIED_DOMAINS = new Set([
  "Storage",
  "IndexedDB",
  "CacheStorage",
  "DOMStorage",
]);

/**
 * Cookie reads and writes. Refused until **Allow cookies**, then relayed with whatever URLs the daemon asks for
 */
const COOKIE_METHODS = new Set([
  "Network.getAllCookies",
  "Network.getCookies",
  "Network.setCookie",
  "Network.setCookies",
  "Network.deleteCookies",
  "Network.clearBrowserCookies",
  "Storage.getCookies",
  "Storage.setCookies",
  "Storage.clearCookies",
]);

const OTHER_SITES = (method: string) =>
  `Browser MCP doesn't allow ${method}: it reaches other sites or tabs`;

/** Why a cookie command is refused before the user clicks **Allow cookies** */
export function cookiesAllowMessage(method: string): string {
  return `Browser MCP doesn't allow ${method} until you click Allow cookies in the Browser MCP popup. That choice is remembered`;
}

/** Whether this CDP command reads or writes cookies */
export function isCookieCdpMethod(method: string): boolean {
  return COOKIE_METHODS.has(method);
}

/**
 * Why the extension refuses this CDP command, or `null` when it relays it.
 * `cookiesAllowed` is the stored **Allow cookies** choice
 */
export function getDeniedCdpMessage(
  method: string,
  options?: { cookiesAllowed?: boolean },
): string | null {
  if (isCookieCdpMethod(method)) {
    return options?.cookiesAllowed ? null : cookiesAllowMessage(method);
  }
  const domain = method.split(".")[0];
  if (DENIED_METHODS.has(method) || DENIED_DOMAINS.has(domain)) {
    return OTHER_SITES(method);
  }
  return null;
}

/** The URL a command navigates to, for the commands that take one */
export function getNavigationUrl(
  method: string,
  params: unknown,
): string | null {
  if (method !== "Page.navigate") {
    return null;
  }
  const url = (params as { url?: unknown } | undefined)?.url;
  return typeof url === "string" ? url : "";
}
