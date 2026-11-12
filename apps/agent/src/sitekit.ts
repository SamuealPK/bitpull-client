import { mkdir, readdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { ToolError } from "./tools.js";

/**
 * "New site": a folder with a small, ordinary starting point (Vite), and a BITPULL.md that tells the agent
 * how to build, check in the preview and publish it. Nothing is downloaded here: the agent (or the person)
 * runs npm install, with the usual approvals.
 */

export type SiteTemplate = "static" | "react";

export const SITES_DIR = () => join(homedir(), "BitPull Sites");

/** A folder name from what the person called the site: letters, digits and dashes. */
export function siteSlug(name: string): string {
  const s = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return s || "my-site";
}

const GUIDE = (name: string, description: string, react: boolean) => `# ${name}

${description ? `What the person wants: ${description}\n` : ""}
This is a website made with BitPull. Guidance for the AI agent working on it:

- Stack: Vite${react ? " + React (JSX in src/)" : " with plain HTML, CSS and JavaScript (src/)"}. Keep it simple and fast; no heavy frameworks unless asked.
- Start: \`npm install\` once, then the serve action with \`npm run dev\`. Check every change in the preview: look, fix the errors it shows, try buttons and forms with click and type, and take a screenshot to judge the design.
- Build: \`npm run build\` writes the site to \`dist/\`. Publishing (Cloudflare or Vercel) is done by the person with the Publish button, or with the publish action, which the person approves.
- Design: responsive (phone first), accessible (labels, alt text, contrast), real content instead of lorem ipsum when the person gave details.
- Services: when the site needs a database or Redis, use create_service (Supabase, Neon or Upstash). Their addresses and keys are written to \`.env.local\`, which you cannot read: use the variable names it reports. In the browser only \`VITE_\` variables exist (\`import.meta.env.VITE_SUPABASE_URL\`); server-only secrets (DATABASE_URL, UPSTASH_REDIS_REST_TOKEN) must never be used in browser code.
`;

const GITIGNORE = "node_modules\ndist\n.env\n.env.*\n!.env.example\n.DS_Store\n";

function files(name: string, description: string, template: SiteTemplate): Record<string, string> {
  const title = name.replace(/[<>&"]/g, "");
  const react = template === "react";
  const pkg = {
    name: siteSlug(name),
    private: true,
    version: "0.1.0",
    type: "module",
    scripts: { dev: "vite", build: "vite build", preview: "vite preview" },
    ...(react ? { dependencies: { react: "^19.1.0", "react-dom": "^19.1.0" } } : {}),
    devDependencies: { vite: "^7.1.0", ...(react ? { "@vitejs/plugin-react": "^5.0.0" } : {}) },
  };
  const css = `:root { color-scheme: light dark; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; line-height: 1.5; }
body { margin: 0; }
main { max-width: 960px; margin: 0 auto; padding: 48px 20px; }
h1 { font-size: clamp(2rem, 5vw, 3.2rem); margin: 0 0 12px; }
`;
  const out: Record<string, string> = {
    "package.json": `${JSON.stringify(pkg, null, 2)}\n`,
    ".gitignore": GITIGNORE,
    "BITPULL.md": GUIDE(name, description, react),
    "src/style.css": css,
  };
  if (react) {
    out["index.html"] = `<!doctype html>\n<html lang="en">\n  <head>\n    <meta charset="UTF-8" />\n    <meta name="viewport" content="width=device-width, initial-scale=1.0" />\n    <title>${title}</title>\n  </head>\n  <body>\n    <div id="root"></div>\n    <script type="module" src="/src/main.jsx"></script>\n  </body>\n</html>\n`;
    out["vite.config.js"] = `import { defineConfig } from "vite";\nimport react from "@vitejs/plugin-react";\n\nexport default defineConfig({ plugins: [react()] });\n`;
    out["src/main.jsx"] = `import { StrictMode } from "react";\nimport { createRoot } from "react-dom/client";\nimport App from "./App.jsx";\nimport "./style.css";\n\ncreateRoot(document.getElementById("root")).render(\n  <StrictMode>\n    <App />\n  </StrictMode>,\n);\n`;
    out["src/App.jsx"] = `export default function App() {\n  return (\n    <main>\n      <h1>${title}</h1>\n      <p>Your site is ready. Ask the agent to build it.</p>\n    </main>\n  );\n}\n`;
  } else {
    out["index.html"] = `<!doctype html>\n<html lang="en">\n  <head>\n    <meta charset="UTF-8" />\n    <meta name="viewport" content="width=device-width, initial-scale=1.0" />\n    <title>${title}</title>\n    <link rel="stylesheet" href="/src/style.css" />\n  </head>\n  <body>\n    <main>\n      <h1>${title}</h1>\n      <p>Your site is ready. Ask the agent to build it.</p>\n    </main>\n    <script type="module" src="/src/main.js"></script>\n  </body>\n</html>\n`;
    out["src/main.js"] = `// The site's JavaScript.\n`;
  }
  return out;
}

/**
 * Makes the folder of a new site in `parent` (by default ~/BitPull Sites). A name already in use gets a
 * number, and an existing non-empty folder is never written into.
 */
export async function createSite(o: { name: string; description?: string; template?: SiteTemplate; parent?: string }): Promise<{ folder: string; prompt: string }> {
  const name = o.name.trim().slice(0, 80);
  if (!name) throw new ToolError("site_name_missing");
  const parent = o.parent ?? SITES_DIR();
  await mkdir(parent, { recursive: true });
  const base = siteSlug(name);
  let folder = "";
  for (let i = 1; i < 100; i++) {
    const candidate = join(parent, i === 1 ? base : `${base}-${i}`);
    const entries = await readdir(candidate).catch(() => null);
    if (entries === null || entries.length === 0) {
      folder = candidate;
      break;
    }
  }
  if (!folder) throw new ToolError("site_folder_taken");
  const description = (o.description ?? "").trim().slice(0, 4000);
  for (const [rel, text] of Object.entries(files(name, description, o.template ?? "static"))) {
    await mkdir(join(folder, rel, ".."), { recursive: true });
    await writeFile(join(folder, rel), text, { flag: "wx" });
  }
  // The first request for the agent: the person can change it before sending.
  const prompt = description
    ? `Build this site: ${description}\nInstall the dependencies, start it with serve, and check it in the preview (look, fix errors, try the buttons and forms, take a screenshot) until it works and looks good.`
    : "Install the dependencies, start the site with serve and show it in the preview.";
  return { folder, prompt };
}
