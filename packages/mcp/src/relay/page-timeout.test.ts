import { describe, expect, it } from "vitest";

import {
  DEFAULT_PAGE_TIMEOUT_MS,
  pageTimeoutMsFromEnv,
  parsePageTimeoutMs,
} from "@/relay/page-timeout";

describe("page timeout config", () => {
  it("reads whole milliseconds from BROWSER_MCP_PAGE_TIMEOUT_MS", () => {
    expect(pageTimeoutMsFromEnv({ BROWSER_MCP_PAGE_TIMEOUT_MS: "30000" })).toBe(
      30_000,
    );
    expect(
      pageTimeoutMsFromEnv({ BROWSER_MCP_PAGE_TIMEOUT_MS: " 45000 " }),
    ).toBe(45_000);
    expect(DEFAULT_PAGE_TIMEOUT_MS).toBe(15_000);
  });

  it("ignores unset, invalid and out-of-range values", () => {
    for (const value of [
      undefined,
      "",
      "  ",
      "soon",
      "0",
      "-1",
      "1.5",
      "2147483648",
    ]) {
      expect(
        pageTimeoutMsFromEnv({ BROWSER_MCP_PAGE_TIMEOUT_MS: value }),
      ).toBeUndefined();
    }
  });

  it("accepts a number from a thin process only when it is valid", () => {
    expect(parsePageTimeoutMs(20_000)).toBe(20_000);
    expect(parsePageTimeoutMs("20000")).toBe(20_000);
    expect(parsePageTimeoutMs(null)).toBeUndefined();
    expect(parsePageTimeoutMs(0)).toBeUndefined();
    expect(parsePageTimeoutMs(Number.NaN)).toBeUndefined();
  });
});
