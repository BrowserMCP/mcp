import { afterEach, describe, expect, it } from "vitest";

import { removeExtensionFrames } from "./frames";

function fakeIframe(src: string | null) {
  const frame = {
    removed: false,
    shadowRoot: null,
    getAttribute: (name: string) => (name === "src" ? src : null),
    remove: () => {
      frame.removed = true;
    },
  };
  return frame;
}

afterEach(() => {
  delete (globalThis as { document?: unknown }).document;
  delete (globalThis as { HTMLElement?: unknown }).HTMLElement;
});

describe("removeExtensionFrames", () => {
  it("removes iframes whose src matches a redirected pre-extension URL", () => {
    (globalThis as { HTMLElement?: unknown }).HTMLElement = class {};
    const widget = fakeIframe("https://widget.example.com/embed?x=1#open");
    const relative = fakeIframe("/ads/banner.html");
    const keep = fakeIframe("https://example.com/keep");
    const frames = [widget, relative, keep];

    (globalThis as { document?: unknown }).document = {
      baseURI: "https://app.example.com/",
      querySelectorAll: (selector: string) =>
        selector === "*" ? [] : frames.filter((frame) => !frame.removed),
    };

    const scan = removeExtensionFrames("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", [
      "https://widget.example.com/embed?x=1",
      "https://app.example.com/ads/banner.html",
    ]);

    expect(scan.removed).toBe(2);
    expect(widget.removed).toBe(true);
    expect(relative.removed).toBe(true);
    expect(keep.removed).toBe(false);
  });
});
