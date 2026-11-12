import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import { descendsFrom, openPorts } from "../src/ports.js";

describe("ports of servers started from the app", () => {
  it("finds a server this process started, and only its descendants", async () => {
    const child = spawn(process.execPath, ["-e", "require('http').createServer(()=>{}).listen(0,'127.0.0.1',function(){console.log(this.address().port)})"], { stdio: ["ignore", "pipe", "ignore"] });
    try {
      const port = await new Promise<number>((resolve) => child.stdout!.once("data", (d) => resolve(Number(String(d).trim()))));
      const ports = await openPorts();
      if (process.platform !== "win32") expect(ports.find((p) => p.port === port)).toMatchObject({ pid: child.pid, url: `http://localhost:${port}` });
      expect((await openPorts(1 << 30)).length).toBe(0);
    } finally {
      child.kill();
    }
  }, 20_000);

  it("follows parents and survives loops", () => {
    const tree = new Map([[5, { ppid: 4 }], [4, { ppid: 2 }], [2, { ppid: 1 }], [9, { ppid: 9 }]]);
    expect(descendsFrom(5, 2, tree)).toBe(true);
    expect(descendsFrom(5, 3, tree)).toBe(false);
    expect(descendsFrom(9, 2, tree)).toBe(false);
  });
});
