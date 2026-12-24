import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { filmLive, filmPrompt, filmStatus, readFilm, referencesNow, stopFilm } from "./films.js";
import { bitpullHome } from "./config.js";
import { PERSON_PLACES, type RenderPlace } from "./farrender.js";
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
  /** The person chose it; otherwise BitPull did ("Automatic"). */
  modelChosen?: boolean;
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
  return p && (PERSON_PLACES as readonly string[]).includes(p.placement) ? p : null;
}
async function keepPlace(folder: string, placement: RenderPlace, teamId?: string) {
  const all = await readFile(placesFile(), "utf8").then((t) => JSON.parse(t) as Record<string, unknown>, () => ({}));
  await mkdir(bitpullHome(), { recursive: true });
  await writeFile(placesFile(), JSON.stringify({ ...all, [folder]: { placement, ...(teamId ? { teamId } : {}) } }, null, 2));
}

export async function forgetPlace(folder: string) {
  const all = await readFile(placesFile(), "utf8").then((t) => JSON.parse(t) as Record<string, unknown>, () => ({}) as Record<string, unknown>);
  delete all[folder];
  await writeFile(placesFile(), JSON.stringify(all, null, 2)).catch(() => undefined);
}

export async function readStudio(folder: string): Promise<StudioState | null> {
  try {
    return JSON.parse(await readFile(join(folder, STATE), "utf8")) as StudioState;
  } catch {
    return null;
  }
}

/** The model BitPull uses to make videos: Claude Sonnet, else Opus, else any Anthropic chat model offered. */
export async function studioModel(ctx: AgentContext, wanted?: string): Promise<{ id: string; name: string }> {
  const { models } = await ctx.client.aiModels();
  if (wanted) {
    const m = models.find((x) => x.id === wanted && x.modality === "chat");
    if (!m) throw new ToolError("studio_no_model");
    return { id: m.id, name: m.name };
  }
  const chat = models.filter((m) => m.modality === "chat" && /anthropic|claude/i.test(`${m.provider} ${m.name}`));
  // The newest of its family (2026-12-23: the first of the list was an old Sonnet 5, with the newer ones beside it).
  const version = (n: string) => Number(/(\d+(?:\.\d+)?)/.exec(n)?.[1] ?? 0);
  const newest = (family: RegExp) => chat.filter((m) => family.test(m.name) && !/batch/i.test(`${m.id} ${m.name}`)).sort((a, b) => version(b.name) - version(a.name))[0];
  const pick = newest(/sonnet/i) ?? newest(/opus/i) ?? chat[0];
  if (!pick) throw new ToolError("studio_no_model");
  return { id: pick.id, name: pick.name };
}

/** The AIs a video can be made with, for the choice on the Video page: the automatic one, and every paid chat model. */
export async function studioModels(ctx: AgentContext, folder?: string) {
  const { models } = await ctx.client.aiModels();
  const auto = await studioModel(ctx).catch(() => null);
  const st = folder ? await readStudio(folder) : null;
  const list = models.filter((m) => m.modality === "chat" && !/batch/i.test(`${m.id} ${m.name}`)).map((m) => ({ id: m.id, name: m.name })).sort((a, b) => a.name.localeCompare(b.name));
  return { auto, models: list, now: st ? { id: st.model, name: st.modelName, chosen: !!st.modelChosen } : null };
}

/** Another AI for a video, from its next step; no `model` means automatic. */
export async function studioSetModel(ctx: AgentContext, projects: ProjectManager, folder: string, model?: string) {
  const st = await readStudio(folder);
  if (!st) throw new ToolError("studio_not_started");
  const m = await studioModel(ctx, model);
  await projects.setModel({ id: st.session, model: m.id, modelName: m.name, paid: true, placement: "auto", remoteConfirmed: true, auto: !model });
  await writeFile(join(folder, STATE), JSON.stringify({ ...st, model: m.id, modelName: m.name, modelChosen: !!model }, null, 2));
  return { id: m.id, name: m.name, chosen: !!model };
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
  kaggle: "the graphics cards of the person's own Kaggle account (free hours, all scenes together). The person confirmed in the app that this video is for data science or AI. If Kaggle ends it, never send it there again on your own: say so and let them choose another place",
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

/** One start at a time for each video: two clicks, or the page and Projects together, made two agents work on the same film. */
const starting = new Map<string, Promise<{ session: string; resumed: boolean }>>();
/** Starts (or continues) the chat of a video on the Video page. */
export function studioStart(ctx: AgentContext, projects: ProjectManager, folder: string, o: { placement: RenderPlace; teamId?: string; lang?: string; remember?: boolean; model?: string }) {
  const now = starting.get(folder);
  if (now) return now;
  const p = startNow(ctx, projects, folder, o).finally(() => starting.delete(folder));
  starting.set(folder, p);
  return p;
}
async function startNow(ctx: AgentContext, projects: ProjectManager, folder: string, o: { placement: RenderPlace; teamId?: string; lang?: string; remember?: boolean; model?: string }) {
  if (!existsSync(join(folder, "film.json"))) throw new ToolError("video_not_found");
  const old = await readStudio(folder);
  if (old && (await projects.state({ id: old.session }).then(() => true, () => false))) return { session: old.session, resumed: true };
  const balance = await ctx.client.me().then((m) => Number(m.balance ?? 0) - Number(m.heldCredits ?? 0)).catch(() => 0);
  if (balance <= 0) throw new ToolError("studio_needs_credits");
  const model = await studioModel(ctx, o.model);
  // Kaggle is asked for each video: never remembered.
  if (o.remember && o.placement !== "kaggle") {
    ctx.config.videoPlacement = o.placement;
    ctx.config.videoTeamId = o.teamId;
    await ctx.save();
  }
  const v = (await projects.open({ folder, model: model.id, modelName: model.name, modelAuto: !o.model, paid: true, placement: "auto", mode: "auto", remoteConfirmed: true, background: true })) as { id: string };
  projects.setTitle(v.id, (await readFilm(folder)).title.slice(0, 80));
  const st: StudioState = { session: v.id, placement: o.placement, ...(o.teamId ? { teamId: o.teamId } : {}), model: model.id, modelName: model.name, ...(o.model ? { modelChosen: true } : {}), started: new Date().toISOString(), references: (await referencesNow(folder)).key };
  await writeFile(join(folder, STATE), JSON.stringify(st, null, 2));
  await keepPlace(folder, o.placement, o.teamId);
  await projects.send({ id: v.id, text: await studioPrompt(folder, o.placement, o.lang || "the language the person writes in") });
  return { session: v.id, resumed: false };
}

/** Where this video is made, changed while it is being made: the next render uses it. */
export async function studioPlace(folder: string, placement: RenderPlace, teamId?: string) {
  const st = await readStudio(folder);
  if (st) {
    const { teamId: _old, ...rest } = st;
    await writeFile(join(folder, STATE), JSON.stringify({ ...rest, placement, ...(teamId ? { teamId } : {}) }, null, 2));
  }
  await keepPlace(folder, placement, teamId);
  return { placement };
}

/** Something that costs credits, waiting for the person's yes: a render (how much at most, and where), a resource, a voice. */
function spending(p: { tool?: string; args?: string }): { spend?: { credits: number; place: string; scenes: number }; buy?: { tool: string; what: string; credits: number | null } } {
  try {
    const a = JSON.parse(p.args ?? "") as { credits: number; place: string; scenes: number; what?: string };
    if (p.tool === "video_render") return { spend: a };
    if (p.tool === "video_asset_get" || p.tool === "video_voice") return { buy: { tool: p.tool, what: String(a.what ?? ""), credits: a.credits ?? null } };
  } catch {
    /* shown as plain words */
  }
  return {};
}

/** What the person is told the work is doing now: from the agent's last step and the render. */
function doingNow(events: { kind: string; code?: string; action?: string; path?: string }[], running: boolean, render: { state: string; done: number; total: number } | null): string {
  // The model is busy: said, with nothing to do for the person (it is asked again by itself).
  const latest = events.at(-1);
  if (running && latest?.kind === "notice" && ["model_wait", "model_paused"].includes(latest.code ?? "")) return "waiting";
  if (render && (render.state === "rendering" || render.state === "assembling")) return render.state === "assembling" ? "assembling" : "rendering";
  if (!running) return "idle";
  const last = [...events].reverse().find((e) => e.kind === "action");
  const a = last?.action ?? "";
  if (/view_image|look|screenshot/.test(a)) return "looking";
  if (/video_resources|video_asset|video_library|video_sound|video_voice|search|read_file|list_dir|find_code|use_skill/.test(a)) return "preparing";
  if (/write|edit|create|patch/.test(a)) return "building";
  if (/run|shell/.test(a)) return "building";
  if (/video_render|video_wait|video_status/.test(a)) return "rendering";
  if (/video_check|make_video/.test(a)) return "finishing";
  return "thinking";
}

type AgentView = {
  folder: string; status: string; pending: { id: string; type: string; text?: string; command?: string; tool?: string; args?: string } | null;
  events: { n: number; kind: string; code?: string; text?: string; action?: string; path?: string; image?: string }[]; total: number; used: { credits: number; minutes: number };
};

/** What the agent on a video is doing, from its last steps: for the live preview, on the Video page and in Projects. */
async function agentNow(projects: ProjectManager, folder: string, session: string, film: Awaited<ReturnType<typeof filmLive>>) {
  const read = (after: number) => projects.state({ id: session, after }).catch(() => null) as Promise<AgentView | null>;
  const head = await read(Number.MAX_SAFE_INTEGER);
  if (!head || head.folder !== folder) return null;
  const v = (await read(Math.max(0, head.total - 60))) ?? head;
  const running = v.status === "running";
  const doing = doingNow(v.events, running, { state: film.state, done: film.frames.done, total: film.frames.total });
  // The scene it is on: the last one named in what it reads, writes or runs.
  let scene: string | null = null;
  for (const e of [...v.events].reverse()) {
    if (e.kind !== "action") continue;
    const words = `${e.path ?? ""} ${e.text ?? ""}`;
    scene = film.scenes.find((s) => new RegExp(`(^|[^A-Za-z0-9])${s.id.replace(/[^\w]/g, "\\$&")}([^A-Za-z0-9]|$)`).test(words))?.id ?? null;
    if (scene) break;
  }
  const failed = v.status === "error" ? [...v.events].reverse().find((e) => e.kind === "error") : null;
  return {
    session, status: v.status, doing, scene: running ? scene : null, credits: Math.round(v.used.credits * 100) / 100, minutes: v.used.minutes, asking: !!v.pending,
    error: failed ? { code: failed.code ?? "model_failed", text: (failed.text ?? "").slice(0, 300) } : null,
  };
}

/**
 * The live preview of a video (2026-12-23): its scenes as they take shape and what is happening now. In Projects the
 * page names the conversation it shows; on the Video page it is the video's own.
 */
export async function studioLive(projects: ProjectManager, folder: string, session?: string) {
  const film = await filmLive(folder);
  const st = await readStudio(folder);
  const id = session || st?.session;
  return { ...film, folder, placement: (await chosenPlace(folder))?.placement ?? st?.placement ?? null, agent: id ? await agentNow(projects, folder, id, film) : null };
}

/** The conversation a button of the live preview is about: one of this video's, never another project's. */
async function sessionOf(projects: ProjectManager, folder: string, session?: string): Promise<string | null> {
  const id = session || (await readStudio(folder))?.session;
  if (!id) return null;
  const v = (await projects.state({ id, after: Number.MAX_SAFE_INTEGER }).catch(() => null)) as AgentView | null;
  return v?.folder === folder ? id : null;
}

/**
 * Said again with every message: once the conversation is shortened, the AI forgot how to speak to the person and went on
 * in English, about CPUs and frames (2026-12-24). The page never shows it.
 */
const PLAIN = `IMPORTANT: this person is not technical. Write to them only in the language of their own words above, short and plain: never code, files, paths, programs, frames or render settings. Say what is ready and what comes next. Paths you use are relative to this folder.`;

/** "Continue": after a limit, a stop or a problem, the work goes on from where it was. `text` is the person's own yes to the plan. */
export async function studioContinue(projects: ProjectManager, folder: string, o: { session?: string; text?: string } = {}) {
  const id = await sessionOf(projects, folder, o.session);
  if (!id) throw new ToolError("studio_not_started");
  const v = (await projects.state({ id, after: Number.MAX_SAFE_INTEGER })) as AgentView;
  if (v.status === "running" || v.pending) return { going: true };
  if (v.status === "limit") await projects.proceed({ id });
  else {
    const plain = (await readStudio(folder))?.session === id ? `\n\n${PLAIN}` : "";
    await projects.send({ id, text: (o.text || "Go on from where you stopped, to the finished video.").slice(0, 500) + plain, words: o.text });
  }
  return { going: true };
}

export async function studioStop(ctx: AgentContext, projects: ProjectManager, folder: string, session?: string) {
  const id = await sessionOf(projects, folder, session);
  if (id) await Promise.resolve(projects.stopRun({ id })).catch(() => undefined);
  await stopFilm(ctx, folder).catch(() => false);
  return { stopped: true };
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
  const v = (await projects.state({ id: st.session, after, wait }).catch(() => null)) as AgentView | null;
  if (!v) return { started: true, lost: true, session: st.session, render, previews: pics, video: film.video, title: film.film.title };
  // Only what a person reads: their messages, the AI's words, pictures; the steps become one line of status.
  type Msg = { n: number; who: "me" | "ai" | "problem"; text?: string; image?: string; picture?: string };
  const messages = v.events.flatMap((e): Msg[] => {
    // The first request carries the instructions for the AI: the person sees what they wrote themselves.
    if (e.kind === "user") return [{ n: e.n, who: "me", text: (/^Make the video "[\s\S]*make-film skill/.test(e.text ?? "") ? film.film.brief : (e.text ?? "").split("\n\nIMPORTANT: this person is not technical")[0]!).slice(0, 4000) }];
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
  return projects.send({ id: st.session, words: text, text: text.slice(0, 8000) + `\n\n${PLAIN}${changed ? ` ${now.text}` : ""}` });
}
