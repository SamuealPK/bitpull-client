import { readFile, stat } from "node:fs/promises";
import { signatureLine, STUDIO_SIGNATURE } from "@bitpull/core";
import { ToolError, type AgentContext } from "./tools.js";

/**
 * A finished video published on TikTok, Instagram (Reels) or YouTube (gap analysis, 2026-12-11), from this computer:
 * BitPull's server gives a fresh token of the person's own account (connected once on bitpull.cloud) and the video
 * goes straight from here to the service, never through BitPull. Every post says the video was made with AI, as the
 * services ask (YouTube containsSyntheticMedia, TikTok is_aigc) and as the EU AI Act wants.
 */
export type Platform = "tiktok" | "instagram" | "youtube";

export interface PostInput {
  file: string;
  title: string;
  description?: string;
  /** public, unlisted (YouTube), private. TikTok uses what the account allows (private until TikTok approves BitPull's app). */
  privacy?: "public" | "unlisted" | "private";
  /** "Made with BitPull Studio · bitpull.cloud/studio #BitPullStudio" at the start of the description (default true; the person may turn it off). */
  signature?: boolean;
  /** The signature's language (the 12 of the site; default English). */
  language?: string;
}

/**
 * The description as posted (owner's visibility plan, 2026-12-21): it starts with the signature line and its link,
 * which search engines and AI assistants read (YouTube descriptions are public and indexed); once only.
 */
export function signedDescription(o: Pick<PostInput, "description" | "signature" | "language">): string {
  const text = (o.description ?? "").trim();
  if (o.signature === false || Object.values(STUDIO_SIGNATURE).some((s) => text.includes(s))) return text;
  return text ? `${signatureLine(o.language)}\n\n${text}` : signatureLine(o.language);
}

const json = async (res: Response) => {
  const j = (await res.json().catch(() => ({}))) as Record<string, any>;
  if (!res.ok) throw new ToolError(`social_post_failed: ${res.status} ${String(j.error?.message ?? j.error?.code ?? j.error_message ?? JSON.stringify(j).slice(0, 200))}`);
  return j;
};

export async function postYouTube(token: string, o: PostInput, http: typeof fetch = fetch): Promise<string> {
  const size = (await stat(o.file)).size;
  const start = await http("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "x-upload-content-type": "video/mp4", "x-upload-content-length": String(size) },
    body: JSON.stringify({ snippet: { title: o.title.slice(0, 100), description: (o.description ?? "").slice(0, 4900) }, status: { privacyStatus: o.privacy ?? "private", selfDeclaredMadeForKids: false, containsSyntheticMedia: true } }),
  });
  if (!start.ok) await json(start);
  const where = start.headers.get("location");
  if (!where) throw new ToolError("social_post_failed: no upload address");
  const done = await json(await http(where, { method: "PUT", headers: { "content-type": "video/mp4", "content-length": String(size) }, body: new Uint8Array(await readFile(o.file)) }));
  return `https://youtu.be/${done.id}`;
}

export async function postTikTok(token: string, o: PostInput, http: typeof fetch = fetch): Promise<string> {
  const auth = { authorization: `Bearer ${token}`, "content-type": "application/json; charset=UTF-8" };
  const info = await json(await http("https://open.tiktokapis.com/v2/post/publish/creator_info/query/", { method: "POST", headers: auth }));
  const options: string[] = info.data?.privacy_level_options ?? ["SELF_ONLY"];
  const want = o.privacy === "public" ? "PUBLIC_TO_EVERYONE" : "SELF_ONLY";
  const privacy = options.includes(want) ? want : options.includes("SELF_ONLY") ? "SELF_ONLY" : options[0]!;
  const bytes = await readFile(o.file);
  const chunk = bytes.length <= 64 * 1024 * 1024 ? bytes.length : 10 * 1024 * 1024;
  const count = Math.max(1, Math.floor(bytes.length / chunk));
  const init = await json(
    await http("https://open.tiktokapis.com/v2/post/publish/video/init/", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ post_info: { title: `${o.title}${o.description ? `\n${o.description}` : ""}`.slice(0, 2200), privacy_level: privacy, is_aigc: true }, source_info: { source: "FILE_UPLOAD", video_size: bytes.length, chunk_size: chunk, total_chunk_count: count } }),
    }),
  );
  const url = init.data?.upload_url as string | undefined;
  if (!url) throw new ToolError("social_post_failed: no upload address");
  for (let i = 0; i < count; i++) {
    const from = i * chunk;
    const to = i === count - 1 ? bytes.length : from + chunk;
    const res = await http(url, { method: "PUT", headers: { "content-type": "video/mp4", "content-length": String(to - from), "content-range": `bytes ${from}-${to - 1}/${bytes.length}` }, body: new Uint8Array(bytes.subarray(from, to)) });
    if (!res.ok && res.status !== 206) throw new ToolError(`social_post_failed: upload ${res.status}`);
  }
  return privacy === "SELF_ONLY" ? "tiktok:private" : "tiktok:public";
}

export async function postInstagram(token: string, igUser: string, o: PostInput, http: typeof fetch = fetch, wait = (ms: number) => new Promise((r) => setTimeout(r, ms))): Promise<string> {
  const g = "https://graph.instagram.com/v22.0";
  const caption = `${o.title}${o.description ? `\n\n${o.description}` : ""}`.slice(0, 2200);
  const made = await json(await http(`${g}/${igUser}/media`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ media_type: "REELS", upload_type: "resumable", caption }) }));
  const bytes = await readFile(o.file);
  await json(await http(made.uri ?? `https://rupload.facebook.com/ig-api-upload/v22.0/${made.id}`, { method: "POST", headers: { authorization: `OAuth ${token}`, offset: "0", file_size: String(bytes.length) }, body: new Uint8Array(bytes) }));
  for (let i = 0; i < 60; i++) {
    const st = await json(await http(`${g}/${made.id}?fields=status_code`, { headers: { authorization: `Bearer ${token}` } }));
    if (st.status_code === "FINISHED") break;
    if (st.status_code === "ERROR" || st.status_code === "EXPIRED") throw new ToolError("social_post_failed: Instagram could not process the video");
    await wait(5000);
  }
  const pub = await json(await http(`${g}/${igUser}/media_publish`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ creation_id: made.id }) }));
  const link = await json(await http(`${g}/${pub.id}?fields=permalink`, { headers: { authorization: `Bearer ${token}` } })).catch(() => ({}) as Record<string, any>);
  return String(link.permalink ?? `instagram:${pub.id}`);
}

export async function publishVideo(ctx: AgentContext, platform: Platform, input: PostInput) {
  const o = { ...input, description: signedDescription(input) };
  const t = await ctx.client.socialToken(platform);
  if (platform === "youtube") return { url: await postYouTube(t.token, o) };
  if (platform === "tiktok") return { url: await postTikTok(t.token, o) };
  if (!t.id) throw new ToolError("social_reconnect");
  return { url: await postInstagram(t.token, t.id, o) };
}
