import { describe, expect, it } from "vitest";
import { fetchLinkPreview, isPublicAddress, parseHead } from "./link-preview";

describe("isPublicAddress (SSRF guard)", () => {
  it.each([
    ["93.184.215.14", true],
    ["2606:2800:21f:cb07:6820:80da:af6b:8b2c", true],
    ["127.0.0.1", false],
    ["10.1.2.3", false],
    ["172.20.0.5", false],
    ["192.168.1.10", false],
    ["169.254.169.254", false], // cloud metadata
    ["100.64.0.1", false], // CGNAT
    ["0.0.0.0", false],
    ["224.0.0.1", false],
    ["::1", false],
    ["::", false],
    ["fd00::1", false],
    ["fe80::1", false],
    ["::ffff:127.0.0.1", false],
    ["::ffff:7f00:1", false],
    ["64:ff9b::10.0.0.1", false],
    ["::ffff:93.184.215.14", true],
    ["not-an-ip", false],
  ])("%s → %s", (ip, ok) => expect(isPublicAddress(ip)).toBe(ok));
});

describe("parseHead", () => {
  const base = new URL("https://example.com/menu/monsoon");
  it("prefers Open Graph, resolves relative images, decodes entities", () => {
    const html = `<!doctype html><html><head><title>Fallback</title>
      <meta property="og:title" content="Monsoon menu &amp; more">
      <meta property="og:description" content="Ginger chai and hot pakoras.">
      <meta property="og:image" content="/img/chai.jpg">
      <meta property="og:site_name" content="Chai Café">
      </head><body><meta property="og:title" content="ignored after body"></body></html>`;
    expect(parseHead(html, base)).toEqual({ title: "Monsoon menu & more", description: "Ginger chai and hot pakoras.", image: "https://example.com/img/chai.jpg", siteName: "Chai Café" });
  });
  it("falls back to <title> and meta description", () => {
    expect(parseHead("<head><title> Our  café </title><meta name=description content='Open 4–9 pm'></head>", base)).toMatchObject({ title: "Our café", description: "Open 4–9 pm", image: null });
  });
  it("drops non-http image URLs", () => {
    expect(parseHead('<head><meta property="og:image" content="javascript:alert(1)"></head>', base).image).toBeNull();
  });
});

describe("fetchLinkPreview refusals", () => {
  // Regression: these used to escape as a 500 because the first URL check sat outside the try.
  it.each([
    ["http://127.0.0.1/", "public internet"],
    ["http://[::1]/", "public internet"],
    ["http://example.com:8080/", "standard ports"],
    ["ftp://example.com/", ""],
  ])("refuses %s as invalid input before any request", async (url, words) => {
    const err = await fetchLinkPreview(url).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "invalid" });
    expect((err as Error).message).toContain(words);
  });
});
