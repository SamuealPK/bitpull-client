import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { allAgents } from "../src/allagents.js";
import { answering } from "../src/chats.js";

afterEach(() => answering.clear());

it("lists every agent of the app, wherever it works, those waiting for the person first", async () => {
  const root = mkdtempSync(join(tmpdir(), "bp-agents-"));
  const [site, film] = [join(root, "site"), join(root, "film")];
  for (const d of [site, film]) mkdirSync(d);
  writeFileSync(join(film, "film.json"), "{}");
  answering.set("c1", { since: 5 });
  let asked = 0;
  const ctx = { config: { token: "x" }, client: { loggedIn: true, cloud: async () => (asked++, { agents: [{ id: "k1", title: "Fix", status: "running", updated: 3 }] }) } } as never;
  const from = {
    sessions: [
      { id: "s1", folder: site, title: "Home page", status: "done", updated: 9 },
      { id: "s2", folder: film, title: "Fox", status: "running", updated: 7 },
      { id: "s3", folder: site, title: "Shop", status: "waiting", updated: 1 },
    ],
    tasks: [{ id: "t1", title: "News", since: 6 }],
    volo: { text: "open Notes", running: true },
  };
  await allAgents(ctx, from);
  await new Promise((r) => setTimeout(r, 10));
  const { agents } = await allAgents(ctx, from);
  expect(agents[0]).toMatchObject({ id: "s3", where: "project", project: "site", busy: true });
  expect(agents.at(-1)).toMatchObject({ id: "s1", busy: false });
  expect(Object.fromEntries(agents.map((a) => [a.id, a.where]))).toEqual({ s1: "project", s2: "video", s3: "project", c1: "chat", t1: "task", k1: "cloud", volo: "volo" });
  // The cloud is not asked at every look.
  expect(asked).toBe(1);
});
