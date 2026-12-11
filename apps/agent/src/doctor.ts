import { arch, platform } from "node:os";
import { requirementsFor, type Os, type Requirement } from "@bitpull/core";
import type { Config } from "./config.js";
import { toolStatus } from "./integrations.js";
import { availableRuntimes, atLeast, MIN_NVIDIA_TOOLKIT, nvidiaToolkitVersion } from "./sandbox.js";
import { setupStatus } from "./setup.js";

export interface DoctorItem extends Requirement {
  status: "ok" | "missing" | "not_running" | "not_available";
  /** What is wrong, in plain words, when the status is not ok. */
  problem: string | null;
}

/**
 * Everything BitPull needs on this computer, required and optional, with what is installed now
 * and the next commands to run. Shown by "bitpull doctor", the dashboard API and the MCP tools,
 * so a person or their AI assistant can finish the setup step by step.
 */
export async function doctor(cfg: Config) {
  const os = platform() as Os;
  const st = await setupStatus(cfg.ollamaUrl);
  const tools = await toolStatus().catch(() => []);
  const reqs = requirementsFor(os, arch() === "arm64" ? "arm64" : "x64");
  // Linux: which Docker runs the jobs, since only gVisor, Kata or rootless Docker take other people's (2026-12-07).
  const runtimes = os === "linux" && st.docker.running ? await availableRuntimes().catch(() => []) : [];
  const strong = runtimes.some((r) => !r.sharedKernel);
  const toolkit = os === "linux" && st.nvidia ? await nvidiaToolkitVersion().catch(() => null) : null;
  const toolkitOld = toolkit && !atLeast(toolkit, MIN_NVIDIA_TOOLKIT) ? `NVIDIA Container Toolkit ${toolkit} has a known flaw (CVE-2025-23266) that lets a job's image take over this computer: graphics-card jobs stay off until you update it to ${MIN_NVIDIA_TOOLKIT} or later (sudo apt-get install --only-upgrade nvidia-container-toolkit, or sudo dnf upgrade nvidia-container-toolkit), then restart Docker.` : null;
  const PLAIN = "Plain Docker shares this computer's kernel with root's power: it runs only your own jobs. To lend container jobs to others, install gVisor (bitpull install gvisor) or switch to rootless Docker (bitpull install docker).";
  const items: DoctorItem[] = reqs.map((r) => {
    const item = (status: DoctorItem["status"], problem: string | null = null): DoctorItem => ({ ...r, status, problem });
    switch (r.id) {
      case "bitpull":
        return item("ok");
      case "account":
        return cfg.token ? item("ok") : item("missing", "Not logged in.");
      case "docker":
        return st.docker.running ? (st.docker.problem ? item("not_running", st.docker.problem) : os === "linux" && runtimes.length && !strong ? item("ok", PLAIN) : item("ok")) : st.docker.installed ? item("not_running", st.docker.problem ?? "Docker is installed but its engine is not running: start Docker Desktop.") : item("missing", st.docker.problem);
      case "gvisor":
        return runtimes.some((r) => r.runtime === "gvisor" || r.runtime === "kata") ? item("ok") : item("missing", strong ? "Not needed: rootless Docker already keeps other people's jobs off your kernel." : null);
      case "apple-container":
        return st.appleContainer.installed ? item("ok") : item("missing");
      case "ollama":
        return st.ollama.running ? item("ok") : st.ollama.installed ? item("not_running", "Ollama is installed but not running: open the Ollama app or run `ollama serve`.") : item("missing");
      case "lemonade":
        return !st.lemonade.supported ? item("not_available") : st.lemonade.running ? item("ok") : st.lemonade.installed ? item("not_running", st.lemonade.error ?? "The engine is installed but did not start.") : item("missing");
      case "blender":
        return st.blender.installed ? (st.blender.version && st.blender.version !== st.blender.wanted ? item("ok", `Blender ${st.blender.version} is installed; BitPull renders with ${st.blender.wanted}: a scene saved with a newer version may look different.`) : item("ok")) : item("missing");
      case "nvidia-driver":
        return st.nvidia ? (toolkitOld ? item("not_running", toolkitOld) : item("ok")) : item("missing", "No NVIDIA card or driver found (not needed for AMD or Intel graphics).");
      case "ai-tool":
        return tools.some((t) => t.connected) ? item("ok") : item("missing", tools.some((t) => t.installed) ? `Installed but not connected: ${tools.filter((t) => t.installed).map((t) => t.id).join(", ")}` : "No AI tool found on this computer.");
    }
  });
  const missingRequired = items.filter((i) => i.level === "required" && i.status !== "ok");
  return {
    computer: { os, arch: arch(), ramGb: st.ramGb },
    ready: missingRequired.length === 0,
    lending: { enabled: cfg.lending.enabled, paused: cfg.lending.paused },
    items,
    installedModels: { ollama: st.ollama.models, lemonade: st.lemonade.models },
    /** Open models this computer can download, with size, memory needed and whether they fit. */
    models: st.openModels.map((m) => ({ id: m.id, name: m.name, tasks: m.tasks, runtime: m.runtime, sizeGb: m.sizeGb, minRamGb: m.minRamGb, license: m.license, available: m.available, fits: m.fits, recommended: !!m.recommended })),
    aiTools: tools.map((t) => ({ id: t.id, name: t.name, installed: t.installed, connected: t.connected })),
    nextSteps: [
      ...missingRequired.flatMap((i) => i.install),
      ...items.filter((i) => i.level === "optional" && i.status === "not_running" && i.problem).map((i) => `# ${i.name}: ${i.problem}`),
    ],
  };
}
