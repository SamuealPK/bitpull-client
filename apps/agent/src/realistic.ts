import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { markFile } from "./aimark.js";
import { mediaById, mediaPath, readFilm, saveFilm, shotFrames } from "./films.js";
import { ToolError, type AgentContext } from "./tools.js";

/**
 * "Make it realistic" (gap analysis, 2026-12-11), one shot at a time: the shot's quick Blender render gives the
 * first and last frame (camera, framing and where things go) and the video's character pictures go as references;
 * a video model (Seedance through OpenRouter, BitPull's own key, chosen by the Super Admin) makes a realistic clip of
 * the same length, which replaces the render when the video is put together. Paid in credits by the second (bought or
 * welcome credits, like the other paid models): the estimate is told before.
 */
const ASPECTS = ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] as const;
const near = (w: number, h: number) => ASPECTS.reduce((best, a) => {
  const [x, y] = a.split(":").map(Number) as [number, number];
  const [bx, by] = best.split(":").map(Number) as [number, number];
  return Math.abs(x / y - w / h) < Math.abs(bx / by - w / h) ? a : best;
}, "16:9" as (typeof ASPECTS)[number]);

const asData = async (file: string, type: string) => `data:${type};base64,${(await readFile(file)).toString("base64")}`;

export async function videoModels(ctx: AgentContext) {
  return (await ctx.client.aiModels()).models.filter((m) => m.modality === "video");
}

export async function makeRealistic(ctx: AgentContext, folder: string, o: { shot: string; model?: string; prompt?: string; wait?: boolean }) {
  const film = await readFilm(folder);
  const shot = film.shots.find((s) => s.id === o.shot);
  if (!shot) throw new ToolError("video_shot_not_found");
  const dir = shotFrames(folder, shot.file);
  const frames = existsSync(dir) ? (await readdir(dir)).filter((f) => /^frame_.*\.(png|jpe?g)$/i.test(f)).sort() : [];
  if (!frames.length) throw new ToolError("realistic_needs_render");
  const models = await videoModels(ctx);
  const model = o.model ? models.find((m) => m.id === o.model) : models[0];
  if (!model) throw new ToolError("realistic_no_model");
  const type = (f: string) => (/\.png$/i.test(f) ? "image/png" : "image/jpeg");
  const refs: string[] = [];
  for (const r of film.references.filter((x) => x.role === "character" || x.role === "style").slice(0, 4)) {
    const m = await mediaById(r.mediaId);
    if (m?.kind === "image") refs.push(await asData(mediaPath(m), /\.png$/i.test(m.file) ? "image/png" : /\.webp$/i.test(m.file) ? "image/webp" : "image/jpeg"));
  }
  const seconds = Math.max(4, Math.min(30, Math.round(frames.length / film.format.fps)));
  const prompt = [
    `Photorealistic live-action version of this shot: "${shot.title}". Keep exactly the camera position, camera movement, framing and the placement and motion of everything, from the first frame to the last frame given.`,
    refs.length ? "The characters look like the reference pictures." : "",
    o.prompt ?? "",
    `Story of the whole video, for context: ${film.brief.slice(0, 1500)}`,
  ].filter(Boolean).join("\n");
  const started = await ctx.client.aiVideo({
    model: model.id,
    prompt: prompt.slice(0, 4000),
    seconds,
    aspect: near(film.format.width, film.format.height),
    resolution: film.format.height >= 1080 || film.format.width >= 1920 ? "1080p" : "720p",
    firstFrame: await asData(join(dir, frames[0]!), type(frames[0]!)),
    lastFrame: await asData(join(dir, frames.at(-1)!), type(frames.at(-1)!)),
    ...(refs.length ? { references: refs } : {}),
  });
  if (o.wait === false) return { job: started.id, estimate: started.estimate };
  return waitRealistic(ctx, folder, shot.id, started.id);
}

export async function waitRealistic(ctx: AgentContext, folder: string, shotId: string, job: string, minutes = 20) {
  const until = Date.now() + minutes * 60_000;
  for (;;) {
    const r = await ctx.client.aiVideoStatus(job);
    if (r.status === "failed") throw new ToolError(`realistic_failed: ${r.error ?? ""}`);
    if (r.status === "done" && r.video) {
      const rel = join("shots", `${shotId}-realistic.mp4`);
      await writeFile(join(folder, rel), Buffer.from(r.video, "base64"));
      await markFile(join(folder, rel));
      const film = await readFilm(folder);
      const shot = film.shots.find((s) => s.id === shotId);
      if (shot) shot.realistic = rel;
      await saveFilm(folder, film);
      return { shot: shotId, clip: join(folder, rel), cost: r.cost ?? 0 };
    }
    if (r.status === "done") throw new ToolError("realistic_already_taken");
    if (Date.now() > until) return { job, shot: shotId, pending: true, progress: r.progress ?? null };
    await new Promise((res) => setTimeout(res, 10_000));
  }
}
