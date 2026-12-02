// Tries the app on this computer: the server (Cloudflare's own runtime, with a local database and file
// storage) and the pages with live reload. The preview opens the pages; /api and /auth go to the server.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";

const port = process.env.PORT || "5173";
if (!existsSync("dist/index.html")) {
  mkdirSync("dist", { recursive: true });
  writeFileSync("dist/index.html", "<!doctype html><title>building</title>");
}
const run = (args, quiet) => {
  const child = spawn("npx", args, { stdio: quiet ? ["ignore", "pipe", "pipe"] : "inherit", shell: process.platform === "win32" });
  // The server's own address is not the one to open: only the pages' address is printed as a link.
  if (quiet) for (const s of [child.stdout, child.stderr]) s.on("data", (d) => process.stdout.write(String(d).replace(/https?:\/\/(127\.0\.0\.1|localhost|0\.0\.0\.0):8788/g, "server port 8788")));
  return child;
};
const migrate = run(["wrangler", "d1", "migrations", "apply", "DB", "--local"]);
migrate.on("exit", () => {
  const server = run(["wrangler", "dev", "--port", "8788", "--ip", "127.0.0.1"], true);
  const pages = run(["vite", "--port", port, "--host", "127.0.0.1"]);
  const stop = () => {
    server.kill();
    pages.kill();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  server.on("exit", stop);
  pages.on("exit", stop);
});
