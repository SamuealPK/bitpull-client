/**
 * The answer of an agent started by a webhook goes back where the call came from:
 * - GitHub (issues, issue comments, pull requests): a comment, with the GitHub CLI the person logged in here;
 * - Slack (slash command or outgoing webhook): a message to the call's response_url (only hooks.slack.com).
 * Anything else: no reply (the person sees the agent in Projects and gets a notification).
 */
import { spawn } from "node:child_process";

export type ReplyTarget = { kind: "github"; repo: string; number: number } | { kind: "slack"; url: string } | null;

export function replyTarget(source: string, body: string): ReplyTarget {
  if (source.startsWith("github:")) {
    try {
      const j = JSON.parse(body) as { repository?: { full_name?: string }; issue?: { number?: number }; pull_request?: { number?: number } };
      const repo = j.repository?.full_name ?? "";
      const number = Number(j.issue?.number ?? j.pull_request?.number);
      // The agent's own comment must not start it again.
      if (/^[\w.-]+\/[\w.-]+$/.test(repo) && Number.isInteger(number) && number > 0) return { kind: "github", repo, number };
    } catch {
      /* not JSON */
    }
    return null;
  }
  // Slack sends a form (slash commands) or JSON with a response_url.
  let url = "";
  try {
    url = String((JSON.parse(body) as { response_url?: string }).response_url ?? "");
  } catch {
    url = new URLSearchParams(body).get("response_url") ?? "";
  }
  try {
    const u = new URL(url);
    if (u.protocol === "https:" && u.hostname === "hooks.slack.com") return { kind: "slack", url: u.toString() };
  } catch {
    /* none */
  }
  return null;
}

/** Comments made by BitPull carry this mark, so that a webhook on issue comments does not answer itself. */
export const REPLY_MARK = "<!-- bitpull-agent -->";

export function isOwnReply(source: string, body: string): boolean {
  if (!source.startsWith("github:")) return false;
  try {
    return String((JSON.parse(body) as { comment?: { body?: string } }).comment?.body ?? "").includes(REPLY_MARK);
  } catch {
    return false;
  }
}

export async function sendReply(target: NonNullable<ReplyTarget>, text: string, deps: { fetch?: typeof fetch; gh?: (args: string[], input: string) => Promise<number> } = {}): Promise<boolean> {
  const message = text.trim().slice(0, 30_000) || "Done.";
  if (target.kind === "slack") {
    const res = await (deps.fetch ?? fetch)(target.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: message, response_type: "in_channel" }), signal: AbortSignal.timeout(15_000) }).catch(() => null);
    return !!res?.ok;
  }
  const gh = deps.gh ?? ((args, input) => new Promise<number>((resolve) => {
    const p = spawn("gh", args, { stdio: ["pipe", "ignore", "ignore"] });
    p.on("error", () => resolve(127));
    p.on("close", (c) => resolve(c ?? 1));
    p.stdin.end(input);
  }));
  const code = await gh(["api", "--method", "POST", `repos/${target.repo}/issues/${target.number}/comments`, "--input", "-"], JSON.stringify({ body: `${message}\n\n${REPLY_MARK}\n_Answered by a BitPull agent._` }));
  return code === 0;
}
