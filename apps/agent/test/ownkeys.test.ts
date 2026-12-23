import { afterEach, describe, expect, it, vi } from "vitest";
// The library of the apps, exactly as it goes with them.
// @ts-expect-error plain JavaScript, without types
import { ai, handleAuth, sendEmail } from "../templates/fullstack/server/bitpull.js";

/** The app away from BitPull: its owner's own keys, and never a request to BitPull. */
const calls: { url: string; init: any }[] = [];
const answers = (fn: (url: string, body: any) => Response) =>
  vi.stubGlobal("fetch", async (url: string, init: any) => {
    calls.push({ url: String(url), init });
    return fn(String(url), init?.body ? JSON.parse(init.body) : null);
  });
afterEach(() => {
  vi.unstubAllGlobals();
  calls.length = 0;
});
const env = { AUTH_SECRET: "s", SITE_ID: "own:shop", AI_API_KEY: "sk-mine", AI_MODEL: "m1", RESEND_API_KEY: "re_mine", EMAIL_FROM: "Shop <hi@shop.example>" };
const ask = { messages: [{ role: "user", content: "Hi" }], system: "Be kind" };

describe("an app away from BitPull", () => {
  it("answers with the owner's own AI, whole and as it is written", async () => {
    answers((_u, b) =>
      b.stream
        ? new Response('data: {"choices":[{"delta":{"role":"assistant"}}]}\n\ndata: {"choices":[{"delta":{"content":"Hel"}}]}\n\ndata: {"choices":[{"delta":{"content":"lo"}}]}\n\ndata: [DONE]\n\n')
        : new Response(JSON.stringify({ choices: [{ message: { content: "Hello" } }] })),
    );
    expect(await ai.chat(env, ask)).toBe("Hello");
    expect(calls[0]!.url).toBe("https://api.openai.com/v1/chat/completions");
    expect(calls[0]!.init.headers.authorization).toBe("Bearer sk-mine");
    expect(JSON.parse(calls[0]!.init.body)).toEqual({ model: "m1", messages: [{ role: "system", content: "Be kind" }, { role: "user", content: "Hi" }] });
    expect(await new Response(await ai.stream(env, ask)).text()).toBe("Hello");
    // A model on the person's own computer needs no key.
    expect(await ai.chat({ ...env, AI_API_KEY: "", AI_BASE_URL: "http://localhost:11434/v1/" }, ask)).toBe("Hello");
    expect(calls.at(-1)!.url).toBe("http://localhost:11434/v1/chat/completions");
    expect(calls.at(-1)!.init.headers.authorization).toBeUndefined();
    expect(calls.every((c) => !c.url.includes("bitpull"))).toBe(true);
  });

  it("says what is missing, and never shows visitors the service's own words", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    answers(() => new Response("account acme over quota", { status: 429 }));
    await expect(ai.chat({ ...env, AI_MODEL: "" }, ask)).rejects.toMatchObject({ code: "ai_off" });
    // The preview on a computer still says to publish.
    await expect(ai.chat({ SITE_ID: "local", AUTH_SECRET: "s" }, ask)).rejects.toMatchObject({ code: "ai_needs_publish" });
    const err = await ai.chat(env, ask).catch((e: Error) => e);
    expect(err).toMatchObject({ status: 429 });
    expect(String((err as Error).message)).not.toContain("acme");
    expect(await sendEmail({ ...env, RESEND_API_KEY: "" }, { to: "a@example.com", subject: "x", text: "y" })).toEqual({ ok: false, error: "email_off" });
    log.mockRestore();
  });

  it("sends emails and lists the sign-ins with the owner's own keys", async () => {
    answers(() => new Response("{}"));
    expect(await sendEmail(env, { to: "a@example.com", subject: "Hello", text: "Body" })).toEqual({ ok: true });
    expect(calls[0]!.url).toBe("https://api.resend.com/emails");
    expect(JSON.parse(calls[0]!.init.body)).toMatchObject({ from: "Shop <hi@shop.example>", to: ["a@example.com"], subject: "Hello", text: "Body" });
    const providers = async (more: object) => (await (await handleAuth(new Request("https://shop.example/auth/providers"), { ...env, ...more })).json()).providers;
    expect(await providers({})).toEqual([]);
    expect(await providers({ GOOGLE_CLIENT_ID: "g", GOOGLE_CLIENT_SECRET: "s" })).toEqual(["google"]);
    expect(calls).toHaveLength(1);
  });
});
