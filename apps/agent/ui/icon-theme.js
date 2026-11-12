// File icon themes in VS Code's format, so that the explorer looks like Cursor's and VS Code's.
// A theme is a JSON manifest: iconDefinitions (a glyph of a font with its colour, or a picture),
// "file" (the default icon), fileNames, fileExtensions, languageIds, and "light" for the light theme.
// The bundled one is Seti, VS Code's own (MIT); any other in the same format can be added in
// ~/.bitpull/icon-themes/<name>/ without touching the code (for example Material Icon Theme).
(() => {
  /** A file's language, as VS Code's built-in extensions declare it (icon-themes/language-ids.json). */
  let languages = { extensions: {}, fileNames: {} };
  let current = null;
  let fontSeq = 0;

  const lower = (o) => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k.toLowerCase(), v]));
  const resolveUrl = (base, rel) => new URL(rel, new URL(base, location.href)).href;

  /** "\\E023" (as manifests write it) or a plain character: the character to draw. */
  function glyph(s) {
    if (typeof s !== "string") return "";
    const m = /^\\([0-9a-f]{2,6})$/i.exec(s);
    return m ? String.fromCodePoint(parseInt(m[1], 16)) : s;
  }

  /** Loads a theme from its manifest's address; its fonts get their own names on this page. */
  async function load(manifestUrl) {
    const [manifest, langs] = await Promise.all([
      fetch(manifestUrl, { credentials: "same-origin" }).then((r) => {
        if (!r.ok) throw new Error(`icon theme ${r.status}`);
        return r.json();
      }),
      fetch(resolveUrl(location.href, "/ui/icon-themes/language-ids.json"), { credentials: "same-origin" }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]);
    if (langs) languages = { extensions: lower(langs.extensions), fileNames: lower(langs.fileNames) };
    const fonts = {};
    let css = "";
    for (const f of manifest.fonts || []) {
      const family = `bp-icons-${++fontSeq}-${String(f.id).replace(/[^\w-]/g, "")}`;
      const src = (f.src || []).map((s) => `url("${resolveUrl(manifestUrl, s.path)}") format("${s.format || "woff"}")`).join(", ");
      css += `@font-face { font-family: "${family}"; src: ${src}; font-weight: ${f.weight || "normal"}; font-style: ${f.style || "normal"}; font-display: block; }\n`;
      fonts[f.id] = { family, size: f.size };
    }
    const style = document.createElement("style");
    style.dataset.iconTheme = manifestUrl;
    style.textContent = css;
    document.querySelectorAll("style[data-icon-theme]").forEach((n) => n.remove());
    document.head.appendChild(style);
    const section = (m) => ({ file: m.file, fileNames: lower(m.fileNames), fileExtensions: lower(m.fileExtensions), languageIds: m.languageIds || {} });
    current = {
      url: manifestUrl,
      defs: manifest.iconDefinitions || {},
      fonts,
      defaultFont: (manifest.fonts || [])[0] ? fonts[manifest.fonts[0].id] : null,
      dark: section(manifest),
      light: manifest.light ? section(manifest.light) : null,
    };
    // Fonts are drawn only once loaded: wait for the theme's, so the first tree is not empty squares.
    if (document.fonts) await Promise.all(Object.values(fonts).map((f) => document.fonts.load(`16px "${f.family}"`).catch(() => null)));
    return current;
  }

  /** The icon for a file name: exact name → extensions from the longest → language → default. */
  function resolve(name, light) {
    if (!current) return null;
    const n = String(name).toLowerCase();
    const parts = n.split(".");
    const exts = [];
    for (let i = 1; i < parts.length; i++) exts.push(parts.slice(i).join("."));
    // In the light theme its own associations come first, then the dark ones (as VS Code does).
    const sections = light && current.light ? [current.light, current.dark] : [current.dark];
    for (const s of sections) if (s.fileNames[n]) return s.fileNames[n];
    for (const e of exts) for (const s of sections) if (s.fileExtensions[e]) return s.fileExtensions[e];
    const lang = languages.fileNames[n] || exts.map((e) => languages.extensions[e]).find(Boolean);
    if (lang) for (const s of sections) if (s.languageIds[lang]) return s.languageIds[lang];
    for (const s of sections) if (s.file) return s.file;
    return null;
  }

  /** The icon as an element: a glyph of the theme's font in its colour, or its picture. */
  function element(name, light) {
    const id = resolve(name, light);
    const def = id && current.defs[id];
    const span = document.createElement("span");
    span.className = "fi";
    span.setAttribute("aria-hidden", "true");
    if (!def) return span;
    if (def.iconPath) {
      const img = document.createElement("img");
      img.src = resolveUrl(current.url, def.iconPath);
      img.alt = "";
      span.appendChild(img);
      return span;
    }
    const font = (def.fontId && current.fonts[def.fontId]) || current.defaultFont;
    span.textContent = glyph(def.fontCharacter);
    if (font) span.style.fontFamily = `"${font.family}"`;
    if (def.fontColor) span.style.color = def.fontColor;
    if (def.fontSize || (font && font.size)) span.style.fontSize = def.fontSize || font.size;
    return span;
  }

  window.BitPullIcons = { load, resolve, element, get current() { return current; } };
})();
