# __TITLE__

__DESCRIPTION__
This is a web app made with BitPull, with its backend included in BitPull's hosting: no account to create anywhere. Guidance for the AI agent working on it:

- Stack: Vite + React for the pages (src/), and a server (server/index.js) that runs on Cloudflare Workers for /api/* and /auth/*. Everything else is the built pages (dist/). Server code is JavaScript or TypeScript for Workers: no Node-only packages that need native code, no long-running processes, no file system.
- Database: env.DB, a SQL database (SQLite, Cloudflare D1): `await env.DB.prepare("SELECT … WHERE user_id = ?").bind(user.id).all()` (`.first()`, `.run()`). Tables come from `db/migrations/`, applied in order when the app is published and before `npm run dev`: a new table or a change goes in a NEW numbered file (`0003_….sql`), never by editing an old one. Write SQL that SQLite accepts.
- Security: every query on a person's data filters by `user.id` from `currentUser(request, env)`; never trust an id sent by the browser for whose data it is. Requests that change data must come from the app's own pages (`sameOrigin`). Never put secrets in src/ (it is downloaded by visitors).
- Sign-in: `server/bitpull.js` (keep it as it is) gives email and password, "Continue with Google / GitHub" (works once published), sessions in a secure cookie, and `currentUser`. The pages call `/auth/signup`, `/auth/signin`, `/auth/signout`, `/auth/me`.
- Files: `files.put / list / get / remove` in `server/bitpull.js`, each person's files under their own folder of env.FILES.
- Start: the serve action with no command (`npm run dev`): it applies the migrations to a local database, starts the server on port 8788 and the pages with live reload. Check every change in the preview: sign up with a test address, use the feature, sign out.
- Publish: the person presses Publish and chooses BitPull (the backend runs only on BitPull's hosting): BitPull builds the pages, bundles the server, applies the new migrations and puts it online. Included in the person's plan up to its limits; beyond them it is paid in credits.
