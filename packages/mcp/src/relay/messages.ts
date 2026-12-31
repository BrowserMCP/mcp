/** Messages for the model (and the user reading along) about the browser connection, kept together so the engine and the relay word things the same way. `NO_EXTENSION_MESSAGE` and `pairingRequiredMessage()` are in `@browsermcp/protocol`, shared with the extension */

const HOME_PAGE = "https://browsermcp.io";

export const PAUSED_MESSAGE =
  "The user paused Browser MCP. Ask them to click Resume in its popup";

export const UPDATE_EXTENSION_MESSAGE = `The Browser MCP extension is outdated. Update it: open chrome://extensions, turn on Developer mode and click Update, then accept the new permission Chrome asks for. Steps: ${HOME_PAGE}`;

export const UPDATE_SERVER_MESSAGE = `The Browser MCP extension is newer than this server. Use @browsermcp/mcp@latest in the AI app's MCP config and restart the AI app. Steps: ${HOME_PAGE}`;

/** A tab or browser named by an agent belongs to a browser (profile) that isn't connected now */
export function browserDisconnectedMessage(label: string): string {
  return `${label} disconnected from Browser MCP. It reconnects by itself while it's open; meanwhile use a tab of another browser (\`tab list\`, \`browser list\`)`;
}

export function noSuchBrowserMessage(name: string): string {
  return `There's no browser ${JSON.stringify(name)}. Run \`browser list\``;
}

export function ambiguousBrowserMessage(name: string, ids: string[]): string {
  return `Several browsers are named ${JSON.stringify(name)}: use an ID (${ids.join(", ")}) from \`browser list\``;
}

/** The reason `anotherBrowser` closes a browser with, when `MAX_BROWSERS` are connected */
export function tooManyBrowsersReason(max: number): string {
  return `Browser MCP is connected to ${max} browsers already`;
}

export function rejectedExtensionMessage(extensionId: string): string {
  return `The extension ${extensionId} tried to connect but isn't allowed. If it's a development build, add its ID to BROWSER_MCP_EXTENSION_IDS (comma-separated) in the AI app's MCP config for @browsermcp/mcp and restart the AI app or reconnect the MCP server`;
}

/** No browser is connected here, but another daemon answers on `port`: the extension connects to one daemon, the first that answers on `RELAY_PORTS` */
export function otherDaemonMessage(port: number): string {
  return `No browser is connected to this Browser MCP server. Another one is running on port ${port}, and the browser may be connected to that one instead. It normally exits by itself within a minute: try again then. If it doesn't, ask the user to quit the process that listens on port ${port}, and the browser connects here by itself. If the Browser MCP extension isn't installed: ${HOME_PAGE}`;
}

export function pageTimeoutMessage(
  tabId: number | undefined,
  timeoutMs: number,
): string {
  const label = tabId === undefined ? "The tab" : `Tab ${tabId}`;
  return `${label} didn't become ready in time (${timeoutMs} ms)`;
}

export const TAB_DETACHED_MESSAGE =
  "The tab detached from the debugger before it was ready, so Browser MCP let it go. Another extension on the page may keep putting its frame back. Try again, or use another tab";

/** `browser`: the tab's browser's label, while several are connected */
export function noSuchTabMessage(tabId: number, browser?: string): string {
  return `There's no tab ${tabId} in ${browser ?? "the connected browser"}. Run \`tab list\``;
}
