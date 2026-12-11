import { addMedia, readFilm, saveFilm } from "./films.js";
import { ToolError, type AgentContext } from "./tools.js";

/**
 * A video with the brand of the person's sites (gap analysis, 2026-12-11): the colours, fonts, logo and tone of a
 * design kit of Crea con BitPull (the default one, or the one named) go into the video's brief, and the logo into the
 * media library as the video's "logo" reference, so the AI that writes the scenes uses them: site and spot match.
 */
export async function applyBrand(ctx: AgentContext, folder: string, kitId?: string) {
  const { kits } = await ctx.client.designKits();
  const pick = kitId ? kits.find((k) => k.id === kitId) : (kits.find((k) => k.isDefault) ?? kits[0]);
  if (!pick) throw new ToolError("brand_no_kit");
  const { kit, name } = await ctx.client.designKit(pick.id);
  const film = await readFilm(folder);
  const colors = Object.entries(kit.colors ?? {}).filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join(", ");
  const fonts = [kit.fonts?.heading && `headings in ${kit.fonts.heading}`, kit.fonts?.body && `text in ${kit.fonts.body}`].filter(Boolean).join(", ");
  const lines = [`BRAND (design kit "${name}"): use these in titles, text, materials, lights and the end card.`, colors && `Colours: ${colors}.`, fonts && `Fonts: ${fonts} (Blender: load them if installed, otherwise a similar font).`, kit.tone && `Tone: ${kit.tone.slice(0, 600)}`].filter(Boolean);
  film.brief = `${film.brief.replace(/\n*BRAND \(design kit[\s\S]*?(?=\n\n|$)/, "")}\n\n${lines.join("\n")}`.trim();
  if (kit.logo) {
    const m = /^data:image\/(png|jpeg|webp|svg\+xml);/.exec(kit.logo);
    if (m && m[1] !== "svg+xml") {
      const item = await addMedia(ctx, { name: `${name} logo`, note: `The logo of the brand "${name}"`, data: kit.logo, fileName: `logo.${m[1] === "jpeg" ? "jpg" : m[1]}` });
      film.references = [...film.references.filter((r) => r.role !== "logo"), { mediaId: item.id, role: "logo", note: "The brand's logo: show it in the end card" }];
    }
  }
  await saveFilm(folder, film);
  return { kit: name, colors: colors || null, fonts: fonts || null, logo: !!kit.logo };
}
