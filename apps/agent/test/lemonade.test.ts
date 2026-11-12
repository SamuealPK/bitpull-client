import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { lemonade } from "../src/lemonade.js";

// A stand-in for Lemonade's /v1/system-info, as documented (recipes → default_backend, backends → state).
let info: unknown = {};
let server: Server;
beforeAll(async () => {
  server = createServer((req, res) => res.end(JSON.stringify(req.url === "/v1/system-info" ? info : {})));
  await new Promise<void>((r) => server.listen(Number(new URL(lemonade.url).port), "127.0.0.1", r));
});
afterAll(() => server?.close());

describe("Lemonade engine choice", () => {
  it("uses Lemonade's preferred backend when it can run here", async () => {
    info = { recipes: { kokoro: { default_backend: "cpu", backends: { cpu: { state: "installable" } } } } };
    expect(await lemonade.chooseBackend("kokoro")).toEqual({ name: "cpu", install: true });
  });

  it("otherwise picks the best backend that runs here: graphics card before processor", async () => {
    info = { recipes: { "sd-cpp": { backends: { cuda: { state: "unsupported" }, rocm: { state: "unsupported" }, vulkan: { state: "installable" }, cpu: { state: "installable" } } } } };
    expect(await lemonade.chooseBackend("sd-cpp")).toEqual({ name: "vulkan", install: true });
  });

  it("does not reinstall an engine that is already installed", async () => {
    info = { recipes: { whispercpp: { default_backend: "vulkan", backends: { vulkan: { state: "installed" } } } } };
    expect(await lemonade.chooseBackend("whispercpp")).toEqual({ name: "vulkan", install: false });
  });

  it("says so when no engine can run on this computer", async () => {
    info = { recipes: { acestep: { backends: { cuda: { state: "unsupported" }, vulkan: { state: "unsupported" } } } } };
    await expect(lemonade.chooseBackend("acestep")).rejects.toThrow(/no acestep engine can run/);
  });

  it("falls back to Lemonade's own default when it gives no details", async () => {
    info = {};
    expect(await lemonade.chooseBackend("kokoro")).toEqual({ name: "default", install: true });
  });
});
