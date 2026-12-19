/** How many sites Settings keeps. The newest stay. */
const COOKIE_SITES_MAX = 20;

/**
 * Hosts named by a cookie command: `urls`, `url`, `domain`, and each cookie's `url` or `domain`.
 * Empty when the command names none, such as `Network.getAllCookies`.
 */
export function explicitCookieHosts(params: unknown): string[] {
  const hosts = new Set<string>();
  const record = isRecord(params) ? params : {};
  if (Array.isArray(record.urls)) {
    for (const url of record.urls) {
      addUrl(hosts, url);
    }
  }
  addUrl(hosts, record.url);
  addDomain(hosts, record.domain);
  if (Array.isArray(record.cookies)) {
    for (const cookie of record.cookies) {
      if (!isRecord(cookie)) {
        continue;
      }
      addUrl(hosts, cookie.url);
      addDomain(hosts, cookie.domain);
    }
  }
  return [...hosts];
}

/**
 * Hosts a cookie command asks about. When it names none (`Network.getAllCookies`), the tab's host is used.
 */
export function hostsFromCookieCommand(
  params: unknown,
  tabUrl: string,
): string[] {
  const hosts = explicitCookieHosts(params);
  if (hosts.length > 0) {
    return hosts;
  }
  const fallback = new Set<string>();
  addUrl(fallback, tabUrl);
  return [...fallback];
}

/**
 * Whether a cookie command still needs **Allow cookies**. A removed site blocks commands that name it.
 * A command that names no site (`Network.getAllCookies`) is blocked while any site is removed, because it reads every site.
 */
export function hostsNeedAllow(hosts: string[], revoked: string[]): boolean {
  if (revoked.length === 0) {
    return false;
  }
  if (hosts.length === 0) {
    return true;
  }
  const blocked = new Set(revoked);
  return hosts.some((host) => blocked.has(host));
}

/** Puts `hosts` first, drops duplicates, and keeps at most `COOKIE_SITES_MAX`. */
export function mergeCookieSites(current: string[], hosts: string[]): string[] {
  const next: string[] = [];
  const seen = new Set<string>();
  for (const host of [...hosts, ...current]) {
    const normalized = host.trim().toLowerCase();
    if (!normalized || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    next.push(normalized);
    if (next.length >= COOKIE_SITES_MAX) {
      break;
    }
  }
  return next;
}

function addUrl(hosts: Set<string>, value: unknown): void {
  if (typeof value !== "string" || value === "") {
    return;
  }
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return;
    }
    if (url.hostname) {
      hosts.add(url.hostname.toLowerCase());
    }
  } catch {
    // A domain without a scheme is still a site name (`x.com`).
    addDomain(hosts, value);
  }
}

function addDomain(hosts: Set<string>, value: unknown): void {
  if (typeof value !== "string") {
    return;
  }
  const host = value.trim().replace(/^\./, "").toLowerCase();
  if (
    host &&
    !host.includes("/") &&
    !host.includes(" ") &&
    host.includes(".")
  ) {
    hosts.add(host);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
