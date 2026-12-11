import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { platform } from "node:os";
import { promisify } from "node:util";
import { readFilm } from "./films.js";
import { ToolError } from "./tools.js";

const exec = promisify(execFile);

/**
 * Videos for websites (gap analysis, 2026-12-11), made on the person's computer with ffmpeg, free:
 * - scroll: the video as numbered WebP frames in two sizes (720 px wide for phones, 1440 px for computers) at up to
 *   30 frames a second, plus scroll.js and snippet.html: the frame follows the page's scroll (Apple-style). Also an MP4
 *   where every frame is a key frame, for sites that prefer video.currentTime scrubbing.
 * - transparent: from frames with an alpha channel (a Blender scene rendered with a transparent background), a WebM
 *   VP9 with alpha for Chrome, Firefox and Edge and, on a Mac, an HEVC with alpha (VideoToolbox) for Safari; the
 *   <video> snippet gives each browser its own.
 * The files go in output/web/ of the video's folder, ready to copy into a site.
 */
const run = (args: string[], cwd: string) => exec("ffmpeg", ["-y", "-v", "error", ...args], { cwd, timeout: 2 * 3600_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });

export const SCROLL_JS = `// Scroll-driven video made with BitPull: the frame follows how far the section has scrolled.
(() => {
  for (const box of document.querySelectorAll("[data-scroll-frames]")) {
    const n = Number(box.dataset.frames), base = box.dataset.scrollFrames;
    const small = matchMedia("(max-width: 800px)").matches;
    const img = box.querySelector("img");
    const src = (i) => \`\${base}/\${small ? "720" : "1440"}/f\${String(i).padStart(4, "0")}.webp\`;
    const cache = [];
    for (let i = 1; i <= n; i += Math.max(1, Math.floor(n / 40))) { const im = new Image(); im.src = src(i); cache.push(im); }
    let last = 0;
    const draw = () => {
      const r = box.getBoundingClientRect();
      const p = Math.min(1, Math.max(0, -r.top / Math.max(1, r.height - innerHeight)));
      const i = Math.min(n, Math.max(1, Math.round(1 + p * (n - 1))));
      if (i !== last) { img.src = src(i); last = i; }
    };
    addEventListener("scroll", () => requestAnimationFrame(draw), { passive: true });
    draw();
  }
})();
`;

export async function webExport(folder: string, kind: "scroll" | "transparent") {
  const film = await readFilm(folder);
  const out = join(folder, "output", "web");
  await mkdir(out, { recursive: true });
  if (kind === "scroll") {
    if (!film.video || !existsSync(join(folder, film.video))) throw new ToolError("web_export_needs_video");
    const fps = Math.min(30, film.format.fps);
    for (const w of [720, 1440]) {
      const dir = join(out, "frames", String(w));
      await rm(dir, { recursive: true, force: true });
      await mkdir(dir, { recursive: true });
      await run(["-i", film.video, "-vf", `fps=${fps},scale=${w}:-2`, "-c:v", "libwebp", "-quality", "75", join(dir, "f%04d.webp")], folder);
    }
    const frames = (await readdir(join(out, "frames", "720"))).filter((f) => f.endsWith(".webp")).length;
    // An MP4 where every frame is a key frame: seeking to any time is instant.
    await run(["-i", film.video, "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-g", "1", "-crf", "22", "-movflags", "+faststart", join(out, "scroll.mp4")], folder);
    await writeFile(join(out, "scroll.js"), SCROLL_JS);
    await writeFile(
      join(out, "snippet.html"),
      `<!-- Copy output/web/frames and scroll.js into the site, then put this section where the video goes. -->\n<section data-scroll-frames="frames" data-frames="${frames}" style="height:300vh;position:relative">\n  <img alt="" style="position:sticky;top:0;width:100%;height:100vh;object-fit:cover">\n</section>\n<script src="scroll.js" defer></script>\n`,
    );
    return { folder: out, frames, files: ["frames/720", "frames/1440", "scroll.js", "snippet.html", "scroll.mp4"] };
  }
  // Transparent: the rendered frames, which must have an alpha channel.
  const framesDir = [join(folder, "output", "frames"), join(folder, "frames")].find((d) => existsSync(d));
  const pngs = framesDir ? (await readdir(framesDir)).filter((f) => /\.png$/i.test(f)).sort() : [];
  if (!framesDir || !pngs.length) throw new ToolError("web_export_needs_alpha_frames");
  const pattern = pngs[0]!.replace(/\d+(?=\.png$)/i, (d) => `%0${d.length}d`);
  const start = Number(/(\d+)(?=\.png$)/i.exec(pngs[0]!)?.[1] ?? 1);
  const input = ["-framerate", String(film.format.fps), "-start_number", String(start), "-i", join(framesDir, pattern)];
  await run([...input, "-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-b:v", "0", "-crf", "30", "-auto-alt-ref", "0", join(out, "transparent.webm")], folder);
  let hevc = false;
  if (platform() === "darwin") {
    hevc = await run([...input, "-c:v", "hevc_videotoolbox", "-alpha_quality", "0.75", "-allow_sw", "1", "-tag:v", "hvc1", "-pix_fmt", "bgra", join(out, "transparent.mov")], folder).then(() => true, () => false);
  }
  await writeFile(
    join(out, "transparent.html"),
    `<!-- A video with a transparent background: Safari plays the HEVC (made on a Mac), the others the WebM. -->\n<video autoplay muted loop playsinline style="background:transparent">\n${hevc ? '  <source src="transparent.mov" type="video/mp4; codecs=hvc1">\n' : ""}  <source src="transparent.webm" type="video/webm">\n</video>\n`,
  );
  return { folder: out, files: ["transparent.webm", ...(hevc ? ["transparent.mov"] : []), "transparent.html"], safari: hevc ? "ready" : "needs a Mac: render this export on a Mac of your group or network for Safari" };
}
