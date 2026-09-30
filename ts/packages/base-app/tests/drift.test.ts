// @vitest-environment node
import { describe, expect, it } from "vitest";
import { apiDrift, describeDrift, hasDrift } from "../src/rpc/drift";

const schema = { methods: { "a.one": {}, "a.two": {} }, views: { "v.x": {} } };

describe("api drift", () => {
  it("is quiet when both sides agree", () => {
    const d = apiDrift({ methods: ["a.two", "a.one"], views: ["v.x"] }, schema);
    expect(hasDrift(d)).toBe(false);
    expect(describeDrift(d)).toBe("no drift");
  });

  it("names what is missing and what is extra", () => {
    const d = apiDrift({ methods: ["a.one", "a.three"], views: [] }, schema);
    expect(d.methods).toEqual({ missing: ["a.two"], extra: ["a.three"] });
    expect(d.views.missing).toEqual(["v.x"]);
    expect(hasDrift(d)).toBe(true);
    expect(describeDrift(d)).toContain("a.two");
  });
});
