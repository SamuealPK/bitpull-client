/**
 * The systems a public container image is made for (linux/amd64, linux/arm64), read from its registry before a job is
 * sent (2026-12-08): the job then goes only to computers that can run one of them, natively or emulated, instead of a
 * Mac where an amd64-only image could not start. Anonymous, like the download the computer running the job will do.
 * Unknown (null) when the registry does not answer: the job is then sent as before.
 */
import { imageRegistry } from "./sandbox.js";

export type ImagePlatform = "linux/amd64" | "linux/arm64";

const ACCEPT = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
].join(", ");

/** Registry host, repository and tag or digest of an image name. */
export function parseImage(image: string): { host: string; repo: string; ref: string } {
  const registry = imageRegistry(image);
  let rest = registry === "docker.io" && !image.startsWith("docker.io/") ? image : image.slice(image.indexOf("/") + 1);
  let ref = "latest";
  const at = rest.indexOf("@");
  if (at >= 0) {
    ref = rest.slice(at + 1);
    rest = rest.slice(0, at);
  } else {
    const colon = rest.lastIndexOf(":");
    if (colon > rest.lastIndexOf("/")) {
      ref = rest.slice(colon + 1);
      rest = rest.slice(0, colon);
    }
  }
  const host = registry === "docker.io" ? "registry-1.docker.io" : registry;
  const repo = registry === "docker.io" && !rest.includes("/") ? `library/${rest}` : rest;
  return { host, repo, ref };
}

const cache = new Map<string, { at: number; value: ImagePlatforms }>();
type ImagePlatforms = ImagePlatform[] | null;

const known = (os?: string, arch?: string): ImagePlatform | null => (os === "linux" && arch === "amd64" ? "linux/amd64" : os === "linux" && arch === "arm64" ? "linux/arm64" : null);

export async function imagePlatforms(image: string, fetcher: typeof fetch = fetch): Promise<ImagePlatforms> {
  const hit = cache.get(image);
  if (hit && Date.now() - hit.at < 3600_000) return hit.value;
  const value = await readPlatforms(image, fetcher).catch(() => null);
  cache.set(image, { at: Date.now(), value });
  return value;
}

async function readPlatforms(image: string, fetcher: typeof fetch): Promise<ImagePlatforms> {
  const { host, repo, ref } = parseImage(image);
  let token: string | null = null;
  const get = async (path: string, accept: string) => {
    const url = `https://${host}/v2/${repo}/${path}`;
    const headers = (): Record<string, string> => ({ accept, ...(token ? { authorization: `Bearer ${token}` } : {}) });
    let res = await fetcher(url, { headers: headers(), signal: AbortSignal.timeout(10_000) });
    if (res.status === 401 && !token) {
      const challenge = res.headers.get("www-authenticate") ?? "";
      const realm = /realm="([^"]+)"/.exec(challenge)?.[1];
      if (!realm || !/^https:\/\//.test(realm)) return null;
      const service = /service="([^"]+)"/.exec(challenge)?.[1];
      const q = new URLSearchParams({ scope: `repository:${repo}:pull`, ...(service ? { service } : {}) });
      const t = await fetcher(`${realm}?${q}`, { signal: AbortSignal.timeout(10_000) });
      if (!t.ok) return null;
      const body = (await t.json()) as { token?: string; access_token?: string };
      token = body.token ?? body.access_token ?? null;
      if (!token) return null;
      res = await fetcher(url, { headers: headers(), signal: AbortSignal.timeout(10_000) });
    }
    return res.ok ? ((await res.json()) as Record<string, unknown>) : null;
  };
  const manifest = await get(`manifests/${encodeURIComponent(ref)}`, ACCEPT);
  if (!manifest) return null;
  if (Array.isArray(manifest.manifests)) {
    const list = (manifest.manifests as { platform?: { os?: string; architecture?: string } }[]).map((m) => known(m.platform?.os, m.platform?.architecture)).filter((p): p is ImagePlatform => !!p);
    return list.length ? [...new Set(list)] : null;
  }
  // A single-system image: its system is in its configuration.
  const digest = (manifest.config as { digest?: string } | undefined)?.digest;
  if (!digest || !/^sha256:[0-9a-f]{64}$/.test(digest)) return null;
  const config = await get(`blobs/${digest}`, "application/json");
  const one = known(config?.os as string | undefined, config?.architecture as string | undefined);
  return one ? [one] : null;
}
