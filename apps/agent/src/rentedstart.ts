import type { RentedStartup } from "./client.js";
import { askOpenModel, type AgentContext } from "./tools.js";

/**
 * Rented GPUs started from the app's model picker (owner's request, 2026-11-30). The coordinator starts a
 * rented machine for a question that waits for it, as in the terminal: the picker sends a one-token first
 * question and follows its start (the same six steps "bitpull ask --rented" draws as bars). The state lives
 * in this process, so it survives switching chats and reloading the page.
 *
 * Money: the first question is paid like any other on a rented GPU (bought credits, for the seconds it runs
 * and its tokens). The machines are BitPull's and shared: nobody pays while one waits idle, and it switches
 * itself off after some minutes without questions. "Stop" therefore cancels a start that is still going.
 */
export type RentedState = "starting" | "ready" | "failed" | "stopped";

export interface RentedSession {
  model: string;
  state: RentedState;
  /** When the state last changed (ms). */
  since: number;
  startup?: RentedStartup;
  error?: string;
}

/** A ready machine is shown as ready for this long; after that the server's list says whether it is still on. */
export const READY_FOR_MS = 5 * 60_000;
/** The longest a start is followed (the server gives up on a machine not ready in 25 minutes). */
const START_WAIT_MS = 30 * 60_000;

type Ask = typeof askOpenModel;

export class RentedStarts {
  private sessions = new Map<string, RentedSession & { jobId?: string; stopping?: boolean }>();

  constructor(
    private ctx: AgentContext,
    private ask: Ask = askOpenModel,
    private now: () => number = Date.now,
  ) {}

  /** Every model started from this computer, as the picker draws them. */
  status(): { models: RentedSession[] } {
    const out: RentedSession[] = [];
    for (const [id, s] of this.sessions) {
      if ((s.state === "ready" && this.now() - s.since > READY_FOR_MS) || (s.state !== "starting" && this.now() - s.since > 60 * 60_000)) {
        this.sessions.delete(id);
        continue;
      }
      out.push({ model: s.model, state: s.state, since: s.since, ...(s.startup ? { startup: s.startup } : {}), ...(s.error ? { error: s.error } : {}) });
    }
    return { models: out };
  }

  /** Starts a rented GPU for a model, unless one is already starting from here. Returns at once. */
  start(model: string): RentedSession {
    const id = model.trim();
    if (!id || id.length > 300) throw new Error("Choose a model first.");
    // Already starting, or ready a moment ago: nothing is asked (and paid) again.
    const known = this.status().models.find((m) => m.model === id);
    if (known && (known.state === "starting" || known.state === "ready")) return known;
    const s: RentedSession & { jobId?: string; stopping?: boolean } = { model: id, state: "starting", since: this.now() };
    this.sessions.set(id, s);
    const mine = () => this.sessions.get(id) === s;
    this.ask(
      this.ctx,
      {
        messages: [{ role: "user", content: "Reply with OK." }],
        model: id,
        rented: true,
        maxTokens: 1,
        placement: "auto",
        onJob: (jobId) => {
          s.jobId = jobId;
          // Stopped while the question was being sent: cancelled now.
          if (s.stopping) void this.ctx.client.cancelJob(jobId).catch(() => {});
        },
        onStartup: (st) => {
          if (mine() && s.state === "starting") s.startup = st;
        },
      },
      START_WAIT_MS,
    ).then(
      () => {
        if (!mine() || s.stopping) return;
        s.state = "ready";
        s.since = this.now();
        delete s.startup;
      },
      (err: unknown) => {
        if (!mine() || s.stopping) return;
        s.state = "failed";
        s.since = this.now();
        s.error = (err as Error)?.message || String(err);
        delete s.startup;
      },
    );
    return this.view(id);
  }

  /** Cancels a start still going. A machine already on is not anyone's alone: it switches off by itself. */
  async stop(model: string): Promise<RentedSession> {
    const id = model.trim();
    const s = this.sessions.get(id);
    if (!s) return { model: id, state: "stopped", since: this.now() };
    const wasStarting = s.state === "starting";
    s.stopping = true;
    s.state = "stopped";
    s.since = this.now();
    delete s.startup;
    if (wasStarting && s.jobId) await this.ctx.client.cancelJob(s.jobId).catch(() => {});
    return this.view(id);
  }

  private view(id: string): RentedSession {
    return this.status().models.find((m) => m.model === id) ?? { model: id, state: "stopped", since: this.now() };
  }
}
