/**
 * /login and /logout in the terminal (`bitpull chat`, `bitpull code`), as Claude Code and Codex have:
 * also to switch to another account, not only the one already on this computer. No password is ever typed
 * here: the person approves a code on the website (device login), in their browser.
 */
import type { AgentContext } from "./tools.js";
import { CoordinatorClient } from "./client.js";
import { logoutComputer, restartRunningAgent, startDeviceLogin, waitDeviceLogin } from "./devicelogin.js";
import { openInBrowser } from "./setup.js";

let pending: AbortController | null = null;

/**
 * Starts a login: prints the link and the code at once and waits in the background, so the conversation
 * stays usable. `via`: "github" or "google" go straight to that login on the website.
 */
export async function termLogin(ctx: AgentContext, print: (text: string) => void, via?: string): Promise<void> {
  pending?.abort();
  const controller = new AbortController();
  pending = controller;
  const start = await startDeviceLogin(ctx.config, via === "github" || via === "google" ? via : undefined);
  print(
    `  To log in, open ${start.verificationUrl} and approve the code ${start.userCode}.\n` +
      "  For another account: log out of the website first (or open the link in a private window), then log in with that account.\n" +
      "  Waiting here in the background; you can keep working.",
  );
  if (!process.env.BITPULL_NO_BROWSER) openInBrowser(start.verificationUrl);
  void waitDeviceLogin(ctx.config, start, controller.signal)
    .then(async (token) => {
      ctx.config.token = token;
      ctx.client = new CoordinatorClient(ctx.config.coordinatorUrl, token);
      await ctx.save();
      await restartRunningAgent();
      const me = await ctx.client.me().catch(() => null);
      print(`  Logged in${me ? ` as ${me.email}` : ""}. The BitPull app, if open, takes the new account within 30 seconds.`);
    })
    .catch((err: Error) => {
      if (!controller.signal.aborted) print(`  Login not completed: ${err.message}`);
    })
    .finally(() => {
      if (pending === controller) pending = null;
    });
}

/** Logs this computer out (lending stops until someone logs in again). */
export async function termLogout(ctx: AgentContext, print: (text: string) => void): Promise<void> {
  pending?.abort();
  const { wasLoggedIn } = await logoutComputer(ctx.config);
  ctx.client = new CoordinatorClient(ctx.config.coordinatorUrl);
  await restartRunningAgent();
  print(wasLoggedIn ? "  Logged out. /login to log in again, also with another account." : "  This computer was not logged in.");
}
