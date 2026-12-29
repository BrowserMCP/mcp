import { describe, expect, it } from "vitest";

import {
  explicitCookieHosts,
  hostsFromCookieCommand,
  hostsNeedAllow,
  mergeCookieSites,
} from "./cookie-sites";

describe("hostsFromCookieCommand", () => {
  it("reads hosts from urls, url, domain and cookies", () => {
    expect(
      hostsFromCookieCommand(
        {
          urls: ["https://x.com/home", "https://other.example/secret"],
          domain: ".example.com",
          cookies: [{ url: "https://api.x.com/path", domain: ".sub.test" }],
        },
        "https://ignored.example/",
      ),
    ).toEqual([
      "x.com",
      "other.example",
      "example.com",
      "api.x.com",
      "sub.test",
    ]);
  });

  it("uses the tab host when the command names no site", () => {
    expect(hostsFromCookieCommand(undefined, "https://x.com/home")).toEqual([
      "x.com",
    ]);
  });

  it("ignores non-http urls", () => {
    expect(
      hostsFromCookieCommand(
        { urls: ["chrome://settings", "file:///tmp/a"] },
        "about:blank",
      ),
    ).toEqual([]);
  });
});

describe("hostsNeedAllow", () => {
  it("blocks a removed site, and commands that name no site while any site is removed", () => {
    expect(hostsNeedAllow(["x.com"], [])).toBe(false);
    expect(hostsNeedAllow(["example.com"], ["x.com"])).toBe(false);
    expect(hostsNeedAllow(["x.com"], ["x.com"])).toBe(true);
    expect(hostsNeedAllow([], ["x.com"])).toBe(true);
    expect(explicitCookieHosts(undefined)).toEqual([]);
  });
});

describe("mergeCookieSites", () => {
  it("puts new hosts first and drops duplicates", () => {
    expect(
      mergeCookieSites(["example.com", "x.com"], ["x.com", "a.test"]),
    ).toEqual(["x.com", "a.test", "example.com"]);
  });
});
