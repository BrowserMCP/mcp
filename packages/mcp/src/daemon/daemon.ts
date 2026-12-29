import { randomBytes, randomUUID } from "node:crypto";
import net from "node:net";
import WebSocket from "ws";

import { RELAY_PORTS, RelayPaths } from "@browsermcp/protocol";

import {
  CLIENT_PROTOCOL_VERSION,
  type ClientHello,
  type ClientToDaemonMethods,
  type CommandEngine,
  type CreateCommandEngine,
  type DaemonToClientMethods,
  type DaemonWelcome,
} from "@/contracts";
import { appFromClient } from "@/daemon/app-info";
import { loadIdentity } from "@/daemon/identity";
import {
  fetchStatus,
  probeStatus,
  readDaemonInfo,
  removeDaemonInfo,
  writeDaemonInfo,
} from "@/daemon/info";
import {
  daemonInfoPath,
  devExtensionIdsPath,
  ensureHome,
} from "@/daemon/paths";
import { RelayBackend } from "@/relay/backend";
import { RELAY_HOST } from "@/relay/constants";
import {
  allowedExtensionIds,
  extensionIdsFromEnv,
  readDevExtensionIds,
} from "@/relay/extension-ids";
import { RelayServer } from "@/relay/server";
import type { Logger } from "@/utils/log";
import {
  errorMessage,
  RpcPeer,
  seconds,
  TOOL_CALL_TIMEOUT_MS,
} from "@/utils/rpc";

export type DaemonOptions = {
  /** `~/.browsermcp` (or a test's temp directory) */
  home: string;
  /** `--port`: only this port */
  port?: number;
  /** The ports to try in order when there's no `port` (`RELAY_PORTS`; tests pass their own) */
  ports?: readonly number[];
  version: string;
  createEngine: CreateCommandEngine;
  log: Logger;
  /** Exits this long after the last session leaves (10 minutes) */
  idleExitMs?: number;
  extensionIds?: readonly string[];
  /** How often it checks whether `daemon.json` names another daemon, which replaces this one (30 s) */
  supersededCheckMs?: number;
  /** How long starting waits for the daemon `daemon.json` names to answer, while its process runs (`BUSY_DAEMON_WAIT_MS`) */
  busyDaemonWaitMs?: number;
  /** `RelayBackendOptions.reconnectGraceMs` */
  reconnectGraceMs?: number;
  /** How long one `tools/call` may run (`TOOL_CALL_TIMEOUT_MS`) */
  toolCallTimeoutMs?: number;
  /** How often the daemon pings `/client` WebSockets to detect dead thin processes (30 s) */
  clientPingIntervalMs?: number;
};

/** Another daemon already holds the port: this one exits and the thin processes use that one */
export class DaemonAlreadyRunningError extends Error {
  constructor(readonly port: number) {
    super(`A Browser MCP daemon is already running on port ${port}`);
  }
}

export type Daemon = {
  port: number;
  backend: RelayBackend;
  engine: CommandEngine;
  /** Resolves with the reason once the daemon stopped */
  stopped: Promise<string>;
  stop(reason: string): Promise<void>;
};

const IDLE_EXIT_MS = 10 * 60 * 1000;
const SHUTDOWN_BUSY_WAIT_MS = 60_000;
const CLIENT_PING_INTERVAL_MS = 30_000;
const SUPERSEDED_CHECK_MS = 30_000;
/** Well under `DAEMON_START_TIMEOUT_MS`, how long a thin process waits for the daemon it starts */
export const BUSY_DAEMON_WAIT_MS = 10_000;
/** How long a port that's slow to answer may belong to a daemon that's starting and hasn't written daemon.json yet */
const STARTING_DAEMON_WAIT_MS = 2000;
const PROBE_TIMEOUT_MS = 500;
/** Once a port turned out slow: longer, or a daemon that takes a second for every answer would never be recognized */
const SLOW_PROBE_TIMEOUT_MS = 2000;

/**
 * The daemon: binds the first free port of 9010–9012 (skipping ports other programs hold, never killing them), writes `daemon.json`, serves the relay, and runs one session per thin process over `/client`. Exits 10 minutes after the last session leaves, when a newer thin process asks (`POST /shutdown`), or when `daemon.json` names another running daemon
 */
export async function startDaemon(options: DaemonOptions): Promise<Daemon> {
  const { home, log } = options;
  ensureHome(home);
  const token = randomBytes(32).toString("base64url");
  const identity = loadIdentity(home);
  const sessions = new Map<string, WebSocket>();
  const extensionIds = new Set(options.extensionIds ?? allowedExtensionIds());
  // An ID that isn't allowed yet is looked up in the `dev-extension-ids` file, which dev tooling appends to, so a new dev build connects without a config edit (read only on a miss, so ordinary connections cost nothing)
  const allowedExtensions = {
    has(id: string) {
      if (extensionIds.has(id)) {
        return true;
      }
      if (!readDevExtensionIds(devExtensionIdsPath(home)).includes(id)) {
        return false;
      }
      extensionIds.add(id);
      log(`Allowing extension ${id} (dev-extension-ids file)`);
      return true;
    },
  };
  const backend = new RelayBackend({
    daemonVersion: options.version,
    identity,
    log,
    reconnectGraceMs: options.reconnectGraceMs,
    findOtherDaemon: () => findOtherDaemon(options, relay.port),
  });
  const engine = options.createEngine({ backend, log });
  let idleTimer: NodeJS.Timeout | undefined;
  let supersededTimer: NodeJS.Timeout | undefined;
  let stopping: Promise<void> | null = null;
  let resolveStopped: (reason: string) => void = () => {};
  const stopped = new Promise<string>((resolve) => (resolveStopped = resolve));

  const startIdleTimer = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (sessions.size === 0) {
        void stop("idle");
      }
    }, options.idleExitMs ?? IDLE_EXIT_MS);
    idleTimer.unref?.();
  };

  // Two daemons can still end up running at once (one hung while the other started). Thin processes connect to the one in daemon.json and the extension to the first port that answers, so the other one exits, sessions or not: its thin processes and its browser then connect to the one that stays
  const checkSuperseded = async () => {
    const info = readDaemonInfo(infoFile);
    if (
      info &&
      info.token !== token &&
      !engine.busy() &&
      (await isOurDaemon(info.port, infoFile, 0)) &&
      // A call may have started meanwhile: the next check looks again
      !engine.busy()
    ) {
      await stop(`superseded by the daemon on port ${info.port}`);
    }
  };
  const scheduleSupersededCheck = () => {
    supersededTimer = setTimeout(() => {
      void checkSuperseded()
        .catch((error) => log("Checking for another daemon:", error))
        .finally(() => {
          if (!stopping) {
            scheduleSupersededCheck();
          }
        });
    }, options.supersededCheckMs ?? SUPERSEDED_CHECK_MS);
    supersededTimer.unref?.();
  };

  const onClient = (ws: WebSocket) => {
    ws.on("error", (error) => log("Client socket error:", error));
    let terminateTimer: NodeJS.Timeout | undefined;
    const closeSoon = (code: number, reason: string) => {
      ws.close(code, reason);
      clearTimeout(terminateTimer);
      terminateTimer = setTimeout(() => {
        if (ws.readyState !== WebSocket.CLOSED) {
          ws.terminate();
        }
      }, 1000);
      terminateTimer.unref?.();
    };
    const timeout = setTimeout(() => closeSoon(1008, "Expected hello"), 10_000);
    timeout.unref?.();
    ws.once("close", () => {
      clearTimeout(timeout);
      clearTimeout(terminateTimer);
    });
    ws.once("message", (data) => {
      clearTimeout(timeout);
      let hello: ClientHello;
      try {
        hello = JSON.parse(data.toString());
      } catch {
        closeSoon(1008, "Expected hello");
        return;
      }
      if (hello.type !== "hello" || typeof hello.protocol !== "number") {
        closeSoon(1008, "Expected hello");
        return;
      }
      if (hello.protocol > CLIENT_PROTOCOL_VERSION) {
        closeSoon(4001, "update-server");
        return;
      }
      // Only IDs of the right shape, from a client that holds the token (`extensionIdsFromEnv` filters them)
      const forwarded = extensionIdsFromEnv({
        BROWSER_MCP_EXTENSION_IDS: Array.isArray(hello.extensionIds)
          ? hello.extensionIds.filter((id) => typeof id === "string").join(",")
          : "",
      });
      for (const id of forwarded) {
        if (!extensionIds.has(id)) {
          extensionIds.add(id);
          log(
            `Allowing extension ${id} (BROWSER_MCP_EXTENSION_IDS of a session)`,
          );
        }
      }
      const sessionId = randomUUID();
      const welcome: DaemonWelcome = {
        type: "welcome",
        protocol: CLIENT_PROTOCOL_VERSION,
        version: options.version,
        sessionId,
      };
      ws.send(JSON.stringify(welcome));
      const activeCalls = new Set<AbortController>();
      const peer = new RpcPeer<DaemonToClientMethods, ClientToDaemonMethods>(
        ws,
        {
          "tools/list": async () => ({ tools: engine.tools(sessionId) }),
          "tools/call": async ({ name, arguments: args }) => {
            const timeoutMs = options.toolCallTimeoutMs ?? TOOL_CALL_TIMEOUT_MS;
            const message = `The call didn't finish within ${seconds(timeoutMs)}. The page or the browser may be stuck: try again with fewer steps, or ask the user to check the browser`;
            const controller = new AbortController();
            activeCalls.add(controller);
            let timer: NodeJS.Timeout | undefined;
            let cleanupAbort: (() => void) | undefined;
            try {
              const call = engine.callTool(sessionId, name, args, {
                signal: controller.signal,
              });
              call.catch(() => {});
              const aborted = new Promise<never>((_, reject) => {
                const onAbort = () => {
                  clearTimeout(timer);
                  const reason = controller.signal.reason;
                  reject(
                    reason instanceof Error
                      ? reason
                      : new Error(reason ? String(reason) : "Call aborted"),
                  );
                };
                if (controller.signal.aborted) {
                  onAbort();
                  return;
                }
                controller.signal.addEventListener("abort", onAbort, {
                  once: true,
                });
                cleanupAbort = () =>
                  controller.signal.removeEventListener("abort", onAbort);
                timer = setTimeout(() => {
                  log(
                    `Session ${sessionId}: tools/call (${name}) timed out after ${seconds(timeoutMs)}`,
                  );
                  controller.abort(new Error(message));
                }, timeoutMs);
                timer.unref?.();
              });
              return await Promise.race([call, aborted]);
            } finally {
              clearTimeout(timer);
              cleanupAbort?.();
              activeCalls.delete(controller);
            }
          },
        },
      );
      let alive = true;
      ws.on("pong", () => {
        alive = true;
      });
      ws.on("message", () => {
        alive = true;
      });
      const pingTimer = setInterval(() => {
        if (!alive) {
          log(`Session ${sessionId} stopped answering pings; closing`);
          ws.terminate();
          return;
        }
        alive = false;
        if (ws.readyState === WebSocket.OPEN) {
          ws.ping();
        }
      }, options.clientPingIntervalMs ?? CLIENT_PING_INTERVAL_MS);
      pingTimer.unref?.();

      const app = appFromClient(hello.client);
      log(
        `Session ${sessionId} opened: ${app.name} (${hello.client.name} ${hello.client.version ?? ""}, thin ${hello.version}, pid ${hello.pid})`,
      );
      if (hello.reconnect) {
        backend.expectBrowser();
      }
      sessions.set(sessionId, ws);
      clearTimeout(idleTimer);
      engine.openSession({
        id: sessionId,
        app,
        capabilities: hello.capabilities ?? [],
        io: {
          async resolveFile(path) {
            try {
              const result = await peer.request("resolveFile", { path });
              return result.path;
            } catch (error) {
              if (errorMessage(error) === "Unknown method: resolveFile") {
                return null;
              }
              throw error;
            }
          },
          async readFile(path) {
            const file = await peer.request("readFile", { path });
            return {
              name: file.name,
              mimeType: file.mimeType,
              buffer: Buffer.from(file.base64, "base64"),
            };
          },
          async writeFile(path, data, options) {
            const result = await peer.request("writeFile", {
              path,
              base64: data.toString("base64"),
              ...(options?.exclusive ? { exclusive: true } : {}),
            });
            return result.path;
          },
        },
      });
      ws.on("close", () => {
        clearInterval(pingTimer);
        for (const controller of activeCalls) {
          controller.abort(new Error("Session closed"));
        }
        activeCalls.clear();
        sessions.delete(sessionId);
        log(`Session ${sessionId} closed`);
        engine
          .closeSession(sessionId)
          .catch((error) => log(`Closing session ${sessionId}:`, error));
        if (sessions.size === 0 && !stopping) {
          startIdleTimer();
        }
      });
    });
  };

  const infoFile = daemonInfoPath(home, options.port);
  const relay = await listenOnFirstFreePort(options, infoFile, {
    token,
    version: options.version,
    extensionIds: allowedExtensions,
    log,
    onRejectedExtension: (id) => backend.noteRejectedExtension(id),
    onExtension: (ws, port) => void backend.acceptExtension(ws, port),
    onCdp: (ws, browserId) => backend.acceptCdp(ws, browserId),
    onClient,
    onShutdown: async () => {
      const deadline = Date.now() + SHUTDOWN_BUSY_WAIT_MS;
      while (engine.busy() && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      // After the response is sent
      setTimeout(() => void stop("replaced by a newer version"), 50);
    },
  });
  const port = relay.port;
  backend.setCdpUrl(
    `ws://${RELAY_HOST}:${port}${RelayPaths.cdp}?token=${encodeURIComponent(token)}`,
  );
  writeDaemonInfo(infoFile, {
    port,
    pid: process.pid,
    version: options.version,
    token,
  });
  log(`Daemon ${options.version} listening on ${RELAY_HOST}:${port}`);
  startIdleTimer();
  scheduleSupersededCheck();

  async function stop(reason: string) {
    stopping ??= (async () => {
      log(`Stopping: ${reason}`);
      clearTimeout(idleTimer);
      clearTimeout(supersededTimer);
      removeDaemonInfo(infoFile, token);
      for (const ws of sessions.values()) {
        ws.close(4003, "The daemon is exiting");
      }
      await backend
        .close()
        .catch((error) => log("Closing the backend:", error));
      await relay.close();
      resolveStopped(reason);
    })();
    return stopping;
  }

  return { port, backend, engine, stopped, stop };
}

async function listenOnFirstFreePort(
  options: DaemonOptions,
  infoFile: string,
  serverOptions: Parameters<typeof RelayServer.listen>[1],
): Promise<RelayServer> {
  const ports = portsOf(options);
  // One deadline for all the checks, so a hung daemon doesn't hold up the start twice
  const deadline =
    Date.now() + (options.busyDaemonWaitMs ?? BUSY_DAEMON_WAIT_MS);
  // First the daemon in daemon.json, whatever its port: an earlier port may have come free since it started
  const running = readDaemonInfo(infoFile);
  if (running && (await isOurDaemon(running.port, infoFile, deadline))) {
    throw new DaemonAlreadyRunningError(running.port);
  }
  for (const port of ports) {
    if (await isPortAnswering(port)) {
      // Another daemon may have started since
      if (await isOurDaemon(port, infoFile, deadline)) {
        throw new DaemonAlreadyRunningError(port);
      }
      options.log(`Port ${port} is held by another program; skipping it`);
      continue;
    }
    try {
      return await RelayServer.listen(port, serverOptions);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") {
        throw error;
      }
      // Lost a race to another daemon starting at the same moment (which writes daemon.json before it answers anything), or another program
      if (await isOurDaemon(port, infoFile, deadline)) {
        throw new DaemonAlreadyRunningError(port);
      }
      options.log(`Port ${port} is held by another program; skipping it`);
    }
  }
  throw new Error(
    `Ports ${ports.join(", ")} are held by other programs. Free one, or pass --port to the MCP server and set the same port in the extension`,
  );
}

function portsOf(options: DaemonOptions): readonly number[] {
  return options.port ? [options.port] : (options.ports ?? RELAY_PORTS);
}

/** The port of another daemon the extension may be connected to instead of the one on `ownPort`, or null */
async function findOtherDaemon(
  options: DaemonOptions,
  ownPort: number,
): Promise<number | null> {
  const others = portsOf(options).filter((port) => port !== ownPort);
  const statuses = await Promise.all(
    others.map((port) => fetchStatus(port, PROBE_TIMEOUT_MS)),
  );
  return others.find((_, index) => statuses[index]) ?? null;
}

/**
 * Whether one of our daemons serves the port: our `daemon.json` (for this port setting) names the port and the pid that `/browsermcp/status` reports, and the token in it opens `/client`. Any program can answer `/status` as `browsermcp`; one that isn't ours is skipped like any other program on the port.
 *
 * On a busy machine our daemon may take seconds to answer. Taking it for another program would start a second daemon, so while the process in `daemon.json` runs and the port is slow rather than closed, asks again until `deadline`. A slow port `daemon.json` doesn't name may be a daemon that's starting (it writes `daemon.json` before it answers), so it gets `STARTING_DAEMON_WAIT_MS`
 */
async function isOurDaemon(
  port: number,
  infoFile: string,
  deadline: number,
): Promise<boolean> {
  const startingDeadline = Date.now() + STARTING_DAEMON_WAIT_MS;
  for (let timeoutMs = PROBE_TIMEOUT_MS; ; timeoutMs = SLOW_PROBE_TIMEOUT_MS) {
    const status = await probeStatus(port, timeoutMs);
    const info = readDaemonInfo(infoFile);
    if (!status) {
      return false;
    }
    if (status !== "timeout") {
      if (info?.port !== port || info.pid !== status.pid) {
        return false;
      }
      const opens = await opensClient(
        port,
        info.token,
        Math.max(timeoutMs, 1000),
      );
      if (opens !== "timeout") {
        return opens;
      }
    }
    const named = info?.port === port && isRunning(info.pid);
    if (Date.now() >= (named ? deadline : startingDeadline)) {
      return false;
    }
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Another user's process
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Whether `/client?token=` accepts the token (closing at once: without a hello, no session starts), or `timeout` */
function opensClient(
  port: number,
  token: string,
  timeoutMs: number,
): Promise<boolean | "timeout"> {
  return new Promise((resolve) => {
    const ws = new WebSocket(
      `ws://${RELAY_HOST}:${port}${RelayPaths.client}?token=${encodeURIComponent(token)}`,
    );
    const done = (accepted: boolean | "timeout") => {
      clearTimeout(timeout);
      ws.removeAllListeners();
      ws.on("error", () => {});
      ws.terminate();
      resolve(accepted);
    };
    const timeout = setTimeout(() => done("timeout"), timeoutMs);
    ws.once("open", () => done(true));
    ws.once("unexpected-response", () => done(false));
    ws.once("error", () => done(false));
  });
}

/** Whether something accepts connections on the port. Binding alone isn't enough: on macOS a socket on 0.0.0.0 doesn't stop us binding 127.0.0.1 */
function isPortAnswering(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: RELAY_HOST });
    const done = (answering: boolean) => {
      socket.destroy();
      resolve(answering);
    };
    socket.setTimeout(300, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}
