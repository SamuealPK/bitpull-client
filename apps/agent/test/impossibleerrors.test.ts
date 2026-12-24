import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { impossibleError } from "../src/diagnostics.js";

it("leaves out imports nobody can fix, and keeps the real errors", () => {
  const dir = mkdtempSync(join(tmpdir(), "bitpull-diag-"));
  writeFileSync(join(dir, "world.py"), "");
  const file = join(dir, "film.py");
  const gone = (m: string) => `Import "${m}" could not be resolved`;
  for (const m of ["bpy", "bpy.types", "bmesh", "mathutils", "world"]) expect(impossibleError(gone(m), file), m).toBe(true);
  for (const m of ["reqests", "bpyx", "numpy"]) expect(impossibleError(gone(m), file), m).toBe(false);
  expect(impossibleError('"bpy" is not defined', file)).toBe(false);
});
