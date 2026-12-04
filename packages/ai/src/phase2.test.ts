import { describe, expect, it } from "vitest";
import { applyProposal, getAt, markManual, markReviewed, setAt, unreviewed } from "@posthub/core";
import { toSlug } from "./content";

describe("JSON pointers into arrays", () => {
  const pkg = { media: [{ id: "a1", altText: "" }, { id: "b2", altText: "old" }] };

  it("addresses array items by id, and by index when numeric", () => {
    expect(getAt(pkg, "/media/b2/altText")).toBe("old");
    expect(getAt(pkg, "/media/0/id")).toBe("a1");
    expect(getAt(pkg, "/media/zz/altText")).toBeUndefined();
  });

  it("sets inside an existing item without touching the original or the other items", () => {
    const next = setAt(pkg, "/media/a1/altText", "A cup of chai");
    expect(next.media[0]).toEqual({ id: "a1", altText: "A cup of chai" });
    expect(next.media[1]).toBe(next.media[1]);
    expect(pkg.media[0]!.altText).toBe("");
    expect(Array.isArray(next.media)).toBe(true);
  });

  it("never invents an item for an unknown id", () => {
    expect(setAt(pkg, "/media/missing/altText", "x")).toBe(pkg);
  });

  it("applyProposal treats a hand-written alt text as a conflict", () => {
    const prov = markManual({}, "/media/b2/altText");
    const r = applyProposal(pkg, prov, [{ pointer: "/media/b2/altText", value: "AI text", source: "ai" }]);
    expect(r.conflicts).toHaveLength(1);
    expect(getAt(r.pkg, "/media/b2/altText")).toBe("old");
  });
});

describe("review tracking", () => {
  it("AI fields stay unreviewed until a person accepts them; new AI text resets it", () => {
    let prov = applyProposal({}, {}, [{ pointer: "/text/title", value: "T", source: "ai" }], { generationId: "g1" }).provenance;
    expect(unreviewed(prov)).toEqual(["/text/title"]);
    prov = markReviewed(prov, "/text/title");
    expect(unreviewed(prov)).toEqual([]);
    prov = applyProposal({ text: { title: "T" } }, prov, [{ pointer: "/text/title", value: "T2", source: "ai" }], { generationId: "g2" }).provenance;
    expect(unreviewed(prov)).toEqual(["/text/title"]);
  });

  it("manual fields are never 'unreviewed' and can't be marked reviewed", () => {
    const prov = markManual({}, "/text/body");
    expect(unreviewed(prov)).toEqual([]);
    expect(markReviewed(prov, "/text/body")).toBe(prov);
  });
});

describe("toSlug", () => {
  it("normalizes whatever the model returns", () => {
    expect(toSlug("Monsoon Menu at both cafés!")).toBe("monsoon-menu-at-both-cafes");
    expect(toSlug("monsoon-menu-launch-ginger-chai-and-hot-pakoras-at-both-caf-")).toBe("monsoon-menu-launch-ginger-chai-and-hot-pakoras-at-both-caf");
    expect(toSlug("--Hello__World--")).toBe("hello-world");
    expect(toSlug("मानसून")).toBe("");
  });
  it("cuts long slugs at a word boundary", () => {
    const s = toSlug("word ".repeat(40));
    expect(s.length).toBeLessThanOrEqual(80);
    expect(s.endsWith("-")).toBe(false);
    expect(s.endsWith("word")).toBe(true);
  });
});
