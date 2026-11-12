import { readFile, realpath, stat } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import {
  createAccessPolicy,
  MANIFEST_FILE,
  normalizeRepoPath,
  readTextFile,
  scanText,
  validateManifest,
  type Manifest,
} from "@bitpull/core";
import { isInside, type PublishedRepo } from "./config.js";

export const MAX_SERVED_BYTES = 1_000_000;

async function loadManifest(repo: PublishedRepo): Promise<Manifest | null> {
  try {
    const r = validateManifest(JSON.parse(await readFile(join(repo.path, MANIFEST_FILE), "utf8")));
    return r.ok ? r.manifest : null;
  } catch {
    return null;
  }
}

type Result = { status: number; type: string; body: string };
const json = (status: number, body: unknown): Result => ({ status, type: "application/json", body: JSON.stringify(body) });

/**
 * Answers a read request for a published repo. Only files the manifest allows,
 * inside the repo folder (symlinks included), as text, without credentials.
 */
export async function handleRequest(repos: PublishedRepo[], url: URL): Promise<Result> {
  const m = /^\/v1\/repos\/([0-9a-f-]{36})\/(manifest|files)$/.exec(url.pathname);
  if (!m) return json(404, { error: "not_found" });
  const repo = repos.find((r) => r.id === m[1]);
  if (!repo) return json(404, { error: "repo_not_hosted" });
  const manifest = await loadManifest(repo);
  if (!manifest) return json(503, { error: "manifest_invalid" });
  if (m[2] === "manifest") return json(200, manifest);

  const rel = normalizeRepoPath(url.searchParams.get("path") ?? "");
  if (!rel || !createAccessPolicy(manifest)(rel)) return json(403, { error: "path_not_allowed" });

  let abs: string;
  try {
    const root = await realpath(repo.path);
    abs = await realpath(join(root, rel));
    if (!isInside(root, abs)) return json(403, { error: "path_not_allowed" });
  } catch {
    return json(404, { error: "file_not_found" });
  }
  const s = await stat(abs);
  if (!s.isFile()) return json(404, { error: "file_not_found" });
  if (s.size > MAX_SERVED_BYTES) return json(413, { error: "file_too_large" });
  const text = await readTextFile(abs, s.size);
  if (text === null) return json(415, { error: "binary_file" });
  // Second check at serve time: the file may have changed since publication.
  if (scanText(rel, text).length) return json(403, { error: "blocked_secret" });
  return { status: 200, type: "text/plain; charset=utf-8", body: text };
}

/** Starts the HTTP server other nodes read published files from. */
export function startFileServer(getRepos: () => PublishedRepo[], port: number, host = "0.0.0.0"): Promise<Server> {
  const server = createServer(async (req, res) => {
    try {
      if (req.method !== "GET") {
        res.writeHead(405).end();
        return;
      }
      const r = await handleRequest(getRepos(), new URL(req.url ?? "/", "http://localhost"));
      res.writeHead(r.status, { "content-type": r.type, "x-content-type-options": "nosniff" }).end(r.body);
    } catch {
      res.writeHead(500, { "content-type": "application/json" }).end('{"error":"internal"}');
    }
  });
  return new Promise((resolve) => server.listen(port, host, () => resolve(server)));
}
