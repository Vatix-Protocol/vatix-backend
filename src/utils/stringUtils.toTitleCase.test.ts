import { describe, it, expect } from "vitest";
import { toTitleCase } from "./stringUtils.js";

/**
 * Locks the documented contract of `toTitleCase`: capitalise the first
 * character of every whitespace-delimited word (and nothing else).
 */
describe("toTitleCase (documented contract)", () => {
  it("matches the documented example", () => {
    expect(toTitleCase("the quick brown fox")).toBe("The Quick Brown Fox");
  });

  it("treats tabs and newlines as word delimiters and preserves them", () => {
    expect(toTitleCase("alpha\tbeta\ngamma")).toBe("Alpha\tBeta\nGamma");
  });

  it("only splits on whitespace, not on punctuation", () => {
    expect(toTitleCase("rock-and-roll o'neil")).toBe("Rock-and-roll O'neil");
  });

  it("does not lower-case the rest of each word", () => {
    expect(toTitleCase("mIxEd cAsE")).toBe("MIxEd CAsE");
  });

  it("leaves words that start with a non-letter unchanged", () => {
    expect(toTitleCase("42 apples")).toBe("42 Apples");
  });

  it("returns empty and whitespace-only strings unchanged", () => {
    expect(toTitleCase("")).toBe("");
    expect(toTitleCase("   ")).toBe("   ");
  });
});
