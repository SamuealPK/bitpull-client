import { createHash } from "node:crypto";
import { existsSync, mkdtempSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { downloadVerified } from "../src/group.js";

const data = Buffer.alloc(300_000, 0).map((_, i) => i % 251);
const sha = createHash("sha256").update(data).digest("hex");
const fast = { idleMs: 200, retryBaseMs: 5, stallMs: 2000 };

let web: Server | null = null;
const serving = async (handler: (req: IncomingMessage, res: ServerResponse) => void) => {
  web = createServer(handler);
  await new Promise<void>((r) => web!.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(web.address() as AddressInfo).port}/m.gguf`;
};
const target = () => join(mkdtempSync(join(tmpdir(), "bitpull-dl-")), "m.gguf");
const rangeStart = (req: IncomingMessage) => Number(/bytes=(\d+)-/.exec(req.headers.range ?? "")?.[1] ?? 0);
const sendFrom = (res: ServerResponse, start: number) => {
  res.writeHead(206, { "content-range": `bytes ${start}-${data.length - 1}/${data.length}`, "content-length": data.length - start });
  res.end(data.subarray(start));
};

afterEach(() => {
  web?.closeAllConnections();
  web?.close();
  web = null;
});

describe("downloading a model on a bad connection", () => {
  it("continues from where the connection fell, and asks only for what is missing", async () => {
    const starts: number[] = [];
    const url = await serving((req, res) => {
      const start = rangeStart(req);
      starts.push(start);
      if (starts.length === 1) {
        res.writeHead(200, { "content-length": data.length });
        res.write(data.subarray(0, 100_000), () => setTimeout(() => res.destroy(), 400));
        return;
      }
      sendFrom(res, start);
    });
    const file = target();
    const seen: number[] = [];
    await downloadVerified(url, file, sha, (p) => seen.push(p), undefined, fast);
    expect(starts).toHaveLength(2);
    expect(starts[1]).toBeGreaterThan(0);
    expect((await readFile(file)).equals(data)).toBe(true);
    expect(existsSync(`${file}.part`)).toBe(false);
    expect(seen.at(-1)).toBe(100);
  });

  it("starts over, without mixing data, when the server ignores the request to continue", async () => {
    const url = await serving((_, res) => {
      res.writeHead(200, { "content-length": data.length });
      res.end(data);
    });
    const file = target();
    await writeFile(`${file}.part`, data.subarray(0, 1000));
    await downloadVerified(url, file, sha, () => {}, undefined, fast);
    expect((await readFile(file)).equals(data)).toBe(true);
  });

  it("starts over when the server continues from a different point", async () => {
    let calls = 0;
    const url = await serving((req, res) => {
      calls++;
      if (req.headers.range) return sendFrom(res, 5);
      res.writeHead(200, { "content-length": data.length });
      res.end(data);
    });
    const file = target();
    await writeFile(`${file}.part`, data.subarray(0, 1000));
    await downloadVerified(url, file, sha, () => {}, undefined, fast);
    expect(calls).toBe(2);
    expect((await readFile(file)).equals(data)).toBe(true);
  });

  it("checks the whole file: a damaged start is refused, deleted, and never kept", async () => {
    const url = await serving((req, res) => sendFrom(res, rangeStart(req)));
    const file = target();
    await writeFile(`${file}.part`, Buffer.alloc(1000, 9));
    await expect(downloadVerified(url, file, sha, () => {}, undefined, fast)).rejects.toThrow("not the expected one");
    expect(existsSync(file)).toBe(false);
    expect(existsSync(`${file}.part`)).toBe(false);
    await downloadVerified(url, file, sha, () => {}, undefined, fast);
    expect((await readFile(file)).equals(data)).toBe(true);
  });

  it("recognises a file that had already arrived whole", async () => {
    const url = await serving((_, res) => {
      res.writeHead(416);
      res.end();
    });
    const file = target();
    await writeFile(`${file}.part`, data);
    await downloadVerified(url, file, sha, () => {}, undefined, fast);
    expect((await readFile(file)).equals(data)).toBe(true);
  });

  it("tries again when the server is in trouble, not when it says no", async () => {
    let calls = 0;
    const flaky = await serving((_, res) => {
      if (++calls < 3) {
        res.writeHead(503);
        return res.end();
      }
      res.writeHead(200);
      res.end(data);
    });
    await downloadVerified(flaky, target(), sha, () => {}, undefined, fast);
    expect(calls).toBe(3);
    web!.closeAllConnections();
    web!.close();

    let refused = 0;
    const gone = await serving((_, res) => {
      refused++;
      res.writeHead(404);
      res.end();
    });
    await expect(downloadVerified(gone, target(), sha, () => {}, undefined, fast)).rejects.toThrow("download failed (404)");
    expect(refused).toBe(1);
  });

  it("gives up after a long time with no data, and keeps what it had", async () => {
    const url = await serving((_, res) => {
      res.writeHead(200, { "content-length": data.length });
      res.write(data.subarray(0, 1000));
    });
    const file = target();
    await expect(downloadVerified(url, file, sha, () => {}, undefined, { idleMs: 50, retryBaseMs: 5, stallMs: 300 })).rejects.toThrow("download_stalled");
    expect(existsSync(`${file}.part`)).toBe(true);
  });

  it("stops at once when it is cancelled", async () => {
    const url = await serving((_, res) => {
      res.writeHead(200, { "content-length": data.length });
      res.write(data.subarray(0, 1000));
    });
    const stop = new AbortController();
    const going = downloadVerified(url, target(), sha, () => {}, stop.signal, { idleMs: 5000, retryBaseMs: 5, stallMs: 60_000 });
    setTimeout(() => stop.abort(), 50);
    await expect(going).rejects.toThrow();
  });
});
