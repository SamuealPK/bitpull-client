/**
 * Versions of a published site, read from the provider's own history (nothing is copied by BitPull):
 * Cloudflare Workers keep every upload as a version (code and static assets together) and serve the one
 * of the latest deployment; Vercel keeps each production deployment. Shared by the app (the person's own
 * Cloudflare) and the server (sites BitPull hosts on its Cloudflare account).
 */

/** One version of a site, newest first in a list. */
export interface SiteVersion {
  /** The provider's id: a Cloudflare version id (UUID) or a Vercel deployment id (dpl_…). */
  id: string;
  /** Cloudflare's sequential number, when there is one. */
  number?: number;
  /** When it was published (ISO date). */
  at: string;
  /** Published by BitPull ("bitpull"), or by something else (the provider's dashboard, wrangler, Git…). */
  via: "bitpull" | "other";
  /** Who published it, when the provider says and it is the person's own account. */
  by?: string;
  /** The provider's note (a commit message, a Cloudflare message), when there is one. */
  message?: string;
  files?: number;
  bytes?: number;
  /** The version visitors get now. */
  live: boolean;
}

/** How many versions a list shows by default (the providers keep more: Cloudflare 100, Vercel per its retention). */
export const SITE_VERSIONS_SHOWN = 10;
export const SITE_VERSIONS_MAX = 20;

/** Cloudflare version ids are UUIDs; anything else never reaches a provider's URL. */
export const isWorkerVersionId = (id: unknown): id is string => typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
/** Vercel deployment ids. */
export const isVercelDeploymentId = (id: unknown): id is string => typeof id === "string" && /^dpl_[A-Za-z0-9]{1,64}$/.test(id);

/**
 * The tag BitPull puts on each Cloudflare version it uploads ("workers/tag", at most 100 bytes): it marks
 * the version as BitPull's and carries its size, so the list can show it without another call.
 */
export const workerTag = (files: number, bytes: number) => `bitpull:${Math.max(0, Math.round(files))}:${Math.max(0, Math.round(bytes))}`;
export function parseWorkerTag(tag: unknown): { files: number; bytes: number } | null {
  const m = typeof tag === "string" ? /^bitpull:(\d{1,9}):(\d{1,15})$/.exec(tag) : null;
  return m ? { files: Number(m[1]), bytes: Number(m[2]) } : null;
}
/** The annotations of a Cloudflare upload made by BitPull. */
export const workerAnnotations = (files: number, bytes: number, at = new Date()) => ({ "workers/message": `Published with BitPull on ${at.toISOString()}`, "workers/tag": workerTag(files, bytes) });

export interface WorkerVersionItem {
  id: string;
  number?: number;
  metadata?: { created_on?: string; author_email?: string; source?: string };
  annotations?: Record<string, string | undefined>;
}
export interface WorkerDeployment {
  versions?: { version_id: string; percentage: number }[];
}

/**
 * The list people see, from Cloudflare's versions and deployments: newest first, the live one marked (the
 * first deployment serves the traffic; with a split, the version with the biggest share).
 */
export function workerVersionList(items: WorkerVersionItem[], deployments: WorkerDeployment[], opts: { limit?: number; showAuthor?: boolean } = {}): SiteVersion[] {
  const live = liveWorkerVersion(deployments);
  return newestWorkerVersions(items, opts.limit).map((v) => {
    const size = parseWorkerTag(v.annotations?.["workers/tag"]);
    const message = v.annotations?.["workers/message"];
    const ours = !!size || /^Published with BitPull/.test(message ?? "");
    return {
      id: v.id,
      ...(typeof v.number === "number" ? { number: v.number } : {}),
      at: v.metadata?.created_on ?? "",
      via: ours ? ("bitpull" as const) : ("other" as const),
      ...(opts.showAuthor && v.metadata?.author_email ? { by: v.metadata.author_email } : !ours && v.metadata?.source ? { by: v.metadata.source } : {}),
      ...(message && !ours ? { message: message.slice(0, 300) } : {}),
      ...(size ?? {}),
      live: v.id === live,
    };
  });
}

/** The version the latest deployment serves (with a split, the one with the biggest share). */
export const liveWorkerVersion = (deployments: WorkerDeployment[]) => [...(deployments[0]?.versions ?? [])].sort((a, b) => b.percentage - a.percentage)[0]?.version_id;

/** The newest versions, as many as a list shows. */
export function newestWorkerVersions<T extends WorkerVersionItem>(items: T[], limit = SITE_VERSIONS_SHOWN): T[] {
  return [...items]
    .sort((a, b) => (b.number ?? 0) - (a.number ?? 0) || String(b.metadata?.created_on ?? "").localeCompare(String(a.metadata?.created_on ?? "")))
    .slice(0, Math.max(1, Math.min(limit, SITE_VERSIONS_MAX)));
}

/**
 * Cloudflare's list may leave out the annotations (message and tag): the versions that will be shown get
 * them from their own detail, one call each, in parallel. A version whose detail fails just shows less.
 */
export async function fillWorkerAnnotations(items: WorkerVersionItem[], limit: number | undefined, get: (id: string) => Promise<{ annotations?: Record<string, string | undefined> } | null | undefined>) {
  await Promise.all(
    newestWorkerVersions(items, limit)
      .filter((v) => !v.annotations)
      .map(async (v) => {
        const d = await get(v.id).catch(() => null);
        if (d?.annotations) v.annotations = d.annotations;
      }),
  );
}
