import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readStudio, studioModel, studioStart, studioState } from "../src/videostudio.js";

async function video() {
  const folder = await mkdtemp(join(tmpdir(), "bp-studio-"));
  await mkdir(join(folder, "previews"), { recursive: true });
  await writeFile(join(folder, "film.json"), JSON.stringify({ version: 1, title: "Fox", brief: "A fox runs.", references: [], sounds: [], format: { width: 1080, height: 1920, fps: 24, seconds: 10 }, shots: [], changes: [], updated: "" }));
  await writeFile(join(folder, "previews", "s1.png"), "png");
  return folder;
}

const models = { models: [
  { id: "m-gpt", name: "GPT 6", provider: "OpenAI", modality: "chat", maxOutputTokens: 1 },
  { id: "m-opus", name: "Claude Opus 5.5", provider: "Anthropic", modality: "chat", maxOutputTokens: 1 },
  { id: "m-sonnet", name: "Claude Sonnet 5.5", provider: "Anthropic", modality: "chat", maxOutputTokens: 1 },
] };

function fakes(balance = 10) {
  const sent: string[] = [];
  const opened: Record<string, unknown>[] = [];
  const events = [
    { n: 0, kind: "user", text: "Make the video\n\nIMPORTANT: this person is not technical and works from…" },
    { n: 1, kind: "action", action: "read_file", path: "film.json" },
    { n: 2, kind: "assistant", text: "Here is the plan: 3 scenes. Shall I go on?" },
    { n: 3, kind: "action", action: "view_image", path: "previews/s1.png" },
    { n: 4, kind: "action", action: "write_file", path: "src/film.py" },
    { n: 5, kind: "output", text: "Blender 5.3 …" },
  ];
  const projects = {
    open: async (o: Record<string, unknown>) => (opened.push(o), { id: "sess-1" }),
    setTitle: () => undefined,
    send: async (b: { text: string }) => (sent.push(b.text), { ok: true }),
    state: async (b: { id: string }) => {
      if (b.id !== "sess-1") throw new Error("project_not_found");
      return { status: "running", pending: null, events, total: 6, used: { credits: 1.234, minutes: 3 } };
    },
  };
  const ctx = { config: { folders: [] } as Record<string, unknown>, save: async () => undefined, client: { aiModels: async () => models, me: async () => ({ balance, heldCredits: 0 }) } };
  return { projects, ctx, sent, opened };
}

describe("videos made on the Video page", () => {
  it("uses Claude Sonnet, chosen by BitPull", async () => {
    const { ctx } = fakes();
    expect(await studioModel(ctx as never)).toEqual({ id: "m-sonnet", name: "Claude Sonnet 5.5" });
  });

  it("starts the same agent as Projects, paid, with the place chosen and plain words, and remembers the choice when asked", async () => {
    const folder = await video();
    const { ctx, projects, sent, opened } = fakes();
    const r = await studioStart(ctx as never, projects as never, folder, { placement: "mine", remember: true, lang: "it" });
    expect(r).toEqual({ session: "sess-1", resumed: false });
    expect(opened[0]).toMatchObject({ folder, model: "m-sonnet", paid: true, mode: "auto", remoteConfirmed: true });
    expect(sent[0]).toContain("Never mention code, files");
    expect(sent[0]).toContain("the person's own computers (free)");
    expect(ctx.config.videoPlacement).toBe("mine");
    expect((await readStudio(folder))?.session).toBe("sess-1");
    // Opened again: the same conversation goes on.
    expect(await studioStart(ctx as never, projects as never, folder, { placement: "auto" })).toEqual({ session: "sess-1", resumed: true });
  });

  it("refuses to start with no credits", async () => {
    const folder = await video();
    const { ctx, projects } = fakes(0);
    await expect(studioStart(ctx as never, projects as never, folder, { placement: "mine" })).rejects.toThrow("studio_needs_credits");
  });

  it("shows only words and pictures, and says in one line what is happening", async () => {
    const folder = await video();
    const { ctx, projects } = fakes();
    expect((await studioState(projects as never, folder)).started).toBe(false);
    await studioStart(ctx as never, projects as never, folder, { placement: "auto" });
    const s = (await studioState(projects as never, folder)) as Record<string, any>;
    expect(s.messages).toEqual([
      { n: 0, who: "me", text: "Make the video" },
      { n: 2, who: "ai", text: "Here is the plan: 3 scenes. Shall I go on?" },
      { n: 3, who: "ai", picture: join(folder, "previews/s1.png") },
    ]);
    expect(s.doing).toBe("building");
    expect(s.placement).toBe("auto");
    expect(s.credits).toBe(1.23);
    expect(s.previews).toEqual([join(folder, "previews", "s1.png")]);
    expect(JSON.stringify(s.messages)).not.toMatch(/film\.json|src\/film\.py|Blender/);
  });
});
