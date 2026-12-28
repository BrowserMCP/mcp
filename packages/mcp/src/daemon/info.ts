import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";

import {
  RELAY_PRODUCT,
  RelayPaths,
  type RelayStatus,
} from "@browsermcp/protocol";

import type { DaemonInfo } from "@/contracts";
import { RELAY_HOST } from "@/relay/constants";

export function readDaemonInfo(file: string): DaemonInfo | null {
  try {
    const info = JSON.parse(readFileSync(file, "utf8")) as DaemonInfo;
    return typeof info.port === "number" && typeof info.token === "string"
      ? info
      : null;
  } catch {
    return null;
  }
}

/** Writes `daemon.json` (0600) atomically, so a thin process never reads half of it */
export function writeDaemonInfo(file: string, info: DaemonInfo) {
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(info, null, 2), { mode: 0o600 });
  renameSync(temp, file);
}

/** Removes `daemon.json` if it still names the daemon with this token (another daemon may have replaced it) */
export function removeDaemonInfo(file: string, token: string) {
  if (readDaemonInfo(file)?.token === token) {
    rmSync(file, { force: true });
  }
}

/** `GET /browsermcp/status`, or null when nothing (or not a Browser MCP daemon) answers in time */
export async function fetchStatus(
  port: number,
  timeoutMs = 1000,
): Promise<RelayStatus | null> {
  const status = await probeStatus(port, timeoutMs);
  return status === "timeout" ? null : status;
}

/** `fetchStatus()` that tells a port that didn't answer in time (`timeout`: maybe a daemon on a busy machine) from one without a daemon (null) */
export async function probeStatus(
  port: number,
  timeoutMs: number,
): Promise<RelayStatus | "timeout" | null> {
  try {
    const response = await fetch(
      `http://${RELAY_HOST}:${port}${RelayPaths.status}`,
      { signal: AbortSignal.timeout(timeoutMs) },
    );
    if (!response.ok) {
      return null;
    }
    const status = (await response.json()) as RelayStatus;
    return status.product === RELAY_PRODUCT ? status : null;
  } catch (error) {
    return (error as Error).name === "TimeoutError" ? "timeout" : null;
  }
}
