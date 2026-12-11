import { mkdir, readdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { ToolError } from "./tools.js";
import { FULLSTACK_FILES, FULLSTACK_PY_FILES } from "./fullstackkit.js";

/** "App with BitPull backend": React pages, a server on Cloudflare Workers, database, files and sign-in, with no account. */
function fullstackFiles(name: string, description: string, python = false): Record<string, string> {
  // The name goes into HTML, JSX and Markdown: only characters that are plain text in all three.
  const title = name.replace(/[<>&"'`\\{}$]/g, "").trim() || "My app";
  const fill = (t: string) => t.replaceAll("__TITLE__", title).replaceAll("__SLUG__", siteSlug(name)).replaceAll("__DESCRIPTION__", description ? `What the person wants: ${description.replace(/\r/g, "")}\n` : "");
  return Object.fromEntries(Object.entries(python ? FULLSTACK_PY_FILES : FULLSTACK_FILES).map(([rel, text]) => [rel, fill(text)]));
}

/**
 * "New site": a folder with a small, ordinary starting point and a BITPULL.md that tells the agent how to
 * build, check in the preview and publish it. The plain site is only HTML, CSS and JavaScript: it shows at
 * once, with nothing to install, on every system. The React site uses Vite, whose packages the preview
 * installs by itself (the person approves).
 */

export type SiteTemplate = "static" | "react" | "vue" | "svelte" | "nextjs" | "astro" | "app" | "mobile" | "fullstack" | "fullstack-python" | "php";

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
- Outside services (payments, email, maps, AI, SMS…): use use_connector with the service (\`{"action":"use_connector","service":"stripe"}\`) by yourself whenever a request needs one. The person's keys, saved once in their BitPull account, go to \`.env.local\` (you cannot read it) and you get the variable names: public keys${react ? " also as \`VITE_…\` (\`import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY\`)" : ""} are fine in pages, secret keys only in server code. "not_connected": the person sees a "Connect" button; go on and try again later. Never ask for a key in the chat and never write one in a file.
`;

/** "New app": React with sign-up, sign-in and a table of each person's own rows, on the person's Supabase. */
const APP_GUIDE = (name: string, description: string) => `# ${name}

${description ? `What the person wants: ${description}\n` : ""}
This is a web app made with BitPull: Vite + React, with accounts and a database on the person's own Supabase. Guidance for the AI agent working on it:

- Database: if \`.env.local\` has no \`VITE_SUPABASE_URL\` yet, use create_service with "supabase" first (the person approves; it needs their Supabase account connected in BitPull). BitPull then applies every file of \`supabase/migrations/\` in order. A new table or a change to one goes in a NEW numbered file there (\`0002_….sql\`), never by editing an old one; then create_service with "supabase" and "migrate":true applies it to the existing project.
- Security: every table has Row Level Security on, with policies that let a signed-in person read and write only their own rows (\`user_id = auth.uid()\`), like \`notes\` in \`0001_notes.sql\`. Never turn it off. The browser only has the public key (\`VITE_SUPABASE_ANON_KEY\`); \`SUPABASE_SERVICE_ROLE_KEY\` must never reach browser code.
- Accounts: \`src/Auth.jsx\` (sign up, sign in, sign out with email and password, and "Continue with Google" / "Continue with GitHub", via supabase-js). Supabase sends a confirmation email by default; the person can change it in Supabase › Authentication.
- Google and GitHub sign-in work once they are turned on in Supabase › Authentication › Providers, with the person's own OAuth app: for GitHub at github.com/settings/developers (New OAuth App), for Google at console.cloud.google.com (APIs & Services › Credentials › OAuth client ID, type Web). The callback URL to paste there is \`https://<project ref>.supabase.co/auth/v1/callback\` (the ref is in \`.env.local\`, VITE_SUPABASE_URL). Tell the person these steps in plain words; never ask for the client secret: they paste it in Supabase themselves. BitPull already lets sign-in come back to the preview (localhost); after publishing, the site's address goes in Authentication › URL Configuration.
- Start: the serve action with no command (BitPull installs the packages). Check every change in the preview: sign up with a test address, sign in, add and delete a note, sign out.
- Outside services (Stripe, Resend, OpenAI, Google Maps…): use_connector with the service, by yourself when a request needs one. Keys go to \`.env.local\` (you cannot read it); you get the names. The browser only reads public keys as \`VITE_…\`; secret keys need a server (Supabase Edge Functions, or an app with BitPull's backend). "not_connected": the person sees a "Connect" button. Never ask for a key in the chat.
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
    "src/Auth.jsx": `import { useState } from "react";\nimport { supabase } from "./supabase.js";\n\n/** Sign up and sign in with email and password, or with Google or GitHub. */\nexport default function Auth() {\n  const [email, setEmail] = useState("");\n  const [password, setPassword] = useState("");\n  const [message, setMessage] = useState("");\n  const [busy, setBusy] = useState(false);\n\n  async function go(kind) {\n    setBusy(true);\n    setMessage("");\n    const { error } = kind === "up" ? await supabase.auth.signUp({ email, password }) : await supabase.auth.signInWithPassword({ email, password });\n    setBusy(false);\n    if (error) setMessage(error.message);\n    else if (kind === "up") setMessage("Check your email to confirm the account, then sign in.");\n  }\n\n  // Google or GitHub: turned on in Supabase › Authentication › Providers (see BITPULL.md).\n  async function oauth(provider) {\n    setMessage("");\n    const { error } = await supabase.auth.signInWithOAuth({ provider, options: { redirectTo: window.location.origin } });\n    if (error) setMessage(/not enabled|unsupported provider/i.test(error.message) ? provider + " sign-in is not turned on yet: ask the agent how to turn it on." : error.message);\n  }\n\n  return (\n    <form className="card" onSubmit={(e) => { e.preventDefault(); go("in"); }}>\n      <h2>Sign in</h2>\n      <div className="row">\n        <button type="button" className="secondary" onClick={() => oauth("google")}>Continue with Google</button>\n        <button type="button" className="secondary" onClick={() => oauth("github")}>Continue with GitHub</button>\n      </div>\n      <p className="muted">or with your email</p>\n      <label>Email<input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>\n      <label>Password<input type="password" autoComplete="current-password" required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} /></label>\n      <div className="row">\n        <button type="submit" disabled={busy}>Sign in</button>\n        <button type="button" className="secondary" disabled={busy} onClick={() => go("up")}>Create account</button>\n      </div>\n      {message && <p role="status">{message}</p>}\n    </form>\n  );\n}\n`,

    "src/App.jsx": `import { useEffect, useState } from "react";\nimport Auth from "./Auth.jsx";\nimport { ready, supabase } from "./supabase.js";\n\nexport default function App() {\n  const [session, setSession] = useState(null);\n  const [notes, setNotes] = useState([]);\n  const [text, setText] = useState("");\n\n  useEffect(() => {\n    if (!ready) return;\n    supabase.auth.getSession().then(({ data }) => setSession(data.session));\n    const { data } = supabase.auth.onAuthStateChange((_event, s) => setSession(s));\n    return () => data.subscription.unsubscribe();\n  }, []);\n\n  async function load() {\n    const { data } = await supabase.from("notes").select("id, text, created_at").order("created_at", { ascending: false });\n    setNotes(data ?? []);\n  }\n  useEffect(() => { if (session) load(); }, [session]);\n\n  async function add(e) {\n    e.preventDefault();\n    if (!text.trim()) return;\n    await supabase.from("notes").insert({ text: text.trim() });\n    setText("");\n    load();\n  }\n  async function remove(id) {\n    await supabase.from("notes").delete().eq("id", id);\n    load();\n  }\n\n  if (!ready) {\n    return (\n      <main>\n        <h1>${title}</h1>\n        <p className="card">The database is not connected yet. Ask the agent: <em>connect the Supabase database</em>.</p>\n      </main>\n    );\n  }\n  return (\n    <main>\n      <header className="row">\n        <h1>${title}</h1>\n        {session && <button className="secondary" onClick={() => supabase.auth.signOut()}>Sign out</button>}\n      </header>\n      {!session ? (\n        <Auth />\n      ) : (\n        <section className="card">\n          <p>Signed in as {session.user.email}. Only you can see your notes.</p>\n          <form className="row" onSubmit={add}>\n            <input aria-label="New note" placeholder="Write a note" value={text} onChange={(e) => setText(e.target.value)} />\n            <button type="submit">Add</button>\n          </form>\n          <ul>\n            {notes.map((n) => (\n              <li key={n.id} className="row">\n                <span>{n.text}</span>\n                <button className="secondary" aria-label="Delete" onClick={() => remove(n.id)}>×</button>\n              </li>\n            ))}\n          </ul>\n        </section>\n      )}\n    </main>\n  );\n}\n`,
    "src/style.css": `:root { color-scheme: light dark; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; line-height: 1.5; }\nbody { margin: 0; }\nmain { max-width: 720px; margin: 0 auto; padding: 40px 20px; }\nh1 { font-size: clamp(1.8rem, 5vw, 2.6rem); margin: 0; }\nheader.row { justify-content: space-between; margin-bottom: 24px; }\n.row { display: flex; gap: 8px; align-items: center; }\n.card { border: 1px solid color-mix(in srgb, currentColor 20%, transparent); border-radius: 12px; padding: 20px; display: grid; gap: 12px; }\nlabel { display: grid; gap: 4px; font-size: 14px; }\ninput { font: inherit; padding: 8px 10px; border-radius: 8px; border: 1px solid color-mix(in srgb, currentColor 30%, transparent); flex: 1; }\nbutton { font: inherit; padding: 8px 14px; border-radius: 8px; border: 0; background: #2563eb; color: #fff; cursor: pointer; }\nbutton.secondary { background: transparent; color: inherit; border: 1px solid color-mix(in srgb, currentColor 30%, transparent); }\nul { list-style: none; padding: 0; margin: 0; display: grid; gap: 6px; }\nli.row { justify-content: space-between; }\n.muted { opacity: .7; margin: 0; font-size: 14px; }\n`,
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
 * Vue, Svelte, Next.js and Astro (gap analysis, 2026-12-11), besides React: the files of a working start. The agent
 * runs npm install the first time (serve does it by itself). Next.js and Astro build static sites (out/ and dist/),
 * so they publish everywhere; Next.js server features need Vercel.
 */
const FW_GUIDE = (name: string, description: string, fw: "vue" | "svelte" | "nextjs" | "astro") => `# ${name}

${description ? `What the person wants: ${description}\n` : ""}
This is a website made with BitPull: ${{ vue: "Vite + Vue 3 (single-file components in src/)", svelte: "Vite + Svelte 5 (components in src/)", nextjs: "Next.js (App Router, pages in app/), exported as a static site", astro: "Astro (pages in src/pages/, components in src/components/), built as a static site" }[fw]}. Guidance for the AI agent working on it:

- Start: the serve action with no command (it runs npm install and \`npm run dev\`). Check every change in the preview: look, fix the errors it shows, try buttons and forms, take a screenshot to judge the design.
- Build: \`npm run build\` writes the site to \`${fw === "nextjs" ? "out/" : "dist/"}\`.${fw === "nextjs" ? " The site is exported as static files (output: \"export\" in next.config.mjs): no server routes, server actions or image optimisation unless the person publishes on Vercel and asks for them." : ""}
- Publish: the person presses Publish (BitPull's own hosting, or their Cloudflare or Vercel account).
- Design: responsive (phone first), accessible (labels, alt text, contrast), real content instead of lorem ipsum.
- Outside services: use_connector by yourself when a request needs one; keys go to \`.env.local\` (you cannot read it). Never write a key in a file.
`;

function fwFiles(name: string, description: string, fw: "vue" | "svelte" | "nextjs" | "astro"): Record<string, string> {
  const title = name.replace(/[<>&"]/g, "");
  const slug = siteSlug(name) || "site";
  const css = `:root { color-scheme: light dark; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; line-height: 1.5; }\nbody { margin: 0; }\nmain { max-width: 960px; margin: 0 auto; padding: 48px 20px; }\nh1 { font-size: clamp(2rem, 5vw, 3.2rem); margin: 0 0 12px; }\n`;
  const index = (entry: string, mount: string) => `<!doctype html>\n<html lang="en">\n  <head>\n    <meta charset="UTF-8" />\n    <meta name="viewport" content="width=device-width, initial-scale=1.0" />\n    <title>${title}</title>\n  </head>\n  <body>\n    <div id="${mount}"></div>\n    <script type="module" src="${entry}"></script>\n  </body>\n</html>\n`;
  const pkg = (o: object) => `${JSON.stringify({ name: slug, private: true, version: "0.1.0", type: "module", ...o }, null, 2)}\n`;
  const base = { ".gitignore": GITIGNORE + (fw === "nextjs" ? ".next\nout\n" : fw === "astro" ? ".astro\n" : ""), "BITPULL.md": FW_GUIDE(name, description, fw) };
  if (fw === "vue")
    return {
      ...base,
      "package.json": pkg({ scripts: { dev: "vite", build: "vite build", preview: "vite preview" }, dependencies: { vue: "^3.5.13" }, devDependencies: { vite: "^7.1.0", "@vitejs/plugin-vue": "^6.0.0" } }),
      "vite.config.js": `import { defineConfig } from "vite";\nimport vue from "@vitejs/plugin-vue";\n\nexport default defineConfig({ plugins: [vue()] });\n`,
      "index.html": index("/src/main.js", "app"),
      "src/main.js": `import { createApp } from "vue";\nimport App from "./App.vue";\nimport "./style.css";\n\ncreateApp(App).mount("#app");\n`,
      "src/App.vue": `<template>\n  <main>\n    <h1>${title}</h1>\n    <p>Your site is ready. Ask the agent to build it.</p>\n  </main>\n</template>\n`,
      "src/style.css": css,
    };
  if (fw === "svelte")
    return {
      ...base,
      "package.json": pkg({ scripts: { dev: "vite", build: "vite build", preview: "vite preview" }, devDependencies: { vite: "^7.1.0", svelte: "^5.16.0", "@sveltejs/vite-plugin-svelte": "^6.0.0" } }),
      "vite.config.js": `import { defineConfig } from "vite";\nimport { svelte } from "@sveltejs/vite-plugin-svelte";\n\nexport default defineConfig({ plugins: [svelte()] });\n`,
      "index.html": index("/src/main.js", "app"),
      "src/main.js": `import { mount } from "svelte";\nimport App from "./App.svelte";\nimport "./style.css";\n\nmount(App, { target: document.getElementById("app") });\n`,
      "src/App.svelte": `<main>\n  <h1>${title}</h1>\n  <p>Your site is ready. Ask the agent to build it.</p>\n</main>\n`,
      "src/style.css": css,
    };
  if (fw === "nextjs")
    return {
      ...base,
      "package.json": pkg({ scripts: { dev: "next dev", build: "next build", start: "next start" }, dependencies: { next: "^15.5.0", react: "^19.1.0", "react-dom": "^19.1.0" } }),
      "next.config.mjs": `/** Static export: the site is plain files in out/, so it publishes on any hosting. */\nconst nextConfig = { output: "export", images: { unoptimized: true } };\n\nexport default nextConfig;\n`,
      "app/layout.jsx": `import "./globals.css";\n\nexport const metadata = { title: ${JSON.stringify(title)} };\n\nexport default function RootLayout({ children }) {\n  return (\n    <html lang="en">\n      <body>{children}</body>\n    </html>\n  );\n}\n`,
      "app/page.jsx": `export default function Home() {\n  return (\n    <main>\n      <h1>${title}</h1>\n      <p>Your site is ready. Ask the agent to build it.</p>\n    </main>\n  );\n}\n`,
      "app/globals.css": css,
    };
  return {
    ...base,
    "package.json": pkg({ scripts: { dev: "astro dev", build: "astro build", preview: "astro preview" }, dependencies: { astro: "^5.13.0" } }),
    "astro.config.mjs": `import { defineConfig } from "astro/config";\n\nexport default defineConfig({});\n`,
    "src/pages/index.astro": `---\nimport "../styles/global.css";\nconst title = ${JSON.stringify(title)};\n---\n<html lang="en">\n  <head>\n    <meta charset="utf-8" />\n    <meta name="viewport" content="width=device-width, initial-scale=1" />\n    <title>{title}</title>\n  </head>\n  <body>\n    <main>\n      <h1>{title}</h1>\n      <p>Your site is ready. Ask the agent to build it.</p>\n    </main>\n  </body>\n</html>\n`,
    "src/styles/global.css": css,
  };
}

/**
 * Makes the folder of a new site in `parent` (by default ~/BitPull Sites). A name already in use gets a
 * number, and an existing non-empty folder is never written into.
 */
/**
 * "Phone app": an Expo (React Native) app, shown in the preview as a web page and opened on the person's own
 * phone with the Expo Go app (a QR code in Projects). From 0.1.64 the action mobile_stores prepares it for the App Store and Google Play. Expo chooses the package
 * versions itself (npx expo install), so they always match the Expo Go the phone has.
 */
const MOBILE_GUIDE = (name: string, description: string) => `# ${name}

${description ? `What the person wants: ${description}\n` : ""}
A phone app made with BitPull: Expo (React Native). Guidance for the AI agent working on it:

- First time: run \`npm install\`, then \`npx expo install react react-native react-dom react-native-web @expo/metro-runtime expo-status-bar\` (Expo picks the versions that match its SDK; never write versions by hand). If Expo later says versions do not match, run \`npx expo install --fix\`.
- Start: serve with the command \`npx expo start --web --port 8081\`. The preview shows the app as a web page: check every screen there (look, click, type).
- On the phone: the person presses "On the phone" above the preview and scans the QR code with the Expo Go app (App Store / Google Play), on the same Wi-Fi as this computer. Tell them this in plain words.
- On the App Store and Google Play: when the person asks, use the BitPull action mobile_stores (it prepares app.json and eas.json and gives the steps); the person signs in to Expo, Apple and Google themselves in the terminal, never type their passwords.
- Code: screens in \`App.js\` (and new files next to it); only React Native components (View, Text, Pressable, TextInput, ScrollView, Image…), styles with StyleSheet. Avoid packages that need native code outside Expo Go; prefer Expo's own (\`npx expo install expo-…\`).
- Not published to app stores: if the person asks, explain that it needs an Apple or Google developer account and EAS Build, and that it is not done by BitPull yet.
`;

function mobileFiles(name: string, description: string): Record<string, string> {
  const slug = siteSlug(name) || "app";
  const title = JSON.stringify(name).slice(1, -1);
  return {
    "BITPULL.md": MOBILE_GUIDE(name, description),
    ".gitignore": "node_modules/\n.expo/\ndist/\nweb-build/\n.env*.local\n",
    "package.json": JSON.stringify({ name: slug, version: "1.0.0", private: true, main: "index.js", scripts: { start: "expo start", dev: "expo start --web --port 8081", web: "expo start --web" }, dependencies: { expo: "latest" } }, null, 2) + "\n",
    "app.json": JSON.stringify({ expo: { name, slug, version: "1.0.0", orientation: "portrait", userInterfaceStyle: "automatic", web: { bundler: "metro" } } }, null, 2) + "\n",
    "index.js": `import { registerRootComponent } from "expo";\nimport App from "./App";\n\nregisterRootComponent(App);\n`,
    "App.js": `import { StatusBar } from "expo-status-bar";\nimport { useState } from "react";\nimport { Pressable, StyleSheet, Text, View } from "react-native";\n\nexport default function App() {\n  const [count, setCount] = useState(0);\n  return (\n    <View style={styles.screen}>\n      <Text style={styles.title}>${title}</Text>\n      <Text style={styles.text}>Made with BitPull and Expo.</Text>\n      <Pressable style={styles.button} onPress={() => setCount((n) => n + 1)}>\n        <Text style={styles.buttonText}>Tapped {count} times</Text>\n      </Pressable>\n      <StatusBar style="auto" />\n    </View>\n  );\n}\n\nconst styles = StyleSheet.create({\n  screen: { flex: 1, alignItems: "center", justifyContent: "center", gap: 16, padding: 24, backgroundColor: "#fff" },\n  title: { fontSize: 28, fontWeight: "700" },\n  text: { fontSize: 16, color: "#555" },\n  button: { backgroundColor: "#2563eb", paddingVertical: 12, paddingHorizontal: 20, borderRadius: 10 },\n  buttonText: { color: "#fff", fontSize: 16, fontWeight: "600" },\n});\n`,
  };
}

/**
 * The gallery of starting points (like Lovable's templates): each one is an ordinary template plus a
 * precise first request, so the agent builds a complete, good-looking site of that kind in the person's
 * own words and data. The names on screen are translated (gallery.<id> in the app's strings).
 */
export const STARTERS: { id: string; template: SiteTemplate; brief: string }[] = [
  { id: "landing", template: "react", brief: "A product landing page: hero with headline, sub-headline and call-to-action button, three feature cards with icons, a screenshot or illustration section, testimonials, pricing with three plans, FAQ (accordion), and a footer with links. Modern, bold typography, smooth scroll animations, dark and light friendly." },
  { id: "portfolio", template: "static", brief: "A personal portfolio: name and one-line intro, a grid of projects (image, title, short text, link) that opens each project in a detail view, an about section with photo, skills as tags, and a contact form (mailto) with social links. Minimal, elegant, lots of white space." },
  { id: "blog", template: "react", brief: "A blog: home with the latest posts as cards (cover, title, date, reading time, excerpt), a post page rendering Markdown files from src/posts, tags with filtered lists, a search box, and an about page. Readable typography (66 characters per line), RSS-friendly structure." },
  { id: "restaurant", template: "static", brief: "A restaurant or café site: hero photo with name and opening hours, menu by sections with prices and allergens, photo gallery, booking request form (name, date, time, people) that opens an email, map link and contacts, reviews. Warm colours, mobile first." },
  { id: "shop", template: "react", brief: "A small online shop: product catalogue with categories and search, product page with photos, sizes and quantity, a cart saved in the browser, and checkout through Stripe Payment Links (one link per product, set in src/products.js; no secret keys in the site). Clean, trustworthy design." },
  { id: "booking", template: "app", brief: "A booking app for appointments: services with duration and price, a calendar of free slots, booking with name and email for signed-in customers, a page for the owner to see and cancel bookings. Tables with Row Level Security: customers see only their own bookings." },
  { id: "dashboard", template: "react", brief: "An analytics dashboard: sidebar navigation, KPI cards with trend arrows, line and bar charts (with a small chart library), a sortable and filterable table, date range picker, dark mode toggle. Sample data in src/data.js, easy to replace." },
  { id: "saas", template: "app", brief: "A SaaS starter: marketing home with pricing, sign-up and sign-in, an app area with a sidebar, a projects list where each signed-in person creates, renames and deletes their own projects, and a settings page (profile, sign out). Row Level Security on every table." },
  { id: "linkinbio", template: "static", brief: "A link-in-bio page: round photo, name, short bio, a stack of large link buttons with icons, social icons, and a newsletter field (mailto). Looks great on a phone; a few colour themes to pick from." },
  { id: "event", template: "static", brief: "An event or wedding page: names and date with a countdown, programme of the day, location with map link, travel and hotel tips, photo gallery, RSVP form (opens an email), gift list link. Elegant, festive, mobile first." },
  { id: "docs", template: "react", brief: "A documentation site: sidebar with sections, pages written as Markdown in src/docs, search across pages, code blocks with copy buttons and syntax colours, previous/next links, dark mode." },
  { id: "todo", template: "app", brief: "A to-do app with accounts: lists, tasks with due date and priority, done/undone, filter by today/upcoming/done, drag to reorder. Each person sees only their own lists and tasks (Row Level Security)." },
  { id: "phoneapp", template: "mobile", brief: "A habit tracker phone app: list of habits with a daily check, streak counter, a week view, add and delete habits, data kept on the phone. Big touch targets, friendly colours." },
];

/** "PHP site": plain PHP with an SQLite database, on a machine BitPull rents when published (always on, in credits). */
function phpFiles(name: string, description: string): Record<string, string> {
  const title = name.replace(/[<>&"'`\\{}$]/g, "").trim() || "My site";
  return {
    "bitpull.json": '{ "backend": true, "language": "php" }\n',
    "index.php": `<?php
// The app's data: /data on BitPull's machine (kept between publications), ./data while you build it.
$dir = getenv("BITPULL_DATA") ?: __DIR__ . "/data";
if (!is_dir($dir)) mkdir($dir, 0775, true);
$db = new PDO("sqlite:" . $dir . "/app.sqlite");
$db->exec("CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, text TEXT NOT NULL, created_at INTEGER NOT NULL)");
if ($_SERVER["REQUEST_METHOD"] === "POST") {
  $name = trim(substr($_POST["name"] ?? "", 0, 60));
  $text = trim(substr($_POST["text"] ?? "", 0, 1000));
  if ($name !== "" && $text !== "") $db->prepare("INSERT INTO messages (name, text, created_at) VALUES (?, ?, ?)")->execute([$name, $text, time()]);
  header("Location: ./");
  exit;
}
$messages = $db->query("SELECT name, text, created_at FROM messages ORDER BY id DESC LIMIT 50")->fetchAll(PDO::FETCH_ASSOC);
$h = fn($s) => htmlspecialchars($s, ENT_QUOTES, "UTF-8");
?><!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><link rel="stylesheet" href="style.css"></head>
<body>
<main>
  <h1>${title}</h1>
  <form method="post"><input name="name" placeholder="Your name" required maxlength="60"><textarea name="text" placeholder="Write a message" required maxlength="1000"></textarea><button>Send</button></form>
  <ul><?php foreach ($messages as $m): ?><li><strong><?= $h($m["name"]) ?></strong> <?= $h($m["text"]) ?></li><?php endforeach; ?></ul>
</main>
</body>
</html>
`,
    "style.css": "body{font:16px/1.5 system-ui,sans-serif;background:#f3f4f6;margin:0}main{max-width:560px;margin:0 auto;padding:32px 16px}form{display:grid;gap:8px;margin:16px 0}input,textarea{padding:10px;border:1px solid #d1d5db;border-radius:8px;font:inherit}button{padding:10px;border:0;border-radius:8px;background:#2563eb;color:#fff;font:inherit}ul{list-style:none;padding:0}li{background:#fff;border-radius:10px;padding:10px 12px;margin:6px 0}\n",
    ".gitignore": "data/\n",
    "BITPULL.md": `# ${title}

${description ? `What the person wants: ${description}\n` : ""}
This is a PHP site made with BitPull. Guidance for the AI agent working on it:

- Stack: plain PHP 8.3 (no framework unless asked), Apache on the server. Data in SQLite through PDO, in the folder \`getenv("BITPULL_DATA")\` (\`/data\` on BitPull's machine, kept between publications; \`./data\` here). Composer packages go in \`vendor/\` (commit them: the machine does not run composer).
- Security: prepared statements for every query, \`htmlspecialchars\` for every value shown, CSRF tokens on forms that change data once there are accounts; never put secrets in the code.
- Start: the serve action with no command (\`php -S\`). Check every change in the preview.
- Publish: the person presses Publish › BitPull. The site runs on a machine BitPull rents for the person, always on, paid by the hour with bought credits (the price is shown before publishing). Pages and data stay on that machine; a new publication replaces the code and keeps \`/data\`.
`,
  };
}

/** Where a new site starts from: nothing, a picture (screenshot, mock-up, drawing) or a Figma design. */
export type SiteSource = { kind: "screenshot" } | { kind: "figma"; url: string };

/** A Figma link to a design, a prototype, a board or a Make file: nothing else. */
export function figmaUrl(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 600) return null;
  try {
    const u = new URL(v.trim());
    if (u.protocol !== "https:" || !/^(www\.)?figma\.com$/.test(u.hostname) || !/^\/(design|file|proto|board|make|slides)\/[A-Za-z0-9]+/.test(u.pathname)) return null;
    return u.toString();
  } catch {
    return null;
  }
}

export async function createSite(o: { name: string; description?: string; template?: SiteTemplate; parent?: string; from?: SiteSource; starter?: string }): Promise<{ folder: string; prompt: string }> {
  const starter = o.starter ? STARTERS.find((x) => x.id === o.starter) : undefined;
  if (o.starter && !starter) throw new ToolError("starter_not_found");
  if (starter) o = { ...o, template: starter.template, description: `${starter.brief}${o.description?.trim() ? `\nThe person's own details: ${o.description.trim()}` : ""}` };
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
  for (const [rel, text] of Object.entries(template === "php" ? phpFiles(name, description) : template === "fullstack" || template === "fullstack-python" ? fullstackFiles(name, description, template === "fullstack-python") : template === "app" ? appFiles(name, description) : template === "mobile" ? mobileFiles(name, description) : template === "vue" || template === "svelte" || template === "nextjs" || template === "astro" ? fwFiles(name, description, template) : files(name, description, template))) {
    await mkdir(join(folder, rel, ".."), { recursive: true });
    await writeFile(join(folder, rel), text, { flag: "wx" });
  }
  // The first request for the agent: the person can change it before sending.
  const check = template === "mobile" ? "" : " Start it with serve and compare the preview with the design (take a screenshot) until they match; fix what differs.";
  const from =
    o.from?.kind === "screenshot"
      ? `Rebuild the design in the attached picture as faithfully as you can: layout, spacing, colours, fonts, texts and icons (images you cannot copy become placeholders of the same size). Make it responsive.${check}${description ? `\nWhat it is for: ${description}` : ""}`
      : o.from?.kind === "figma"
        ? `Rebuild this Figma design: ${o.from.url}\nRead it with the tools of my Figma connector (its design context and a screenshot of the frame), then build it with the same layout, colours, fonts, texts and assets. Make it responsive.${check}${description ? `\nWhat it is for: ${description}` : ""}`
        : null;
  const prompt = from ?? (template === "php"
    ? `${description ? `Build this PHP site: ${description}\n` : ""}Start it with serve (no command) and check it in the preview: send a message and see it in the list.${description ? " Then build what I asked, with prepared statements for the database." : ""}`
    : template === "fullstack" || template === "fullstack-python"
    ? `${description ? `Build this app: ${description}\n` : ""}Start it with serve (no command: it installs the packages, prepares the local database and starts the server and the pages). Check it in the preview: create an account with a test address, add and delete a note, sign out.${description ? ` Then build what I asked: tables in new files of db/migrations, routes in ${template === "fullstack-python" ? "server/app.py" : "server/index.js"} (always filtered by the signed-in person), pages in src/.` : ""}`
    : template === "mobile"
    ? `${description ? `Build this phone app: ${description}\n` : ""}First run npm install, then npx expo install react react-native react-dom react-native-web @expo/metro-runtime expo-status-bar. Then serve with the command "npx expo start --web --port 8081" and check it in the preview. Then tell me how to open it on my phone ("On the phone" above the preview, with Expo Go).`
    : template === "app"
    ? `${description ? `Build this app: ${description}\n` : ""}First connect the database with create_service "supabase" (it creates the project on my Supabase account and applies supabase/migrations). Then start the app with serve and check it in the preview: create an account, sign in, add and delete a note, sign out.${description ? " Then build what I asked, keeping Row Level Security on every table." : ""}`
    : description
    ? `Build this site: ${description}\nStart it with serve (no command needed) and check it in the preview (look, fix errors, try the buttons and forms, take a screenshot) until it works and looks good.`
    : "Start the site with serve (no command needed) and show it in the preview.");
  return { folder, prompt };
}
