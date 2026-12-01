import { describe, expect, it } from "vitest";
import { newerVersion, updateLine } from "../src/updatenote.js";

const manifest = (version: string | null) => (async () => (version ? new Response(JSON.stringify({ version })) : new Response("", { status: 404 }))) as unknown as typeof fetch;

describe("the reminder of a new version", () => {
  it("compares versions by their numbers", () => {
    expect(newerVersion("0.1.48", "0.1.47")).toBe(true);
    expect(newerVersion("0.1.10", "0.1.9")).toBe(true);
    expect(newerVersion("0.1.47", "0.1.47")).toBe(false);
    expect(newerVersion("v0.2.0", "0.1.99")).toBe(true);
  });

  it("a terminal session says it at its start only when a newer one is out", async () => {
    expect(await updateLine("0.1.47", manifest("0.1.48"))).toContain("BitPull 0.1.48 is out (you have 0.1.47)");
    expect(await updateLine("0.1.48", manifest("0.1.48"))).toBeNull();
    expect(await updateLine("dev", manifest("9.9.9"))).toBeNull();
    expect(await updateLine("0.1.47", manifest(null))).toBeNull();
  });
});

describe("remind me later", () => {
  it("waits for the next new chat or opening of the app", async () => {
    const { startControlServer } = await import("../src/control.js");
    const config: any = { folders: [], controlToken: "secret-token", controlPort: 0, lending: { sandbox: "auto" }, terminal: { enabled: false } };
    let saves = 0;
    const server = await startControlServer({ config, client: {}, save: async () => void saves++ } as never, {} as never, 0);
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const post = (path: string, body: unknown) => fetch(base + path, { method: "POST", headers: { "content-type": "application/json", "x-bitpull-token": "secret-token" }, body: JSON.stringify(body) }).then((r) => r.json() as Promise<any>);
    expect((await post("/api/update/later", { version: "0.1.48" })).later).toBe("0.1.48");
    expect(config.updateLater).toBe("0.1.48");
    await post("/api/update/occasion", {});
    expect(config.updateLater).toBeNull();
    expect(saves).toBe(2);
    server.close();
  });
});
