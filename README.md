# BitPull client

[![SamuealPK/bitpull-client MCP server](https://glama.ai/mcp/servers/SamuealPK/bitpull-client/badges/score.svg)](https://glama.ai/mcp/servers/SamuealPK/bitpull-client)

This is the source code of the BitPull client: the desktop app, the `bitpull` command line, the MCP server (`npx -y bitpull mcp`), the local dashboard and the worker that runs jobs when you lend your computer.

You can read exactly what runs on your computer: what lending does, how jobs are sandboxed, what the app sends to https://bitpull.cloud and what stays on your machine.

The server (website, API, network, billing) is not part of this repository.

- Website: https://bitpull.cloud
- Guide for AI assistants: https://bitpull.cloud/llms.txt
- Downloads and releases: https://github.com/SamuealPK/bitpull-releases
- From a phone, with nothing to install: Crea con BitPull at https://app.bitpull.cloud makes and publishes sites and apps by chatting (it runs on the server and is not in this repository). Projects made there open in the desktop app from version 0.1.55.

## Install the MCP server

Requires Node.js 20 or later, or the BitPull app. Add this to your MCP client's settings (Cursor, Windsurf, Claude Desktop, Gemini CLI and others):

```json
{
  "mcpServers": {
    "bitpull": {
      "command": "npx",
      "args": ["-y", "bitpull", "mcp"]
    }
  }
}
```

For Claude Code or Codex, run one of these in the terminal:

```sh
claude mcp add bitpull -- npx -y bitpull mcp
codex mcp add bitpull -- npx -y bitpull mcp
```

Then ask your assistant to log in to BitPull: it shows a code, which you approve on the website. The 25 tools, one-click buttons and common questions: https://bitpull.cloud/guides/mcp-server-for-claude-code-and-cursor

## What is here

| Folder | What it is |
|---|---|
| `apps/agent` | CLI, MCP server (`src/mcp.ts`), local dashboard (`ui/`, `src/control.ts`), worker and sandbox, setup and doctor |
| `apps/desktop` | Tauri 2 app that runs the agent as a sidecar: autostart, tray, watchdog, updater |
| `packages/core` | Shared code: manifests, access policy, release signature checks, job encryption, open-model catalogue, requirements per system |

## Build and test

Requires Node.js 20 or later.

```sh
npm ci
npm run typecheck
npm test
npm run agent -- doctor
```

`npm ci` installs the exact versions of `package-lock.json`, the ones BitPull's own tests ran with. Tests that need the BitPull server (and the test kit that starts it) are not included. The `package.json` files say version 0.1.0: official builds take their version from the release tag, so a build you make yourself shows 0.1.0 unless you set `BITPULL_NPM_VERSION`. The desktop app also needs Rust and the Tauri 2 prerequisites: `cd apps/desktop && npx tauri dev`.

Official builds are signed and published from https://github.com/SamuealPK/bitpull-releases. A build you make yourself updates itself only if you keep the updater settings, and it connects to https://bitpull.cloud unless you set `BITPULL_COORDINATOR`.

## Licence

[Functional Source License 1.1, Apache 2.0 future licence](LICENSE.md) (FSL-1.1-ALv2).

You can read, change, build and use this code for any purpose except offering a product or service that competes with BitPull. Two years after each version is published, that version becomes available under the Apache 2.0 licence.

The name BitPull and its logo are not covered by the licence.

## Security

Please report security problems privately through GitHub's "Report a vulnerability" on https://github.com/SamuealPK/bitpull-releases, not in public issues.
