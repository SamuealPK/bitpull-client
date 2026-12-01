import { describe, expect, it } from "vitest";
import { isOwnReply, REPLY_MARK, replyTarget, sendReply } from "../src/hookreply.js";

describe("replies of agents started by a webhook", () => {
  it("finds where to answer: a GitHub issue or pull request, a Slack response_url on hooks.slack.com only", () => {
    expect(replyTarget("github:issues", JSON.stringify({ repository: { full_name: "me/app" }, issue: { number: 7 } }))).toEqual({ kind: "github", repo: "me/app", number: 7 });
    expect(replyTarget("github:pull_request", JSON.stringify({ repository: { full_name: "me/app" }, pull_request: { number: 9 } }))).toEqual({ kind: "github", repo: "me/app", number: 9 });
    expect(replyTarget("github:push", JSON.stringify({ repository: { full_name: "me/app" } }))).toBeNull();
    expect(replyTarget("github:issues", JSON.stringify({ repository: { full_name: "me/app; rm -rf" }, issue: { number: 1 } }))).toBeNull();
    expect(replyTarget("slack", "command=%2Fask&text=hi&response_url=https%3A%2F%2Fhooks.slack.com%2Fcommands%2FT1%2F2%2Fabc")).toEqual({ kind: "slack", url: "https://hooks.slack.com/commands/T1/2/abc" });
    // A forged address elsewhere is never called.
    expect(replyTarget("slack", "response_url=http%3A%2F%2F127.0.0.1%3A8791%2Fapi")).toBeNull();
    expect(replyTarget("webhook", "{}")).toBeNull();
  });

  it("posts the answer, marked so that its own comment never starts the agent again", async () => {
    const calls: { args: string[]; input: string }[] = [];
    expect(await sendReply({ kind: "github", repo: "me/app", number: 7 }, "Plan: …", { gh: async (args, input) => (calls.push({ args, input }), 0) })).toBe(true);
    expect(calls[0]!.args).toEqual(["api", "--method", "POST", "repos/me/app/issues/7/comments", "--input", "-"]);
    const body = JSON.parse(calls[0]!.input).body as string;
    expect(body).toContain(REPLY_MARK);
    expect(isOwnReply("github:issue_comment", JSON.stringify({ comment: { body } }))).toBe(true);
    expect(isOwnReply("github:issue_comment", JSON.stringify({ comment: { body: "a person" } }))).toBe(false);
    let sent: any = null;
    const f = (async (_u: string, init: RequestInit) => ((sent = JSON.parse(String(init.body))), new Response("ok"))) as unknown as typeof fetch;
    expect(await sendReply({ kind: "slack", url: "https://hooks.slack.com/commands/x" }, "hi", { fetch: f })).toBe(true);
    expect(sent).toEqual({ text: "hi", response_type: "in_channel" });
  });
});
