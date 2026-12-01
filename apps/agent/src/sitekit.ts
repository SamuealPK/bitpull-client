import { mkdir, readdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { ToolError } from "./tools.js";

/**
 * "New site": a folder with a small, ordinary starting point and a BITPULL.md that tells the agent how to
 * build, check in the preview and publish it. The plain site is only HTML, CSS and JavaScript: it shows at
 * once, with nothing to install, on every system. The React site uses Vite, whose packages the preview
 * installs by itself (the person approves).
 */

export type SiteTemplate = "static" | "react" | "app";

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

${react ? "- Stack: Vite + React (JSX in src/). Keep it simple and fast; no heavy frameworks unless asked." : "- Stack: plain HTML, CSS and JavaScript, with no build step and no packages: index.html, style.css and script.js (more pages as more .html files). Keep it that way unless the person asks for a framework: it works on every computer with nothing to install."}
- Start: the serve action with no command. BitPull finds how to start the folder and installs what it needs. Check every change in the preview: look, fix the errors it shows, try buttons and forms with click and type, and take a screenshot to judge the design.
- Publish: the person presses Publish (BitPull's own hosting needs no account; Cloudflare or Vercel use the person's account), or you use the publish action, which the person approves.${react ? " \`npm run build\` writes the site to \`dist/\`." : ""}
- Design: responsive (phone first), accessible (labels, alt text, contrast), real content instead of lorem ipsum when the person gave details.
- Services: when the site needs a database or Redis, use create_service (Supabase, Neon or Upstash). Their addresses and keys are written to \`.env.local\`, which you cannot read: use the variable names it reports. In the browser only \`VITE_\` variables exist (\`import.meta.env.VITE_SUPABASE_URL\`); server-only secrets (DATABASE_URL, UPSTASH_REDIS_REST_TOKEN) must never be used in browser code.
`;

/** "New app": React with sign-up, sign-in and a table of each person's own rows, on the person's Supabase. */
const APP_GUIDE = (name: string, description: string) => `# ${name}

${description ? `What the person wants: ${description}\n` : ""}
This is a web app made with BitPull: Vite + React, with accounts and a database on the person's own Supabase. Guidance for the AI agent working on it:

- Database: if \`.env.local\` has no \`VITE_SUPABASE_URL\` yet, use create_service with "supabase" first (the person approves; it needs their Supabase account connected in BitPull). BitPull then applies every file of \`supabase/migrations/\` in order. A new table or a change to one goes in a NEW numbered file there (\`0002_….sql\`), never by editing an old one; then create_service with "supabase" and "migrate":true applies it to the existing project.
- Security: every table has Row Level Security on, with policies that let a signed-in person read and write only their own rows (\`user_id = auth.uid()\`), like \`notes\` in \`0001_notes.sql\`. Never turn it off. The browser only has the public key (\`VITE_SUPABASE_ANON_KEY\`); \`SUPABASE_SERVICE_ROLE_KEY\` must never reach browser code.
- Accounts: \`src/Auth.jsx\` (sign up, sign in, sign out with email and password, via supabase-js). Supabase sends a confirmation email by default; the person can change it in Supabase › Authentication.
- Start: the serve action with no command (BitPull installs the packages). Check every change in the preview: sign up with a test address, sign in, add and delete a note, sign out.
- Publish: the person presses Publish, or the publish action (\`npm run build\` writes \`dist/\`). After the first publication, add the site's address in Supabase › Authentication › URL Configuration so that email links come back to it.
`;

const NOTES_SQL = `-- Each person's own notes: an example of a table protected by Row Level Security.
create table if not exists public.notes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  text text not null check (char_length(text) between 1 and 2000),
  created_at timestamptz not null default now()
);

alter table public.notes enable row level security;

create policy "notes: read own" on public.notes for select to authenticated using (user_id = (select auth.uid()));
create policy "notes: add own" on public.notes for insert to authenticated with check (user_id = (select auth.uid()));
create policy "notes: change own" on public.notes for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "notes: delete own" on public.notes for delete to authenticated using (user_id = (select auth.uid()));
`;

function appFiles(name: string, description: string): Record<string, string> {
  const title = name.replace(/[<>&"\\`${}]/g, "");
  const pkg = {
    name: siteSlug(name),
    private: true,
    version: "0.1.0",
    type: "module",
    scripts: { dev: "vite", build: "vite build", preview: "vite preview" },
    dependencies: { "@supabase/supabase-js": "^2.58.0", react: "^19.1.0", "react-dom": "^19.1.0" },
    devDependencies: { vite: "^7.1.0", "@vitejs/plugin-react": "^5.0.0" },
  };
  return {
    ".gitignore": GITIGNORE,
    "BITPULL.md": APP_GUIDE(name, description),
    "package.json": `${JSON.stringify(pkg, null, 2)}\n`,
    "vite.config.js": `import { defineConfig } from "vite";\nimport react from "@vitejs/plugin-react";\n\nexport default defineConfig({ plugins: [react()] });\n`,
    "index.html": `<!doctype html>\n<html lang="en">\n  <head>\n    <meta charset="UTF-8" />\n    <meta name="viewport" content="width=device-width, initial-scale=1.0" />\n    <title>${title}</title>\n  </head>\n  <body>\n    <div id="root"></div>\n    <script type="module" src="/src/main.jsx"></script>\n  </body>\n</html>\n`,
    "supabase/migrations/0001_notes.sql": NOTES_SQL,
    "src/main.jsx": `import { StrictMode } from "react";\nimport { createRoot } from "react-dom/client";\nimport App from "./App.jsx";\nimport "./style.css";\n\ncreateRoot(document.getElementById("root")).render(\n  <StrictMode>\n    <App />\n  </StrictMode>,\n);\n`,
    "src/supabase.js": `import { createClient } from "@supabase/supabase-js";\n\n// Written by BitPull when the database is connected (create_service "supabase"): public values only.\nconst url = import.meta.env.VITE_SUPABASE_URL;\nconst key = import.meta.env.VITE_SUPABASE_ANON_KEY;\n\nexport const ready = Boolean(url && key);\nexport const supabase = ready ? createClient(url, key) : null;\n`,
    "src/Auth.jsx": `import { useState } from "react";\nimport { supabase } from "./supabase.js";\n\n/** Sign up and sign in with email and password. */\nexport default function Auth() {\n  const [email, setEmail] = useState("");\n  const [password, setPassword] = useState("");\n  const [message, setMessage] = useState("");\n  const [busy, setBusy] = useState(false);\n\n  async function go(kind) {\n    setBusy(true);\n    setMessage("");\n    const { error } = kind === "up" ? await supabase.auth.signUp({ email, password }) : await supabase.auth.signInWithPassword({ email, password });\n    setBusy(false);\n    if (error) setMessage(error.message);\n    else if (kind === "up") setMessage("Check your email to confirm the account, then sign in.");\n  }\n\n  return (\n    <form className="card" onSubmit={(e) => { e.preventDefault(); go("in"); }}>\n      <h2>Sign in</h2>\n      <label>Email<input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>\n      <label>Password<input type="password" autoComplete="current-password" required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} /></label>\n      <div className="row">\n        <button type="submit" disabled={busy}>Sign in</button>\n        <button type="button" className="secondary" disabled={busy} onClick={() => go("up")}>Create account</button>\n      </div>\n      {message && <p role="status">{message}</p>}\n    </form>\n  );\n}\n`,
    "src/App.jsx": `import { useEffect, useState } from "react";\nimport Auth from "./Auth.jsx";\nimport { ready, supabase } from "./supabase.js";\n\nexport default function App() {\n  const [session, setSession] = useState(null);\n  const [notes, setNotes] = useState([]);\n  const [text, setText] = useState("");\n\n  useEffect(() => {\n    if (!ready) return;\n    supabase.auth.getSession().then(({ data }) => setSession(data.session));\n    const { data } = supabase.auth.onAuthStateChange((_event, s) => setSession(s));\n    return () => data.subscription.unsubscribe();\n  }, []);\n\n  async function load() {\n    const { data } = await supabase.from("notes").select("id, text, created_at").order("created_at", { ascending: false });\n    setNotes(data ?? []);\n  }\n  useEffect(() => { if (session) load(); }, [session]);\n\n  async function add(e) {\n    e.preventDefault();\n    if (!text.trim()) return;\n    await supabase.from("notes").insert({ text: text.trim() });\n    setText("");\n    load();\n  }\n  async function remove(id) {\n    await supabase.from("notes").delete().eq("id", id);\n    load();\n  }\n\n  if (!ready) {\n    return (\n      <main>\n        <h1>${title}</h1>\n        <p className="card">The database is not connected yet. Ask the agent: <em>connect the Supabase database</em>.</p>\n      </main>\n    );\n  }\n  return (\n    <main>\n      <header className="row">\n        <h1>${title}</h1>\n        {session && <button className="secondary" onClick={() => supabase.auth.signOut()}>Sign out</button>}\n      </header>\n      {!session ? (\n        <Auth />\n      ) : (\n        <section className="card">\n          <p>Signed in as {session.user.email}. Only you can see your notes.</p>\n          <form className="row" onSubmit={add}>\n            <input aria-label="New note" placeholder="Write a note" value={text} onChange={(e) => setText(e.target.value)} />\n            <button type="submit">Add</button>\n          </form>\n          <ul>\n            {notes.map((n) => (\n              <li key={n.id} className="row">\n                <span>{n.text}</span>\n                <button className="secondary" aria-label="Delete" onClick={() => remove(n.id)}>×</button>\n              </li>\n            ))}\n          </ul>\n        </section>\n      )}\n    </main>\n  );\n}\n`,
    "src/style.css": `:root { color-scheme: light dark; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; line-height: 1.5; }\nbody { margin: 0; }\nmain { max-width: 720px; margin: 0 auto; padding: 40px 20px; }\nh1 { font-size: clamp(1.8rem, 5vw, 2.6rem); margin: 0; }\nheader.row { justify-content: space-between; margin-bottom: 24px; }\n.row { display: flex; gap: 8px; align-items: center; }\n.card { border: 1px solid color-mix(in srgb, currentColor 20%, transparent); border-radius: 12px; padding: 20px; display: grid; gap: 12px; }\nlabel { display: grid; gap: 4px; font-size: 14px; }\ninput { font: inherit; padding: 8px 10px; border-radius: 8px; border: 1px solid color-mix(in srgb, currentColor 30%, transparent); flex: 1; }\nbutton { font: inherit; padding: 8px 14px; border-radius: 8px; border: 0; background: #2563eb; color: #fff; cursor: pointer; }\nbutton.secondary { background: transparent; color: inherit; border: 1px solid color-mix(in srgb, currentColor 30%, transparent); }\nul { list-style: none; padding: 0; margin: 0; display: grid; gap: 6px; }\nli.row { justify-content: space-between; }\n`,
  };
}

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
    ".gitignore": GITIGNORE,
    "BITPULL.md": GUIDE(name, description, react),
  };
  if (react) {
    out["package.json"] = `${JSON.stringify(pkg, null, 2)}\n`;
    out["src/style.css"] = css;
    out["index.html"] = `<!doctype html>\n<html lang="en">\n  <head>\n    <meta charset="UTF-8" />\n    <meta name="viewport" content="width=device-width, initial-scale=1.0" />\n    <title>${title}</title>\n  </head>\n  <body>\n    <div id="root"></div>\n    <script type="module" src="/src/main.jsx"></script>\n  </body>\n</html>\n`;
    out["vite.config.js"] = `import { defineConfig } from "vite";\nimport react from "@vitejs/plugin-react";\n\nexport default defineConfig({ plugins: [react()] });\n`;
    out["src/main.jsx"] = `import { StrictMode } from "react";\nimport { createRoot } from "react-dom/client";\nimport App from "./App.jsx";\nimport "./style.css";\n\ncreateRoot(document.getElementById("root")).render(\n  <StrictMode>\n    <App />\n  </StrictMode>,\n);\n`;
    out["src/App.jsx"] = `export default function App() {\n  return (\n    <main>\n      <h1>${title}</h1>\n      <p>Your site is ready. Ask the agent to build it.</p>\n    </main>\n  );\n}\n`;
  } else {
    // Relative links: the same files work in the preview, on any hosting and opened from the disk.
    out["index.html"] = `<!doctype html>\n<html lang="en">\n  <head>\n    <meta charset="UTF-8" />\n    <meta name="viewport" content="width=device-width, initial-scale=1.0" />\n    <title>${title}</title>\n    <link rel="stylesheet" href="style.css" />\n  </head>\n  <body>\n    <main>\n      <h1>${title}</h1>\n      <p>Your site is ready. Ask the agent to build it.</p>\n    </main>\n    <script src="script.js"></script>\n  </body>\n</html>\n`;
    out["style.css"] = css;
    out["script.js"] = `// The site's JavaScript.\n`;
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
  const template = o.template ?? "static";
  for (const [rel, text] of Object.entries(template === "app" ? appFiles(name, description) : files(name, description, template))) {
    await mkdir(join(folder, rel, ".."), { recursive: true });
    await writeFile(join(folder, rel), text, { flag: "wx" });
  }
  // The first request for the agent: the person can change it before sending.
  const prompt = template === "app"
    ? `${description ? `Build this app: ${description}\n` : ""}First connect the database with create_service "supabase" (it creates the project on my Supabase account and applies supabase/migrations). Then start the app with serve and check it in the preview: create an account, sign in, add and delete a note, sign out.${description ? " Then build what I asked, keeping Row Level Security on every table." : ""}`
    : description
    ? `Build this site: ${description}\nStart it with serve (no command needed) and check it in the preview (look, fix errors, try the buttons and forms, take a screenshot) until it works and looks good.`
    : "Start the site with serve (no command needed) and show it in the preview.";
  return { folder, prompt };
}
