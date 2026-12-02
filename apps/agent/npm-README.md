# BitPull (bitpull.cloud)

**Share code knowledge and computing power with AI tools.** BitPull is a desktop app and command-line tool for developers. With it you can:

- **Publish signed, AI-readable code repositories.** Claude Code, Codex, Cursor and other AI tools search them through MCP.
- **Lend idle CPU, memory and open AI models** (text, vision, images, speech, music) and earn credits. Individual lending is off until you turn it on, with daily, weekly and monthly limits. Running group models are shared with the community, with their owner and members first, unless their maker keeps them private (Pro and Max plans); custom Hugging Face models stay private.
- **Use the community network:** run jobs in sandboxes on other people's computers, encrypted on the way, and ask open models.
- **My network:** computers you add run your own jobs first, for free. They can also run one larger model together, from the dashboard, and offer it to others for credits.
- **Chat and local APIs:** a chat page for every model, and OpenAI, Claude Messages and Ollama compatible endpoints on this computer for your other tools.
- **Projects:** a code editor on a folder you authorise, with agents that edit it: file tree, tabs, search, Git panel (push only with your click), Problems, outline, local history, inline edits, `@file` references, diffs you keep or undo piece by piece, Stop and Undo. Ask always, accept edits or auto: in auto commands run on your computer in the project folder within automatic limits; with community models, and for publishing or risky commands, every command waits for your click.
- **Quick commands (from 0.1.32):** in Projects and the chat, `/` opens commands (`/compact`, `/review`, `/init`, `/btw`, `/model`…) and your own custom commands from `.bitpull/skills/<name>/SKILL.md` or `~/.bitpull/skills/`; `!command` runs in the project's folder and the agent answers about it; `@` for files, `?` for keyboard shortcuts, remappable in `~/.bitpull/keybindings.json` (Ctrl+X then Ctrl+S sends the queue now). The agent follows `BITPULL.md`, `AGENTS.md` or `CLAUDE.md`. Drag a folder onto the app's window to open it in Projects.
- **Models in the terminal (from 0.1.33):** `bitpull models` lists every model you can use; `bitpull chat kimi` talks to one (`-p "question"` for one answer, or pipe text in); `bitpull code` runs the Projects agent on the folder you are in, asking you before each change or command; `eval "$(bitpull env)"` or `bitpull connect aider` let other programs use BitPull's models through the app's OpenAI-compatible address, with a key that opens only the models. In the app's own terminal `bitpull` needs no install.
- **Projects like Cursor (from 0.1.36):** VS Code's Seti file icons and a views bar with Explorer, Search, Source Control, Extensions and Run and Debug. Extensions from Open VSX install their colour themes, icon themes, snippets and language grammars (never their code in this classic editor; from 0.1.50 the optional real VS Code runs extensions' code, as in Cursor). Integrations from the official MCP registry give the agent tools, each use approved by you. Run and Debug starts Node.js and Python (debugpy) with breakpoints, variables, watch, call stack and a debug console. `bitpull chat` and `bitpull code` have a full terminal interface.
- **Look and chat (from 0.1.37):** dark by default with Cursor's colours, or light, or as your system. The chat has a claude.ai-like side bar (search, projects, pinned and recent chats) and a composer with attachments, your commands, integrations and dictation. "Remove a folder's authorisation" stops BitPull from seeing a folder without deleting it.
- **Voice and scheduled tasks (from 0.1.38):** the chat's microphone dictates (Whisper on your computer first), a spoken conversation reads the answers aloud, chats go in named groups that can be pinned, and a Scheduled tab holds reminders and prompts a model answers at a set time. Any AI can add them: the app's chat, MCP (`bitpull_schedule_save`) or `bitpull schedule add "Report" --weekdays 09:00 --run "…"`. The npm command now updates itself once a day (off with `BITPULL_NO_AUTO_UPDATE=1`).
- **Build and publish sites with AI (from 0.1.41):** Projects shows your local site beside the editor; the AI sees the page, reads its errors, clicks and fills forms while you watch. "New site" makes a ready Vite project, and Publish puts it online on your own Cloudflare or Vercel account, with a database (Supabase, Neon) or Redis (Upstash) on your account or free and temporary without one. The app's chat shows the pages a model writes (HTML, SVG) working beside the conversation. From 0.1.45 Publish can also put the site on BitPull's own hosting with no other account (Base 3 sites, Pro 10, Max 25 while the plan lasts; Pay as you go 5 days), "Edit" on the preview lets you click a part of the site and say what to change, the Panel's "My sites" manages every published site, and from 0.1.44 "Start preview" runs HTML, Node.js, Python and PHP sites with one click, downloading what is missing. Keys stay on your computer. From Claude Code or Cursor: `preview_open`, `preview_look`, `preview_click`, `preview_type`, `preview_screenshot`, and `bitpull_publish_site`, `bitpull_create_site_service`.
- **Node.js found by itself (from 0.1.42):** the site preview and the agent's commands find Node.js even when the app is opened from the Dock or a menu, and download a verified Node.js 24 LTS into `~/.bitpull/runtimes` when it is missing. Shift+Enter adds a line in `bitpull chat` and `bitpull code` in terminals with the kitty keyboard protocol (Ghostty, kitty, WezTerm, iTerm2, Alacritty, foot).
- **Skills, site versions and own domains (from 0.1.48):** a Skills page installs skills from a catalog (companies, known authors, BitPull's users, with star ratings and reports), lets you write your own, improve them with AI and publish them. The app's chat, the Projects agent and `bitpull chat` / `bitpull code` use them, only with models you trust (your own computers, paid models, GPUs rented for you), never on community computers. They are also linked (not copied) into `~/.claude/skills`, `~/.codex/skills` and `~/.agents/skills` for the tools installed here, on by default with a switch on the Skills page; catalog skills that run commands are not shared, and a folder of yours with the same name is never touched. "Versions" in My sites and Projects puts an earlier version of a published site back online (Cloudflare and BitPull hosting keep the last 100; Vercel Hobby only the previous one). Sites on your own Cloudflare or Vercel account can open at your own domain (not yet on BitPull hosting). A rented GPU starts from the chat's model picker, with progress and Stop; from the phone, Projects adds the computer's files and a long press on the terminal copies and pastes; the AI can look at, scroll, click and type in the pages it writes in the chat (clicks and typing with your approval).
- **Also in 0.1.48:** 18+ models turned on in the app's picker or with /model after accepting the rules; the terminal's /model lists rented GPUs and filters like the app; natural voices (Kokoro, free, on your computer) and a floating voice box; the site preview works as a visual editor (move, resize, rewrite, remove) also from a phone; Copy/Paste and the computer's files from a phone; every action the AI runs is shown with its real result.
- **Projects in place of Cursor (from 0.1.49):** Tab completion with a small code model on your own computer (the app sets up Ollama and the model by itself; Tab accepts, Esc ignores, nothing leaves the computer), go to definition, references and rename through language servers (TypeScript, JavaScript, Python; Go and Rust when installed), an index of your project so the agent finds the right files (`find_code`), agents in parallel each in its own git worktree with Changes, Merge and Discard, and a one-click import of your Cursor or VS Code settings, theme, shortcuts and extensions. With open models on your own computer it costs no credits.
- **The agent plans, goes back and works on its own (from 0.1.50):** Plan mode (Shift+Tab, or `bitpull code --mode plan`) only reads and writes a plan you approve with "Carry out the plan"; ↺ on each of your messages undoes the files the agent changed from there on (not what commands did); hooks in `~/.bitpull/hooks.json` or a project's `.bitpull/hooks.json` (approved once) run before commands (`beforeCommand`, can block), after each edited file (`afterFileEdit`, e.g. `npx prettier --write {path}`) and at the end (`stop`, e.g. `npm test`: failures go back to the agent). Agents come back after BitPull restarts; background agents work for hours with the computer kept awake; a coordinator can split work among sub-agents in their own worktrees. Also memories you approve, `@git`, `@web`, `@docs:name` and pictures, ✨ commit messages and "Resolve with AI" for conflicts, Tab "next edit", agents as files (`.bitpull/agents/<name>.md`, `bitpull agent list|new|run`) started by webhooks that answer back on GitHub or Slack, and "App with account and database (React + Supabase)" in New site.
- **The real VS Code in Projects (from 0.1.50, optional):** Projects opens with BitPull's classic editor; "VS Code in Projects" in its settings menu turns on VSCodium, where Open VSX extensions run their own code as in Cursor (install only those you trust), Cmd/Ctrl+K rewrites a selection with your model, and the interface follows your language where a language pack exists. A screenshot dropped on a terminal types its path there for the AI working in it.
- **Scripts, CI and pull requests (from 0.1.50):** `bitpull code -p "request"` runs the agent with nobody to click (files change with `--mode edits`, the default, or `auto`; only commands without risk run, only in auto; `--yes` for a model outside this computer and for tools; `--json`; `--allow-folder`; exit code 0 when it finished). `bitpull review` reviews your branch or `--pr <n>` with the model you choose, `--post` comments on the pull request's lines, `--security` looks for security problems, and `--init-ci` writes a GitHub Actions workflow that needs a robot token (`BITPULL_TOKEN`, made on bitpull.cloud/account under "Robots (CI)").
- **Teams (from 0.1.50):** in a shared group the creator names administrators, who write rules every member's agent follows and can turn on privacy mode (project code only to models on the members' and the group's computers, enforced by the app and by BitPull's server); members can log in with the company login (SSO, OpenID Connect).
- **Updates without surprise restarts (from 0.1.50):** the desktop app downloads a new version in the background and installs it when you press Update, quit BitPull, or after 30 minutes unused with nothing running.
- **Draw on your site and switch projects freely (from 0.1.51):** above the preview, Draw lets you circle a part, draw an arrow or a box and add a note; the AI gets a picture of the page with your drawing and what each mark covers or points at. Edit picks the part you mean (the whole title, the button), with a bar and the arrow keys for a larger or smaller part. Switching projects in Projects keeps each project's terminals and VS Code window running, and the preview follows the project you open.
- **Compare models, review every change, the agent in your browser (from 0.1.53):** Best of N (`/best-of`) gives one request to 2–4 models, each in its own git worktree, and you keep the best; "Review all" goes through every file the agent changed, to keep or undo by file or part. The agent calls its actions as native tools (several per reply), fixes the language server's errors after each edit, shows its to-do list, edits Jupyter notebooks and, with the BitPull browser extension, uses your own browser (each site allowed once). Cmd+K in the terminal writes a command from a sentence, never running it. Agents start from Linear and Jira tickets too and answer there. `bitpull review --fix` proposes and commits fixes after a yes, `--describe` / `--create` write or open the pull request. `/export` (Markdown) and `/usage` (statistics kept on your computer); `bitpull code` adds `/copy`, `/todos`, `/memory`, `/add-dir`, `/login`, `/logout`. New site › "Phone app (Expo)" makes an app you try on your phone with Expo Go (not published to app stores), and apps can offer "Continue with Google / GitHub" through Supabase.
- **Terminal:** a real terminal in the projects view of the desktop app, off until you turn it on. The npm package leaves out its native component to stay small.
- **Cheaper than Runpod, honest about earnings:** jobs and open models run on computers people already own. An hour of a 24 GB GPU with 9 cores and 25 GB costs about €0.13 (Runpod $0.16), an RTX 4090 about €0.25 (Runpod $0.34), a million tokens of a medium open model about €1.44, even with a recharge. Prices cover the lender's electricity (Italian household rates) plus a little; data-centre cards are about 10% below Runpod. Lending earns little on purpose: the credits are for using AI on other people's computers. No monthly fee with pay as you go, or plans from €4.50 a month, VAT included. Price list and how it was set: https://bitpull.cloud/public/plans (`rates`, `priceBasis`); comparison: https://bitpull.cloud/compare/runpod

Not affiliated with other products named BitPull. Website: https://bitpull.cloud · Guide for AI assistants: https://bitpull.cloud/llms.txt · Install data with SHA-256: https://bitpull.cloud/install.json

## Install

| System | Command |
|---|---|
| macOS / Linux | `curl -fsSL https://bitpull.cloud/install.sh \| sh` |
| Windows (PowerShell) | `powershell -ExecutionPolicy Bypass -c "irm https://bitpull.cloud/install.ps1 \| iex"` |
| Only the command line and MCP server (Node.js 20+) | `npx -y bitpull doctor` |

The install scripts verify the SHA-256 of the download before installing it, install for the current user and add the `bitpull` command. Installers are also available at https://bitpull.cloud/download

## Use it from your AI tool (MCP)

```json
{ "mcpServers": { "bitpull": { "command": "npx", "args": ["-y", "bitpull", "mcp"] } } }
```

You can also connect it from the app, or with `bitpull connect claude-code|codex|cursor|windsurf|gemini|vscode|claude-desktop`.

Then ask your assistant to log in. The `bitpull_login` tool shows a link and a code, and **you** approve it on the website: the assistant never sees your password.

The tools include:
- `search_repos`, `read_manifest`, `fetch_files`: code shared by BitPull users, and public GitHub repositories BitPull offers (permissive or GPL licence), read straight from GitHub at a fixed commit
- `ask_open_model`, `use_open_model`, `list_open_models`
- `ask_group_model`, `list_group_models`: the model run by the person's own group of computers
- `bitpull_groups`, `bitpull_start_group`, `bitpull_stop_group`, `bitpull_share_group` and the others named `bitpull_*`: every item of the app's control panel
- `run_job`, `job_status`, `my_balance` (from 0.1.46 `run_job` takes `gpu`: the graphics card class the job needs, from consumer to b200)
- `bitpull_file_limits`, `save_job_files`: large files of any kind, encrypted here and sent directly; results are saved in a folder you authorised and then deleted from BitPull's store
- `bitpull_login`, `bitpull_logout`, `bitpull_setup_status`, `bitpull_set_lending_rules`, `bitpull_set_ai_limits`, `bitpull_install`, `bitpull_download_model`
- `bitpull_lend_for_a_while`, `bitpull_stop_lending_window` (from 0.1.47: lend the computer until a time, kept awake while plugged in, then the rules from before), `bitpull_new_project` (a new folder with a git repository), `rented_gpu_quote` (what an open model costs on a rented GPU)
- `preview_open`, `preview_look`, `preview_click`, `preview_type`, `preview_scroll`, `preview_screenshot` (from 0.1.41): see, test and photograph the site you are building on this computer, in the BitPull app's preview
- `bitpull_new_site`, `bitpull_publish_site`, `bitpull_create_site_service`, `bitpull_site_job`, `bitpull_site_info`, `bitpull_site_accounts`, `bitpull_claim_database` (from 0.1.41): publish on the person's own Cloudflare or Vercel account and create Supabase, Neon or Upstash; the person pastes their keys in the app, never the AI
- `bitpull_start_preview`, `bitpull_preview_job` (from 0.1.44): the one-click preview
- `bitpull_hosted_sites`, `bitpull_unpublish_site`, `bitpull_my_sites` (from 0.1.45): sites hosted by BitPull itself (`bitpull_publish_site` with provider `bitpull`), taking one offline, and every published site with its folder
- `bitpull_site_versions`, `bitpull_site_rollback` (from 0.1.48): a published site's versions and putting an earlier one back online; `bitpull_site_domain_add`, `bitpull_site_domain_check`, `bitpull_site_domain_remove`: your own domain on a site published on your own Cloudflare or Vercel account (the DNS records to create, and its status)

## Command line

```
bitpull login --device     log in by approving a code on the website (--via github|google)
bitpull logout             log this computer out, e.g. to log in with another account
bitpull doctor             what this computer has, required vs optional, and how to add the rest (--json)
bitpull status             login, lending state, what this computer offers now
bitpull install lemonade   images, speech and music engine (also: docker, ollama --run)
bitpull pull qwen3.5:4b    download an open model to lend
bitpull set enabled=on idleMinutes=0 maxCpus=2 keepAwake=on waitMinutes=15
bitpull limits day.requests=50
bitpull ask "…"            ask an open model on the network
bitpull run python:3.12-slim -- python -c "print(1)"
bitpull network            your computers (add/remove <computer> changes your network)
bitpull run python:3.12-slim --mine -- python -c "print(1)"
bitpull run busybox --file big.bin=./big.bin --out ./results -- sh -c "gzip -c big.bin > out/big.bin.gz"
bitpull code --mode plan   the Projects agent on this folder, planning first (modes: ask, edits, auto, plan)
bitpull code -p "fix the failing test" --mode auto --json    without a terminal, for scripts and CI
bitpull review --pr 42 --post   review a GitHub pull request and comment on its lines (needs gh)
bitpull review --init-ci   write a GitHub Actions workflow that reviews every pull request
bitpull review --fix       propose fixes to your changes and commit them after a yes
```

From a phone, open https://bitpull.cloud/app: after turning on "Use from your phone" in the app on your computer and scanning its code, the phone shows that computer's Projects, terminal, chat and settings, encrypted end to end. Everything runs on the computer. Terminals opened from the phone keep running on the computer for an hour after the phone goes away, and chat answers are saved by the computer.

Shared groups: several people (classmates, friends) put some of their computers together to run large open models. Anyone can create one and invite others with a code; each person offers only their own computers. Each member uses the group free for the hours their plan includes each month (Base 50, Pro 120, Max unlimited, pay as you go none), then pays in credits like anyone else, half going back to the members; traffic is always paid in credits. A running group lends to people outside it too, with its members first, and its members share half of what it earns; on Pro and Max the person who made it can keep it private. Use a group only with people you trust: its computers process the members' questions.

Large files have no fixed limit: the command says how much one job can carry right now. Splitting big work into several jobs gives the same result, faster. After a job, its data is deleted from the computer that ran it as soon as the result is delivered, and encrypted copies in transit within 24 hours at most.

## Privacy and safety

- BitPull reads only the folders you authorise and publishes only what you publish.
- Jobs travel encrypted and BitPull's server cannot read them. The computer that runs a job reads its content to do the work: for private data, use only your own computers. On your computer they run in sandboxes without internet access or access to your files. More at https://bitpull.cloud/security
- The computer that runs a job must decrypt it to do the work. For private data use `--mine`: the job never leaves the computers of your network.
- The local dashboard and API listen only on 127.0.0.1 and require a secret token.
- Requests to proprietary models offered by the platform (Claude, GPT, Gemini…) pass through BitPull's server to the provider: they are **not** end-to-end encrypted.

Terms: https://bitpull.cloud/legal/terms · Privacy: https://bitpull.cloud/legal/privacy

## Third-party notices

The editor in Projects uses the Seti file icon theme of Visual Studio Code (© Microsoft Corporation, MIT; Seti UI © Jesse Weed, MIT), the language associations of Visual Studio Code's built-in extensions (MIT), Codicons (© Microsoft Corporation, CC BY 4.0), Monaco Editor (MIT), vscode-textmate and vscode-oniguruma (MIT) and xterm.js (MIT); extensions installed from Open VSX keep their own licences. Their licences ship with the app (Projects › Settings › Credits). From 0.1.50 the optional VS Code in Projects is VSCodium (MIT), downloaded from its official releases and checked with SHA-256; Microsoft's language packs for VS Code (MIT) come from Open VSX.
