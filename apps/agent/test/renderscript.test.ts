import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { RENDER_SCRIPT } from "../src/renderscript.js";

it("the render script run with the installed Blender is the image's own", () => {
  expect(RENDER_SCRIPT).toBe(readFileSync(join(__dirname, "../../../scripts/blender/render.py"), "utf8"));
});
