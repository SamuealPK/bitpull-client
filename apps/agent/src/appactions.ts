import { maskSecrets } from "@bitpull/core";
import { z } from "zod";
import { actionByName, APP_ACTIONS, decide, type AppAction, type RouteCall, type Source } from "./actions.js";
import { forModel } from "./assistant.js";
import { ASKED_RULE } from "./consent.js";

/**
 * Everything the app does, for every AI of BitPull (owner, 2026-12-23: "from any point of the app"): the agents of
 * Projects and of the Video page, and Volo. The same list and the same rule as the chat: reading runs at once, a change
 * runs or asks as the place decides, and what costs credits, publishes or opens the computer always waits for the person.
 */

/** They belong to the chat's own page, or are the rule itself. */
const NOT_HERE = new Set(["chat_page_show", "chat_page_look", "chat_page_scroll", "chat_page_console", "chat_page_click", "chat_page_type", "grant_task_permission"]);
export const appAction = (name: string): AppAction | undefined => {
  const a = actionByName(name.replace(/^bitpull_/, ""));
  return a && !NOT_HERE.has(a.name) ? a : undefined;
};

const words = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2);

/** The actions that match some words, with what they take; without words, only the names. */
export function findActions(find = "", max = 12): string {
  const all = APP_ACTIONS.filter((a) => !NOT_HERE.has(a.name));
  const names = `All the actions: ${all.map((a) => a.name).join(", ")}`;
  const exact = appAction(find.trim());
  const q = words(find);
  const hits = exact
    ? [exact]
    : all
        .map((a) => ({ a, n: q.reduce((n, w) => n + (words(a.name).some((x) => x.startsWith(w) || w.startsWith(x)) ? 3 : 0) + (a.description.toLowerCase().includes(w) ? 1 : 0), 0) }))
        .filter((x) => x.n > 0)
        .sort((x, y) => y.n - x.n)
        .slice(0, max)
        .map((x) => x.a);
  if (!hits.length) return names;
  return `${ASKED_RULE}\n\n` + hits
    .map((a) => {
      const schema = z.toJSONSchema(a.input, { unrepresentable: "any", io: "input" }) as { properties?: object; required?: string[] };
      return `${a.name}: ${a.description}\n  arguments: ${JSON.stringify(schema.properties ?? {})}${schema.required?.length ? ` required: ${schema.required.join(", ")}` : ""}`;
    })
    .join("\n\n");
}

export interface AppStep {
  action: AppAction;
  args: Record<string, unknown>;
  /** What it will really do or cost, when the action can say it. */
  what: string | null;
}

/**
 * Runs one action. `ask` shows the step to the person and answers yes, no, or null when nobody answered in time.
 * What comes back is text for the model: never a secret, and nothing personal for a model on another computer.
 */
export async function runAppAction(
  request: { name: string; arguments?: unknown },
  call: RouteCall,
  o: { source: Source; auto: boolean; ask: (step: AppStep) => Promise<boolean | null>; /** The person already wrote to do this very step (consent.ts). */ asked?: (step: AppStep) => boolean; readOnly?: boolean },
): Promise<string> {
  const action = appAction(request.name);
  if (!action) return `error: BitPull has no action "${request.name.slice(0, 60)}". ${findActions(request.name)}`;
  const parsed = action.input.safeParse(request.arguments ?? {});
  if (!parsed.success) return `error: ${action.name} needs other arguments: ${parsed.error.issues.slice(0, 4).map((i) => `${i.path.join(".") || "arguments"} ${i.message}`).join("; ")}\n${findActions(action.name)}`;
  const args = parsed.data as Record<string, unknown>;
  if (o.readOnly && action.level !== "read") return "plan mode: nothing may change now.";
  // The person's account and files are not read by a model on a stranger's computer.
  if (action.level === "read" && o.source === "community") return "error: a model on another person's computer cannot read the person's app. Say so: they can choose a model of their own or a paid one.";
  let how: "click" | "auto" = "auto";
  if (decide(action, args, o.source, o.auto) === "propose") {
    const what = action.describe ? await action.describe(args, call).catch(() => null) : null;
    const yes = (o.source !== "community" && o.asked?.({ action, args, what })) || (await o.ask({ action, args, what }));
    if (yes === null) return `Not done: ${action.name} waits for the person's yes in BitPull, and nobody answered in time. Tell them, then ask again.`;
    if (!yes) return `The person refused ${action.name}. Do not try again unless they ask you to.`;
    how = "click";
  }
  try {
    const out = forModel((await action.run(args, call, how)) ?? { ok: true }, o.source);
    return maskSecrets(typeof out === "string" ? out : JSON.stringify(out)).slice(0, action.resultChars ?? 20_000);
  } catch (err) {
    return `error: ${maskSecrets((err as Error).message).slice(0, 500)}`;
  }
}
