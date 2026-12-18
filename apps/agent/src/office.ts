import { cpus, totalmem } from "node:os";
import type { Capacity, OfficeRule } from "./client.js";
import type { Config, LendingRules } from "./config.js";
import { communitySafe, dockerMemoryMb, nativePlatform, sandboxPlatforms, selectSandbox, type Sandbox } from "./sandbox.js";
import { lendingAllowed } from "./worker.js";

/**
 * The office's power (BitPull Business, owner's decision, 2026-12-17): the computers of a company's people do their
 * colleagues' heavy work (renders, training, jobs in a container), as the IT people chose: which computers, when, how
 * much. Nothing leaves the company and nothing costs credits. Whoever uses the computer comes first: with "only when
 * free" the work stops as soon as they come back. Pause, in the app, always works. Never a portable on its battery.
 */

/** Minutes without keyboard and mouse before a computer counts as free. */
const FREE_AFTER_MINUTES = 5;
const NIGHT: [number, number] = [20, 7];

/** The share of this computer colleagues may use. */
export function officeShare(rule: Pick<OfficeRule, "share">, total = { cpus: cpus().length, memoryMb: totalmem() / 1024 / 1024 }) {
  return { cpus: Math.max(1, Math.floor((total.cpus * rule.share) / 100)), memoryMb: Math.floor((total.memoryMb * rule.share) / 100) };
}

/** The same checks as for lending (disk, memory, heat, pause), with the IT people's hours instead of the person's. */
export function officeRules(lending: LendingRules, rule: OfficeRule): LendingRules {
  const share = officeShare(rule);
  return { ...lending, enabled: true, containers: true, onlyOnAc: true, idleMinutes: rule.when === "idle" ? FREE_AFTER_MINUTES : 0, hours: rule.when === "night" ? NIGHT : null, maxCpus: share.cpus, maxMemoryMb: share.memoryMb };
}

export const officeSandbox = async (cfg: Config): Promise<Sandbox | null> => (await selectSandbox(cfg.lending.sandbox)).sandbox;

/** Whether this computer can help now, and if not why: "sandbox" (no Docker or Apple Container), "computer_in_use"… */
export async function officeNow(cfg: Config, o: { allowed?: typeof lendingAllowed; sandbox?: (cfg: Config) => Promise<Sandbox | null> } = {}): Promise<{ ok: boolean; why?: string }> {
  if (!cfg.office) return { ok: false, why: "off" };
  const a = await (o.allowed ?? lendingAllowed)(officeRules(cfg.lending, cfg.office));
  if (!a.ok) return { ok: false, why: a.reason };
  // Colleagues' work is other people's code: plain Docker on Linux, which shares the system's kernel, is not enough.
  return communitySafe(await (o.sandbox ?? officeSandbox)(cfg)) ? { ok: true } : { ok: false, why: "sandbox" };
}

/** What the server hears: the share, never more than Docker itself has, and the systems its sandbox runs. */
export async function officeOffer(cfg: Config): Promise<NonNullable<Capacity["office"]>> {
  const share = officeShare(cfg.office!);
  const sandbox = await officeSandbox(cfg);
  const docker = sandbox?.cli === "docker" ? await dockerMemoryMb() : null;
  return { cpus: share.cpus, memoryMb: docker ? Math.min(share.memoryMb, Math.max(0, docker - 384)) : share.memoryMb, communityContainers: true, platforms: sandbox ? ((await sandboxPlatforms(sandbox).catch(() => [nativePlatform()])) as Capacity["platforms"]) : undefined };
}
