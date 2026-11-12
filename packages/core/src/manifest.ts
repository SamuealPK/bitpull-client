import { z } from "zod";

/** Name of the manifest file at the root of every published repo. */
export const MANIFEST_FILE = "bitpull.json";

export const ModuleSchema = z.object({
  /** Repo-relative POSIX path of the file. */
  path: z.string().min(1),
  /** One sentence on what the file does, written for another AI to read. */
  does: z.string().min(3).max(300),
  /** Public symbols the file exposes. */
  exports: z.array(z.string()).optional(),
});

export const ManifestSchema = z.object({
  name: z
    .string()
    .regex(/^[a-z0-9][a-z0-9._-]{1,63}$/, "lowercase letters, digits, '.', '_' or '-', 2-64 chars"),
  summary: z.string().min(10).max(500),
  /** SPDX identifier, e.g. "MIT". A licence is mandatory to publish. */
  license: z.string().min(1),
  languages: z.array(z.string()).default([]),
  tags: z.array(z.string()).max(20).default([]),
  entrypoints: z.array(z.string()).default([]),
  modules: z.array(ModuleSchema).max(500).default([]),
  /** Globs other users' AI may read. Works like an allow list in robots.txt. */
  allow: z.array(z.string()).min(1),
  /** Globs that are never served, on top of the built-in hard deny list. */
  deny: z.array(z.string()).default([]),
  updated: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date as YYYY-MM-DD"),
});

export type Manifest = z.infer<typeof ManifestSchema>;
export type ManifestModule = z.infer<typeof ModuleSchema>;

export type ManifestResult =
  | { ok: true; manifest: Manifest }
  | { ok: false; errors: string[] };

export function validateManifest(input: unknown): ManifestResult {
  const parsed = ManifestSchema.safeParse(input);
  if (parsed.success) return { ok: true, manifest: parsed.data };
  return {
    ok: false,
    errors: parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`),
  };
}
