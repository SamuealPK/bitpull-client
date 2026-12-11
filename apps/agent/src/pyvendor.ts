import { readZip } from "./extensions.js";
import { ToolError } from "./tools.js";

/**
 * External Python packages for Python backends (gap analysis, 2026-12-11). Cloudflare's Python Workers run on
 * Pyodide and import packages placed under python_modules/ next to the code (as Cloudflare's own pywrangler does).
 * BitPull reads server/requirements.txt, finds each package and its dependencies on PyPI, takes the pure-Python wheel
 * (py3-none-any) and adds its files as python_modules/… modules of the upload. Packages with compiled code (numpy,
 * pandas…) are not taken this way: they are named in the error, so the person can choose another or ask.
 */
export interface PyModule {
  name: string;
  text: string;
  /** A data file of a package (not code): text holds it in base64. */
  binary?: boolean;
}

const norm = (n: string) => n.toLowerCase().replace(/[-_.]+/g, "-");

/** The packages named in requirements.txt (name and optional exact version), comments and options left out. */
export function parseRequirements(text: string): { name: string; version?: string }[] {
  const out: { name: string; version?: string }[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line || line.startsWith("-")) continue;
    const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?\s*(?:==\s*([A-Za-z0-9.+!-]+))?/.exec(line);
    if (m) out.push({ name: m[1]!, ...(m[2] ? { version: m[2] } : {}) });
  }
  return out;
}

/** A dependency line of a wheel's metadata, unless it only applies to an extra or to another platform. */
export function requiredName(spec: string): string | null {
  const [req, marker = ""] = spec.split(";");
  if (/extra\s*==/.test(marker) || /sys_platform\s*==\s*['"]win32|platform_system\s*==\s*['"]Windows|python_version\s*<\s*['"]3\.[0-9]['"]/.test(marker)) return null;
  const m = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(req!);
  return m ? m[1]! : null;
}

/** What Pyodide already has: the standard library is there, and these are never vendored. */
const BUILT_IN = new Set(["setuptools", "pip", "wheel", "typing-extensions-stub"]);

export async function vendorPackages(requirements: string, o: { http?: typeof fetch; maxBytes?: number } = {}): Promise<{ modules: PyModule[]; packages: string[] }> {
  const http = o.http ?? fetch;
  const max = o.maxBytes ?? 10 * 1024 * 1024;
  const queue = parseRequirements(requirements);
  const seen = new Set<string>();
  const modules: PyModule[] = [];
  const packages: string[] = [];
  const compiled: string[] = [];
  let bytes = 0;
  while (queue.length) {
    const want = queue.shift()!;
    const key = norm(want.name);
    if (seen.has(key) || BUILT_IN.has(key)) continue;
    seen.add(key);
    const meta = await http(`https://pypi.org/pypi/${encodeURIComponent(want.name)}/${want.version ? `${encodeURIComponent(want.version)}/` : ""}json`, { signal: AbortSignal.timeout(30_000) });
    if (!meta.ok) throw new ToolError(`python_package_not_found: ${want.name}`);
    const info = (await meta.json()) as { info: { version: string; requires_dist?: string[] | null }; urls: { filename: string; url: string; packagetype: string }[] };
    const wheel = info.urls.find((u) => u.packagetype === "bdist_wheel" && /-(py3|py2\.py3)-none-any\.whl$/.test(u.filename));
    if (!wheel) {
      compiled.push(want.name);
      continue;
    }
    const zip = readZip(Buffer.from(await (await http(wheel.url, { signal: AbortSignal.timeout(120_000) })).arrayBuffer()));
    for (const [path, data] of zip) {
      // Code and data files of the package; the wheel's own metadata folder stays out.
      if (/\.dist-info\//.test(path) || path.endsWith("/") || /(^|\/)(tests?|__pycache__)\//.test(path) || path.endsWith(".pyc")) continue;
      if (!/^[A-Za-z0-9_./-]+$/.test(path) || path.includes("..")) continue;
      if (/\.(so|pyd|dll|dylib)$/.test(path)) continue;
      bytes += data.length;
      if (bytes > max) throw new ToolError("python_packages_too_large");
      modules.push(path.endsWith(".py") ? { name: `python_modules/${path}`, text: data.toString("utf8") } : { name: `python_modules/${path}`, text: data.toString("base64"), binary: true });
    }
    packages.push(`${want.name}==${info.info.version}`);
    for (const d of info.info.requires_dist ?? []) {
      const n = requiredName(d);
      if (n && !seen.has(norm(n))) queue.push({ name: n });
    }
  }
  if (compiled.length) throw new ToolError(`python_packages_compiled: ${compiled.join(", ")}`);
  return { modules, packages };
}
