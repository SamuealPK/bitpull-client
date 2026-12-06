import { describe, expect, it } from "vitest";
import { CI_WORKFLOW, ciPackage } from "../src/review.js";

describe("bitpull review --init-ci", () => {
  it("pins the workflow to the exact version that wrote it", () => {
    expect(ciPackage("0.1.58")).toBe("bitpull@0.1.58");
    // A development build has no published version: the latest one, written out.
    expect(ciPackage("dev")).toBe("bitpull@latest");
    expect(CI_WORKFLOW).toMatch(/npx -y bitpull@\S+ review --pr/);
    expect(CI_WORKFLOW).not.toMatch(/npx -y bitpull review/);
  });
});
