import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { filmPrompt, filmStatus, readFilm, referencesNow } from "./films.js";
import { bitpullHome } from "./config.js";
import { RENDER_PLACES, type RenderPlace } from "./farrender.js";
import { realisticRun } from "./realistic.js";
import type { ProjectManager } from "./projects.js";
import { ToolError, type AgentContext } from "./tools.js";

/**
 * Videos for everyone (owner's decision, 2026-12-10): after "Create", the person either goes to Projects (the code
 * editor, more control) or stays on the Video page, where the work is a plain chat with pictures: no code, no files,
 * no technical words. Underneath it is the same agent of Projects, on the video's folder, so the same conversation
 * opens in Projects at any moment.
 *
 * The AI is chosen by BitPull (Anthropic's models, paid in credits); where the video is made is the person's choice:
 * their own computers (free, as fast as their computers) or the community (credits, usually faster). BitPull never
 * says a price in advance, only free or paid and which is quicker.
 */

const STATE = ".bitpull-studio.json";

export interface StudioState {
  session: string;
  placement: RenderPlace;
  teamId?: string;
  model: string;
  modelName: string;
  started: string;
  /** The references the AI was last told about. */
  references?: string;
}

/**
 * Where the person chose to create each video: kept with BitPull's own settings, never read from the video's folder,
 * which an AI can write and which may come from someone else.
 */
const placesFile = () => join(bitpullHome(), "video-places.json");
export async function chosenPlace(folder: string): Promise<{ placement: RenderPlace; teamId?: string } | null> {
  const all = await readFile(placesFile(), "utf8").then((t) => JSON.parse(t) as Record<string, { placement: RenderPlace; teamId?: string }>, () => ({}) as Record<string, never>);
  const p = all[folder];
  return p && (RENDER_PLACES as readonly string[]).includes(p.placement) ? p : null;
}
async function keepPlace(folder: string, placement: RenderPlace, teamId?: string) {
  const all = await readFile(placesFile(), "utf8").then((t) => JSON.parse(t) as Record<string, unknown>, () => ({}));
  await mkdir(bitpullHome(), { recursive: true });
  await writeFile(placesFile(), JSON.stringify({ ...all, [folder]: { placement, ...(teamId ? { teamId } : {}) } }, null, 2));
}

export async function readStudio(folder: string): Promise<StudioState | null> {
  try {
    return JSON.parse(await readFile(join(folder, STATE), "utf8")) as StudioState;
  } catch {
    return null;
  }
}

/** The model BitPull uses to make videos: Claude Sonnet, else Opus, else any Anthropic chat model offered. */
export async function studioModel(ctx: AgentContext): Promise<{ id: string; name: string }> {
  const { models } = await ctx.client.aiModels();
  const chat = models.filter((m) => m.modality === "chat" && /anthropic|claude/i.test(`${m.provider} ${m.name}`));
  const pick = chat.find((m) => /sonnet/i.test(m.name)) ?? chat.find((m) => /opus/i.test(m.name)) ?? chat[0];
  if (!pick) throw new ToolError("studio_no_model");
  return { id: pick.id, name: pick.name };
}

/**
 * How long, in words a person understands: on their computers it depends on them (free); the community is usually
 * quicker (paid). Minutes only as a wide range, never a price.
 */
export async function studioEstimate(ctx: AgentContext, folder: string) {
  const film = await readFilm(folder);
  const { myNetwork } = await import("./tools.js");
  const nodes = await myNetwork(ctx).catch(() => []);
  const ready = nodes.filter((n) => n.online && n.inNetwork && n.capacity && (n.capacity.nativeBlender || n.capacity.containers) && n.capacity.memoryMb >= 2048);
  const frames = Math.round(film.format.seconds * film.format.fps);
  const pixels = (film.format.width * film.format.height) / (854 * 480);
  const n = Math.max(1, ready.length);
  // As in videoResources: ~9 s a frame on a good graphics card, ~25 s on a laptop's processors, at the smallest size.
  const lo = Math.max(5, Math.round((frames * 9 * pixels) / n / 60 / 5) * 5);
  const hi = Math.max(lo + 10, Math.round((frames * 25 * pixels) / n / 60 / 5) * 5);
  return { computers: ready.length, names: ready.map((x) => x.name).slice(0, 6), minutes: ready.length ? { lo, hi } : null, seconds: film.format.seconds };
}

const WHERE: Record<RenderPlace, string> = {
  mine: "the person's own computers (free)",
  group: "the computers of the person's group (free between members)",
  auto: "the community (paid in credits, usually faster)",
  rented: "a graphics card BitPull rents for this video (paid in bought credits by the minute, one machine that renders the whole video in one go, so render every scene together)",
};

/** The first request of a video made on the Video page: the film's own, plus how to speak to someone who is not technical. */
async function studioPrompt(folder: string, placement: RenderPlace, lang: string) {
  return [
    await filmPrompt(folder),
    [
      "IMPORTANT: this person is not technical and works from BitPull's Video page, which shows only your messages and the pictures you look at.",
      `Write to them in plain everyday words, in their language (${lang}), short messages. Never mention code, files, folders, paths, Python, Blender, frames, shots, samples, render settings, JSON or tools: say "scene" for a shot, "creating the video" for rendering, "picture" for a preview.`,
      `Where the video is made is already chosen: ${WHERE[placement]}. video_render uses it by itself: do not ask it again.`,
      "Ask one approval only: the plan in a few simple lines (what happens in each scene) and roughly how long it will take. Then work to the end without asking, and keep the person informed with one short line at each step (\"I am building the second scene\", \"I am creating the video: 40% done\").",
      "Show each preview picture by looking at it (view_image on previews/…): the page shows the person every picture you look at. When the video is ready, say so in one line: the page shows it with Download, Share and \"Make it realistic\" (an AI makes the same scenes photorealistic; the person starts it there with one button, never start it yourself).",
    ].join("\n"),
  ].join("\n\n");
}

/** Starts (or continues) the chat of a video on the Video page. */
export async function studioStart(ctx: AgentContext, projects: ProjectManager, folder: string, o: { placement: RenderPlace; teamId?: string; lang?: string; remember?: boolean }) {
  if (!existsSync(join(folder, "film.json"))) throw new ToolError("video_not_found");
  const old = await readStudio(folder);
  if (old && (await projects.state({ id: old.session }).then(() => true, () => false))) return { session: old.session, resumed: true };
  const balance = await ctx.client.me().then((m) => Number(m.balance ?? 0) - Number(m.heldCredits ?? 0)).catch(() => 0);
  if (balance <= 0) throw new ToolError("studio_needs_credits");
  const model = await studioModel(ctx);
  if (o.remember) {
    ctx.config.videoPlacement = o.placement;
    ctx.config.videoTeamId = o.teamId;
    await ctx.save();
  }
  const v = (await projects.open({ folder, model: model.id, modelName: model.name, paid: true, placement: "auto", mode: "auto", remoteConfirmed: true, background: true })) as { id: string };
  projects.setTitle(v.id, (await readFilm(folder)).title.slice(0, 80));
  const st: StudioState = { session: v.id, placement: o.placement, ...(o.teamId ? { teamId: o.teamId } : {}), model: model.id, modelName: model.name, started: new Date().toISOString(), references: (await referencesNow(folder)).key };
  await writeFile(join(folder, STATE), JSON.stringify(st, null, 2));
  await keepPlace(folder, o.placement, o.teamId);
  await projects.send({ id: v.id, text: await studioPrompt(folder, o.placement, o.lang || "the language the person writes in") });
  return { session: v.id, resumed: false };
}

/** A render that costs credits, waiting for the person's yes: how much at most, and where. */
function spending(p: { tool?: string; args?: string }): { spend?: { credits: number; place: string; scenes: number } } {
  if (p.tool !== "video_render") return {};
  try {
    return { spend: JSON.parse(p.args ?? "") as { credits: number; place: string; scenes: number } };
  } catch {
    return {};
  }
}

/** What the person is told the work is doing now: from the agent's last step and the render. */
function doingNow(events: { kind: string; action?: string; path?: string }[], running: boolean, render: { state: string; done: number; total: number } | null): string {
  if (render && (render.state === "rendering" || render.state === "assembling")) return render.state === "assembling" ? "assembling" : "rendering";
  if (!running) return "idle";
  const last = [...events].reverse().find((e) => e.kind === "action");
  const a = last?.action ?? "";
  if (/view_image|look|screenshot/.test(a)) return "looking";
  if (/video_resources|video_assets|video_library|video_sounds|search|read_file|list_dir|find_code|use_skill/.test(a)) return "preparing";
  if (/write|edit|create|patch/.test(a)) return "building";
  if (/run|shell/.test(a)) return "building";
  if (/video_render|video_wait|video_status/.test(a)) return "rendering";
  if (/video_check|make_video/.test(a)) return "finishing";
  return "thinking";
}

/** The chat of a video for the page: messages, pictures, what is happening, the video when ready. */
export async function studioState(projects: ProjectManager, folder: string, after = 0, wait = 0) {
  const st = await readStudio(folder);
  const film = await filmStatus(folder);
  const run = film.run;
  const total = run ? run.shots.reduce((n, s) => n + (s.frames || 0), 0) : 0;
  const done = run ? run.shots.reduce((n, s) => n + (s.framesDone || 0), 0) : 0;
  const render = run ? { state: run.state, done, total, percent: total ? Math.min(100, Math.round((done / total) * 100)) : 0, error: run.error ?? null } : null;
  // The preview pictures of the video, newest first: shown even when the AI did not look at them.
  const previews: string[] = [];
  for (const f of await readdir(join(folder, "previews")).catch(() => [] as string[])) {
    if (!/\.(png|jpe?g|webp)$/i.test(f)) continue;
    const p = join(folder, "previews", f);
    previews.push(`${(await stat(p)).mtimeMs.toFixed(0).padStart(15, "0")}|${p}`);
  }
  const pics = previews.sort().reverse().slice(0, 12).map((x) => x.split("|")[1]!);
  const making = await realisticRun(folder);
  if (!st) return { started: false, render, previews: pics, video: film.video, realistic: film.realistic, making, title: film.film.title };
  const v = (await projects.state({ id: st.session, after, wait }).catch(() => null)) as null | {
    status: string; pending: { id: string; type: string; text?: string; command?: string; tool?: string; args?: string } | null; events: { n: number; kind: string; text?: string; action?: string; path?: string; image?: string }[]; total: number; used: { credits: number; minutes: number };
  };
  if (!v) return { started: true, lost: true, session: st.session, render, previews: pics, video: film.video, title: film.film.title };
  // Only what a person reads: their messages, the AI's words, pictures; the steps become one line of status.
  type Msg = { n: number; who: "me" | "ai" | "problem"; text?: string; image?: string; picture?: string };
  const messages = v.events.flatMap((e): Msg[] => {
    if (e.kind === "user") return [{ n: e.n, who: "me", text: (e.text ?? "").split("\n\nIMPORTANT: this person is not technical")[0]!.slice(0, 4000) }];
    if (e.kind === "assistant" && e.text) return [{ n: e.n, who: "ai", text: e.text }];
    if (e.kind === "image" && e.image) return [{ n: e.n, who: "me", image: e.image }];
    if (e.kind === "action" && e.action === "view_image" && e.path && /\.(png|jpe?g|webp)$/i.test(e.path) && !/[\\/]?(src|shots)[\\/]/.test(e.path)) {
      return [{ n: e.n, who: "ai", picture: isAbsolute(e.path) ? e.path : join(folder, e.path) }];
    }
    if (e.kind === "error" && e.text) return [{ n: e.n, who: "problem", text: e.text.slice(0, 500) }];
    return [];
  });
  const running = v.status === "running";
  return {
    started: true,
    session: st.session,
    placement: st.placement,
    modelName: st.modelName,
    status: v.status,
    doing: doingNow(v.events, running, render),
    question: v.pending ? { id: v.pending.id, text: v.pending.text ?? v.pending.command ?? "", ...spending(v.pending) } : null,
    messages,
    total: v.total,
    minutes: v.used.minutes,
    credits: Math.round(v.used.credits * 100) / 100,
    render,
    previews: pics,
    video: film.video,
    realistic: film.realistic,
    making,
    title: film.film.title,
  };
}

export async function studioSend(projects: ProjectManager, folder: string, text: string) {
  const st = await readStudio(folder);
  if (!st) throw new ToolError("studio_not_started");
  // References added or taken off on the page since the last message: the AI is told with the next one.
  const now = await referencesNow(folder);
  const changed = st.references !== undefined && st.references !== now.key;
  if (st.references !== now.key) await writeFile(join(folder, STATE), JSON.stringify({ ...st, references: now.key }, null, 2));
  return projects.send({ id: st.session, text: text.slice(0, 8000) + (changed ? `\n\nIMPORTANT: this person is not technical. ${now.text}` : "") });
}
