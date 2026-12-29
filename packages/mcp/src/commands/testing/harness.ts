/** Runs the engine against `LaunchedBackend` and the fixture pages, for tests and the eval */
import {
  accessSync,
  constants,
  mkdtempSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { createCommandEngine } from "@/commands/engine";
import { serveFixtures } from "@/commands/testing/fixtures";
import {
  LaunchedBackend,
  type LaunchOptions,
} from "@/commands/testing/launched-backend";
import type { Capability, CommandEngine, SessionIO } from "@/contracts";

/** File access like the thin process's, with relative paths resolved against one root directory */
export function rootedIO(root: string): SessionIO {
  const resolve = (file: string) => path.resolve(root, file);
  return {
    async resolveFile(file) {
      const full = resolve(file);
      const info = statSync(full);
      if (info.isDirectory()) {
        throw new Error(
          `EISDIR: illegal operation on a directory, read '${full}'`,
        );
      }
      if (!info.isFile()) {
        throw new Error(`Not a regular file: '${full}'`);
      }
      accessSync(full, constants.R_OK);
      return full;
    },
    async readFile(file) {
      const full = resolve(file);
      return {
        name: path.basename(full),
        mimeType: "text/plain",
        buffer: readFileSync(full),
      };
    },
    async writeFile(file, data, options) {
      const full = resolve(file);
      writeFileSync(full, data, { flag: options?.exclusive ? "wx" : "w" });
      return full;
    },
  };
}

export type Harness = Awaited<ReturnType<typeof startHarness>>;

export async function startHarness(
  options: LaunchOptions & { idleReleaseMs?: number } = {},
) {
  const [backend, fixtures] = await Promise.all([
    LaunchedBackend.launch(options),
    serveFixtures(),
  ]);
  const logs: string[] = [];
  const engine = createCommandEngine({
    backend,
    idleReleaseMs: options.idleReleaseMs,
    log: (...args) => void logs.push(args.map(String).join(" ")),
  });
  const root = mkdtempSync(path.join(tmpdir(), "browsermcp-root-"));
  let sessions = 0;

  function openSession(
    appId = "test-app",
    capabilities: Capability[] = [],
    io: SessionIO = rootedIO(root),
  ): string {
    const id = `s${++sessions}`;
    engine.openSession({
      id,
      app: { id: appId, name: appId },
      capabilities,
      io,
    });
    return id;
  }

  async function call(
    session: string,
    commands: string | string[],
    callOptions?: { signal?: AbortSignal },
  ) {
    const result = await engine.callTool(
      session,
      "browser",
      { commands },
      callOptions,
    );
    const text = result.content
      .filter((item) => item.type === "text")
      .map((item) => (item as { text: string }).text)
      .join("\n");
    return { text, result, isError: !!result.isError };
  }

  return {
    backend,
    fixtures,
    engine,
    root,
    logs,
    openSession,
    call,
    /** Runs commands in a session and returns the text */
    async run(session: string, commands: string | string[]) {
      return (await call(session, commands)).text;
    },
    async close() {
      (engine as CommandEngine & { dispose?: () => void }).dispose?.();
      await Promise.all([backend.close(), fixtures.close()]);
    },
  };
}
