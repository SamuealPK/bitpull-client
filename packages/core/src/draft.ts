import { readFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { createAccessPolicy } from "./access.js";
import { MANIFEST_FILE } from "./manifest.js";
import { readTextFile, type RepoFile } from "./scan.js";

/**
 * A manifest with the descriptive fields left empty.
 * The author's AI fills `summary`, `tags` and each module's `does`
 * before publishing; validation rejects empty descriptions.
 */
export interface DraftManifest {
  name: string;
  summary: string;
  license: string;
  languages: string[];
  tags: string[];
  entrypoints: string[];
  modules: { path: string; does: string; exports?: string[] }[];
  allow: string[];
  deny: string[];
  updated: string;
}

const LANGUAGES: Record<string, string> = {
  ".ts": "typescript", ".tsx": "typescript", ".mts": "typescript",
  ".js": "javascript", ".jsx": "javascript", ".mjs": "javascript", ".cjs": "javascript",
  ".py": "python", ".rs": "rust", ".go": "go", ".java": "java", ".kt": "kotlin",
  ".swift": "swift", ".rb": "ruby", ".php": "php", ".cs": "csharp",
  ".c": "c", ".h": "c", ".cpp": "cpp", ".hpp": "cpp", ".dart": "dart",
};

const ENTRYPOINTS = [
  "src/index.ts", "src/main.ts", "index.ts", "src/index.js", "index.js", "main.js",
  "main.py", "app.py", "src/main.py", "src/main.rs", "src/lib.rs", "main.go", "cmd/main.go",
];

const MAX_MODULES = 200;

export function slugify(name: string): string {
  const s = name.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[-._]+|-+$/g, "");
  return (s.length >= 2 ? s : `repo-${s}`).slice(0, 64);
}

/** Extracts public symbol names from a source file, by language. */
export function extractExports(path: string, text: string): string[] {
  const ext = extname(path);
  const names = new Set<string>();
  if (LANGUAGES[ext] === "typescript" || LANGUAGES[ext] === "javascript") {
    const re = /^export\s+(?:default\s+)?(?:declare\s+)?(?:async\s+)?(?:function\*?|class|const|let|var|interface|type|enum)\s+([A-Za-z_$][\w$]*)/gm;
    for (const m of text.matchAll(re)) if (m[1]) names.add(m[1]);
  } else if (ext === ".py") {
    for (const m of text.matchAll(/^(?:async\s+)?(?:def|class)\s+([A-Za-z]\w*)/gm)) if (m[1]) names.add(m[1]);
  } else if (ext === ".rs") {
    for (const m of text.matchAll(/^pub\s+(?:async\s+)?(?:fn|struct|enum|trait|type|const)\s+([A-Za-z_]\w*)/gm)) if (m[1]) names.add(m[1]);
  } else if (ext === ".go") {
    for (const m of text.matchAll(/^(?:func|type)\s+(?:\([^)]*\)\s*)?([A-Z]\w*)/gm)) if (m[1]) names.add(m[1]);
  }
  return [...names].slice(0, 50);
}

/** Recognises the most common licences from the LICENSE file. */
export function detectLicense(text: string): string {
  const head = text.slice(0, 2000);
  if (/MIT License|Permission is hereby granted, free of charge/i.test(head)) return "MIT";
  if (/Apache License,?\s+Version 2\.0/i.test(head)) return "Apache-2.0";
  if (/GNU AFFERO GENERAL PUBLIC LICENSE/i.test(head)) return "AGPL-3.0";
  if (/GNU LESSER GENERAL PUBLIC LICENSE/i.test(head)) return "LGPL-3.0";
  if (/GNU GENERAL PUBLIC LICENSE\s+Version 3/i.test(head)) return "GPL-3.0";
  if (/GNU GENERAL PUBLIC LICENSE\s+Version 2/i.test(head)) return "GPL-2.0";
  if (/Mozilla Public License,?\s+(?:Version|v\.?)\s*2\.0/i.test(head)) return "MPL-2.0";
  if (/BSD 3-Clause|Redistribution and use in source and binary forms/i.test(head)) return "BSD-3-Clause";
  if (/This is free and unencumbered software released into the public domain/i.test(head)) return "Unlicense";
  return "";
}

/** Builds a manifest draft for a folder from its files. */
export async function draftManifest(root: string, files: RepoFile[], today = new Date()): Promise<DraftManifest> {
  const policy = createAccessPolicy({ allow: ["**"], deny: [] });
  const visible = files.filter((f) => policy(f.path) && f.path !== MANIFEST_FILE);
  const paths = new Set(visible.map((f) => f.path));

  const languages = new Set<string>();
  for (const f of visible) {
    const lang = LANGUAGES[extname(f.path)];
    if (lang) languages.add(lang);
  }

  let license = "";
  const licenseFile = visible.find((f) => /^(LICEN[SC]E|COPYING)(\.(md|txt))?$/i.test(f.path));
  if (licenseFile) license = detectLicense(await readFile(join(root, licenseFile.path), "utf8"));

  const modules: DraftManifest["modules"] = [];
  for (const f of visible) {
    if (modules.length >= MAX_MODULES) break;
    if (!LANGUAGES[extname(f.path)] || /(^|\/)(test|tests|__tests__)\//.test(f.path) || /\.(test|spec)\./.test(f.path)) continue;
    const text = await readTextFile(join(root, f.path), f.size);
    if (text === null) continue;
    const exports = extractExports(f.path, text);
    modules.push(exports.length ? { path: f.path, does: "", exports } : { path: f.path, does: "" });
  }

  return {
    name: slugify(basename(root)),
    summary: "",
    license,
    languages: [...languages].sort(),
    tags: [],
    entrypoints: ENTRYPOINTS.filter((p) => paths.has(p)),
    modules,
    allow: ["**"],
    deny: [],
    updated: today.toISOString().slice(0, 10),
  };
}
