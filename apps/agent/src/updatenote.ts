/**
 * A new version of BitPull, said to the person when they start something (owner's request, 2026-11-28): the
 * app on opening and on each new chat, the terminal on each new session. "Remind me later" in the app hides
 * it until the next of those moments.
 */
export const UPDATE_MANIFEST = "https://github.com/SamuealPK/bitpull-releases/releases/latest/download/latest.json";

/** a > b, for versions like 0.1.47. */
export function newerVersion(a: string, b: string): boolean {
  const pa = a.replace(/^v/, "").split(".").map(Number);
  const pb = b.replace(/^v/, "").split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

export async function latestRelease(fetcher: typeof fetch = fetch): Promise<string | null> {
  return fetcher(UPDATE_MANIFEST, { signal: AbortSignal.timeout(5000) })
    .then((r) => (r.ok ? (r.json() as Promise<{ version?: string }>) : null))
    .then((m) => (m?.version ? String(m.version) : null))
    .catch(() => null);
}

/** The line a terminal session prints at its start when a newer BitPull is out, or null. */
export async function updateLine(current: string, fetcher: typeof fetch = fetch): Promise<string | null> {
  if (!current || current === "dev") return null;
  const latest = await latestRelease(fetcher);
  if (!latest || !newerVersion(latest, current)) return null;
  return `BitPull ${latest} is out (you have ${current}): update it from the app (Panel → Update), or with "npm i -g bitpull" if you use the command line only.`;
}

declare const __BITPULL_VERSION__: string | undefined;
/** This program's version, written in at build time ("dev" while developing). */
export const appVersion = () => (typeof __BITPULL_VERSION__ === "string" ? __BITPULL_VERSION__ : "dev");
