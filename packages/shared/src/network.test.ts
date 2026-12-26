import { describe, expect, it } from "vitest";
import { isSameSite, matchesUrlPattern, urlPattern } from "./network.js";

describe("urlPattern", () => {
  it("replaces IDs with *, and drops the query string", () => {
    expect(
      urlPattern(
        "https://a.test/api/orders/8213/items/3f1c2a9e-8b7d-4c6e-9a1f-2b3c4d5e6f70?x=1#y",
      ),
    ).toBe("https://a.test/api/orders/*/items/*");
    expect(urlPattern("https://a.test/u/cus_9fQ2xLk81mZp0aB4")).toBe(
      "https://a.test/u/*",
    );
  });

  it("keeps words and short versions", () => {
    expect(urlPattern("https://a.test/api/v2/sign-up/")).toBe(
      "https://a.test/api/v2/sign-up/",
    );
  });
});

describe("matchesUrlPattern", () => {
  const pattern = "https://a.test/api/orders/*";

  it("matches any value for *, and ignores the query string", () => {
    expect(matchesUrlPattern(pattern, "https://a.test/api/orders/77?x=1")).toBe(
      true,
    );
  });

  it("is exact otherwise", () => {
    for (const url of [
      "https://a.test/api/orders",
      "https://a.test/api/orders/77/items",
      "https://a.test/api/refunds/77",
      "http://a.test/api/orders/77",
      "https://b.test/api/orders/77",
      "not a url",
    ]) {
      expect(matchesUrlPattern(pattern, url), url).toBe(false);
    }
  });
});

describe("isSameSite", () => {
  it("accepts the same host and sibling subdomains", () => {
    expect(isSameSite("https://a.test/x", "https://a.test/y")).toBe(true);
    expect(isSameSite("https://api.shop.com/x", "https://app.shop.com/y")).toBe(
      true,
    );
  });

  it("rejects other sites", () => {
    expect(isSameSite("https://shop.com/", "https://analytics.com/")).toBe(
      false,
    );
    expect(isSameSite("https://a.com/", "https://b.com/")).toBe(false);
    expect(isSameSite("nope", "https://a.test/")).toBe(false);
  });
});
