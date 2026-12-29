/**
 * The interfaces between the daemon's layers:
 *
 * ```
 * AI app ──stdio──▶ thin process (src/thin/) ──ws /client──▶ daemon (src/daemon/)
 *                                                              ├─ command engine (src/commands/, src/tools/) ── uses a BrowserBackend
 *                                                              └─ relay (src/relay/): HTTP + WS server, the extension connection and the CDP bridge,
 *                                                                 which together implement BrowserBackend for the engine
 * ```
 *
 * The extension's side of the relay protocol is `@browsermcp/protocol`.
 */
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import type { CDPSession, Page } from "playwright-core";

import type { AppInfo, ExposedTab } from "@browsermcp/protocol";

export type { AppInfo, ExposedTab };

// --- Daemon ↔ thin process (`WS /client?token=`) ---

/** Bumped on breaking changes between the thin process and the daemon. A thin process newer than the daemon replaces it (`POST /shutdown`) */
export const CLIENT_PROTOCOL_VERSION = 1;

/** `~/.browsermcp/identity.json` (0600): the daemon's ECDSA P-256 key pair (`PAIRING_KEY_ALGORITHM` in `@browsermcp/protocol`), made on first start and kept across restarts and updates, so the extension's pairing survives them. Separate from `daemon.json`, which is rewritten on each start */
export type DaemonIdentity = {
  /** Base64 SPKI (DER) */
  publicKey: string;
  /** PKCS #8 PEM */
  privateKey: string;
};

/** `~/.browsermcp/daemon.json` (directory 0700, file 0600), written by the daemon once it listens */
export type DaemonInfo = {
  port: number;
  pid: number;
  /** The daemon's package version */
  version: string;
  /** Required on `/client`, `/cdp` and `/shutdown` */
  token: string;
};

/** Optional capabilities an AI app turns on with `--caps <list>`, per session */
export type Capability = "cdp";

/** Sent by the thin process right after connecting */
export type ClientHello = {
  type: "hello";
  protocol: number;
  /** The thin process's package version */
  version: string;
  /** The MCP client (`initialize`'s `clientInfo`), which names the session's app and tab group */
  client: { name: string; title?: string; version?: string };
  capabilities: Capability[];
  pid: number;
  /** The thin process's `BROWSER_MCP_EXTENSION_IDS`: the daemon allows these extensions on `/extension` too, so a changed MCP config doesn't need the daemon restarted. Whoever holds the token already controls the browser */
  extensionIds?: string[];
  /** The thin process was connected to a daemon before, which has exited: the browser that was connected to it is on its way too */
  reconnect?: boolean;
};

export type DaemonWelcome = {
  type: "welcome";
  protocol: number;
  version: string;
  sessionId: string;
};

/**
 * After hello/welcome, both sides send JSON-RPC-style frames: `{ id, method, params }` requests and `{ id, result }` / `{ id, error: { message } }` responses. Either side may send requests.
 */
export type ClientToDaemonMethods = {
  /** The tool definitions, from the daemon, so every thin process sees the newest tools */
  "tools/list": { params: Record<string, never>; result: { tools: Tool[] } };
  "tools/call": {
    params: { name: string; arguments?: Record<string, unknown> };
    result: CallToolResult;
  };
};

/** The daemon asks the thin process to touch files, since the thin process runs where the AI app does (and its paths are the AI app's) */
export type DaemonToClientMethods = {
  /** For `upload`: resolves a file path (same rules as `readFile`), checks that it exists and is readable, and returns its absolute path so Chromium can attach it directly with `DOM.setFileInputFiles` without sending the file bytes over WebSockets (a thin process before 2.6 doesn't implement it, and the daemon falls back to `readFile`) */
  resolveFile: {
    params: { path: string };
    result: { path: string };
  };
  /** For `upload`: reads a file anywhere on the machine. `~` is the home directory, and relative paths resolve against the first of the AI app's MCP roots (`roots/list`, or the working directory when the client has none) */
  readFile: {
    params: { path: string };
    result: { name: string; mimeType: string; base64: string };
  };
  /** For `screenshot --path`, `pdf` and `download`: writes a file (paths as for `readFile`) and returns its absolute path. With `exclusive`, fails with EEXIST rather than overwrite a file (a thin process before 2.5 ignores it and overwrites) */
  writeFile: {
    params: { path: string; base64: string; exclusive?: boolean };
    result: { path: string };
  };
};

export type RpcRequest = { id: number; method: string; params?: unknown };
export type RpcResponse =
  | { id: number; result: unknown }
  | { id: number; error: { message: string } };

// --- Command engine ↔ relay (in the daemon) ---

/** A tab as the backend reports it: `tabId` is the backend's public ID, unique across browsers (Chrome's own tab IDs mean something only within one browser), and `browser` the ID of the browser it's in (`BrowserSummary.id`) */
export type BackendTab = ExposedTab & { browser: string };

/** A browser (Chrome profile) the daemon knows: connected now, or connected earlier while it ran (it keeps its tabs' IDs when it reconnects) */
export type BrowserSummary = {
  /** The daemon's ID for it, e.g. `b2`, stable while the daemon runs */
  id: string;
  /** The name the user gave the profile in the popup, else the daemon's (`Chrome`, `Chrome 2`) */
  label: string;
  connected: boolean;
  /** `pending` while it waits for **Allow** */
  pairing: "paired" | "pending";
  paused: boolean;
  /** How many tabs it reports */
  tabs: number;
  /** When one of its windows last gained focus (ms since the epoch), if it said */
  lastFocusedAt?: number;
  /** When it last connected (ms since the epoch) */
  connectedAt: number;
  /** Connected, paired and not paused */
  usable: boolean;
  /** Where `createTab()` opens tabs when no browser is named: the usable browser focused last, else the one connected last */
  default: boolean;
};

/** What the command engine needs from the browser, implemented by the relay (extension connection + CDP bridge + Playwright `connectOverCDP`), and in tests by a launched Chromium */
export interface BrowserBackend {
  /** Whether an extension is connected (and speaks our protocol) */
  readonly connected: boolean;
  /** A message for the model when no usable extension is connected, else null: `NO_EXTENSION_MESSAGE`, `pairingRequiredMessage(code)` while the extension waits for **Allow**, another browser… */
  unavailableReason(): string | null;
  /** Waits briefly for a browser when it's expected any moment: right after the daemon started or a browser disconnected (it reconnects within seconds), or right after one connected, until it reports its state. With `tabId`, for that tab's browser. Resolves at once otherwise. Call it before `unavailableReason()` */
  whenReady?(tabId?: number | null): Promise<void>;
  /** The user pressed Stop (or Cancel on the debugging bar) in every connected browser */
  readonly paused: boolean;
  /** The browsers it knows, connected or not, in the order they first connected */
  browsers(): BrowserSummary[];
  /** The tabs the connected browsers report */
  tabs(): BackendTab[];
  /** The tab with this ID, waiting briefly for one its browser doesn't list yet: it reports a new tab a moment after it appears. Throws the message the model should see for a tab of a browser that's away */
  findTab(tabId: number): Promise<BackendTab | undefined>;
  /** Whether the tab is known to be closed: its browser is connected and paired and doesn't report it. False while its browser is away (e.g. its service worker restarting) or waits for **Allow**, which doesn't mean the tab closed */
  tabClosed(tabId: number): boolean;

  /** Opens a background tab in the app's group, in `browser` (a `BrowserSummary.id`), or by default in the usable browser focused last. Doesn't attach the debugger */
  createTab(options: {
    url?: string;
    app: AppInfo;
    browser?: string;
  }): Promise<number>;
  closeTab(tabId: number): Promise<void>;
  activateTab(tabId: number): Promise<void>;
  /** Puts a tab in the app's group, or out of any with `null` */
  groupTab(tabId: number, app: AppInfo | null): Promise<void>;
  /** Reports which app acted last (the badge's color), to `browser`, or by default to the browser `createTab()` would use */
  noteActivity(appId: string, browser?: string): void;

  /**
   * Claims the tab: attaches the debugger (if needed), announces it to Playwright as a target, and returns its Page. Idempotent. Only claimed tabs are CDP targets (decision 6)
   */
  page(tabId: number): Promise<Page>;
  /** A raw CDP session of its own on a claimed tab, for `cdp` (`--caps cdp`). Domain enables are counted per session, so disabling one here doesn't break Playwright's session */
  cdpSession(tabId: number): Promise<CDPSession>;
  /** Releases a claimed tab: Playwright sees it detach, and the debugger detaches. The tab stays open */
  release(tabId: number): Promise<void>;
  isClaimed(tabId: number): boolean;

  on<E extends keyof BackendEvents>(
    event: E,
    listener: (data: BackendEvents[E]) => void,
  ): () => void;
}

export type BackendEvents = {
  /** The tab list or `paused` changed */
  state: { tabs: BackendTab[]; paused: boolean; pairing: "paired" | "pending" };
  /** The user dragged a tab into an app's group, or out of it */
  tabAssigned: { tabId: number; appId: string | null };
  /** A page opened a tab */
  tabOpened: { tabId: number; openerTabId: number; url: string };
  /** A claimed tab was released by something other than `release()` (the tab closed, the debugger detached, the extension disconnected, Stop) */
  released: { tabId: number; reason: string };
  /** A browser connected or disconnected: `connected` is whether any is connected now */
  connection: { connected: boolean };
};

/** A session: one thin process (one AI app's MCP server) */
export type SessionInfo = {
  id: string;
  app: AppInfo;
  capabilities: Capability[];
  /** Reverse calls to the session's thin process */
  io: SessionIO;
};

export interface SessionIO {
  /** Resolves a local file path for `upload` and verifies it is readable. Returns `null` when the thin process doesn't support it and the caller should fall back to `readFile` */
  resolveFile?(path: string): Promise<string | null>;
  readFile(
    path: string,
  ): Promise<{ name: string; mimeType: string; buffer: Buffer }>;
  writeFile(
    path: string,
    data: Buffer,
    options?: { exclusive?: boolean },
  ): Promise<string>;
}

/** The `browser` tool and its sessions. Created once per daemon */
export interface CommandEngine {
  /** The MCP tool definitions (just `browser`), for the session's capabilities */
  tools(sessionId: string): Tool[];
  /** The MCP server's `instructions` */
  instructions(): string;
  openSession(session: SessionInfo): void;
  /** Ends a session: releases its tabs (they stay open) */
  closeSession(sessionId: string): Promise<void>;
  callTool(
    sessionId: string,
    name: string,
    args: Record<string, unknown> | undefined,
    options?: { signal?: AbortSignal },
  ): Promise<CallToolResult>;
  /** Whether any call is in flight (a newer thin process waits for none before replacing the daemon) */
  busy(): boolean;
}

export type CreateCommandEngine = (options: {
  backend: BrowserBackend;
  /** Releases claimed tabs idle this long (10 minutes by default) */
  idleReleaseMs?: number;
  log?: (...args: unknown[]) => void;
}) => CommandEngine;
