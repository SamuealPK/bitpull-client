import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { prepareStores, storeId } from "../src/storepublish.js";

// App Store and Google Play for Expo apps (gap analysis, 2026-12-11).
describe("store publishing", () => {
  it("sets the identifiers and writes eas.json", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bp-expo-"));
    await writeFile(join(dir, "package.json"), JSON.stringify({ dependencies: { expo: "latest" } }));
    await writeFile(join(dir, "app.json"), JSON.stringify({ expo: { name: "Habit Tracker" } }));
    const r = await prepareStores(dir);
    expect(r.id).toBe("com.bitpull.habittracker");
    const app = JSON.parse(await readFile(join(dir, "app.json"), "utf8"));
    expect(app.expo.android.package).toBe("com.bitpull.habittracker");
    expect(JSON.parse(await readFile(join(dir, "eas.json"), "utf8")).build.production.autoIncrement).toBe(true);
    expect(r.steps.some((s) => s.command?.includes("submit --platform ios"))).toBe(true);
    expect(storeId("3D Café!")).toBe("com.bitpull.dcafe");
  });
});
