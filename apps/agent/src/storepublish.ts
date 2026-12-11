import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ToolError } from "./tools.js";

/**
 * Guided publishing of a phone app (Expo) on the App Store and Google Play (gap analysis, 2026-12-11), with Expo's
 * own EAS tools on the person's accounts: BitPull prepares the project (app.json identifiers, version numbers,
 * eas.json with a store build and submit profile) and gives the steps in order. The person signs in to Expo, Apple
 * and Google themselves in the terminal (BitPull never sees those passwords); the builds run on Expo's servers (free
 * tier with a queue) or, with --local, on the person's computer (iOS needs a Mac with Xcode).
 */
export const STORE_ID = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){2,}$/;

export function storeId(name: string, owner?: string): string {
  const part = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "").replace(/^[0-9]+/, "").slice(0, 30) || "app";
  return `com.${part(owner || "bitpull")}.${part(name)}`;
}

export async function prepareStores(folder: string, o: { id?: string; owner?: string } = {}) {
  const appPath = join(folder, "app.json");
  const pkg = await readFile(join(folder, "package.json"), "utf8").then((t) => JSON.parse(t) as { dependencies?: Record<string, string> }, () => null);
  if (!pkg?.dependencies?.expo || !existsSync(appPath)) throw new ToolError("stores_not_expo");
  const app = JSON.parse(await readFile(appPath, "utf8")) as { expo: Record<string, any> };
  const e = app.expo ?? (app.expo = {});
  const id = o.id ?? e.ios?.bundleIdentifier ?? e.android?.package ?? storeId(String(e.name ?? "app"), o.owner);
  if (!STORE_ID.test(id)) throw new ToolError("stores_bad_id");
  e.ios = { ...e.ios, bundleIdentifier: e.ios?.bundleIdentifier ?? id, buildNumber: e.ios?.buildNumber ?? "1", config: { ...e.ios?.config, usesNonExemptEncryption: e.ios?.config?.usesNonExemptEncryption ?? false } };
  e.android = { ...e.android, package: e.android?.package ?? id.replace(/-/g, "_"), versionCode: e.android?.versionCode ?? 1 };
  await writeFile(appPath, JSON.stringify(app, null, 2) + "\n");
  const easPath = join(folder, "eas.json");
  if (!existsSync(easPath)) {
    await writeFile(
      easPath,
      JSON.stringify({ cli: { version: ">= 16.0.0", appVersionSource: "remote" }, build: { preview: { distribution: "internal" }, production: { autoIncrement: true } }, submit: { production: {} } }, null, 2) + "\n",
    );
  }
  return {
    id: e.ios.bundleIdentifier,
    files: ["app.json", "eas.json"],
    steps: [
      { what: "accounts", text: "Accounts you need: Expo (free, expo.dev), Apple Developer Program (99 USD a year) for the App Store, Google Play Console (25 USD once) for Google Play." },
      { what: "login", command: "npx eas-cli@latest login", text: "Sign in to Expo yourself in the terminal." },
      { what: "init", command: "npx eas-cli@latest init", text: "Links the project to your Expo account (once)." },
      { what: "build", command: "npx eas-cli@latest build --platform all --profile production", text: "Builds the store files on Expo's servers (add --local to build on this computer; iOS needs a Mac with Xcode). EAS asks for your Apple account to make the certificates: you type it, BitPull never sees it." },
      { what: "ios", command: "npx eas-cli@latest submit --platform ios --latest", text: "Sends the iPhone build to App Store Connect; then fill in the store page and send it for review there." },
      { what: "android", command: "npx eas-cli@latest submit --platform android --latest", text: "Sends the Android build to Google Play (the first time Google asks you to upload one build by hand in the Play Console and to make a service account key: EAS explains how)." },
      { what: "privacy", text: "Both stores want a privacy policy address and screenshots; Crea con BitPull can make the privacy page (Legal details)." },
    ],
  };
}
