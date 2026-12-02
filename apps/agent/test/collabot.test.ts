import { describe, expect, it } from "vitest";
import { apply, ClientDoc, compose, replacement, SharedDoc, transform, type Op } from "../src/collabot.js";

/** A small random generator with a seed, so a failure can be repeated. */
function rng(seed: number) {
  let s = seed;
  return () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
}
function randomOp(text: string, r: () => number): Op {
  const at = Math.floor(r() * (text.length + 1));
  const removed = Math.floor(r() * Math.min(4, text.length - at + 1));
  const ins = r() < 0.7 ? "xyzé🙂\n".slice(0, 1 + Math.floor(r() * 5)) : "";
  return replacement(text.length, at, removed, ins);
}

describe("editing the same file together", () => {
  it("transform: both orders give the same text", () => {
    const r = rng(7);
    for (let n = 0; n < 3000; n++) {
      const s = "hello world, ciao mondo".slice(0, Math.floor(r() * 23));
      const a = randomOp(s, r);
      const b = randomOp(s, r);
      const [a1, b1] = transform(a, b);
      expect(apply(apply(s, a), b1)).toBe(apply(apply(s, b), a1));
    }
  });

  it("compose: one change equal to two", () => {
    const r = rng(11);
    for (let n = 0; n < 2000; n++) {
      const s = "abcdefghij".slice(0, Math.floor(r() * 10));
      const a = randomOp(s, r);
      const b = randomOp(apply(s, a), r);
      expect(apply(s, compose(a, b))).toBe(apply(apply(s, a), b));
    }
  });

  it("three people typing at once, messages arriving in any order: everybody ends with the same text", () => {
    for (let seed = 1; seed <= 60; seed++) {
      const r = rng(seed);
      const host = new SharedDoc("function hello() {\n  return 1;\n}\n");
      const toHost: { who: number; base: number; op: Op }[] = [];
      const inbox: { kind: "ack" | "op"; op?: Op; version: number }[][] = [[], [], []];
      const clients = [0, 1, 2].map((who) => new ClientDoc(host.text, 0, (base, op) => toHost.push({ who, base, op })));
      const step = () => {
        const pick = r();
        if (pick < 0.45) {
          const c = Math.floor(r() * 3);
          clients[c]!.local(randomOp(clients[c]!.text, r));
        } else if (pick < 0.75 && toHost.length) {
          const m = toHost.shift()!;
          const done = host.receive(m.base, m.op)!;
          expect(done).not.toBeNull();
          for (let c = 0; c < 3; c++) inbox[c]!.push(c === m.who ? { kind: "ack", version: done.version } : { kind: "op", op: done.op, version: done.version });
        } else {
          const c = Math.floor(r() * 3);
          const m = inbox[c]!.shift();
          if (m) m.kind === "ack" ? clients[c]!.ack(m.version) : clients[c]!.remote(m.op!, m.version);
        }
      };
      for (let i = 0; i < 300; i++) step();
      // Everything delivered.
      for (let guard = 0; guard < 10_000 && (toHost.length || inbox.some((x) => x.length)); guard++) {
        if (toHost.length) {
          const m = toHost.shift()!;
          const done = host.receive(m.base, m.op)!;
          for (let c = 0; c < 3; c++) inbox[c]!.push(c === m.who ? { kind: "ack", version: done.version } : { kind: "op", op: done.op, version: done.version });
        }
        for (let c = 0; c < 3; c++) {
          const m = inbox[c]!.shift();
          if (m) m.kind === "ack" ? clients[c]!.ack(m.version) : clients[c]!.remote(m.op!, m.version);
        }
      }
      for (const c of clients) expect(c.text).toBe(host.text);
    }
  });

  it("refuses changes that do not fit the text or come from the future", () => {
    const d = new SharedDoc("abc");
    expect(d.receive(1, [3, "x"])).toBeNull();
    expect(d.receive(0, [5, "x"])).toBeNull();
    expect(d.receive(0, [3, "x"])).toEqual({ op: [3, "x"], version: 1 });
  });
});

describe("the editor's copy of the merging", () => {
  it("gives the same results as the host's", async () => {
    const { readFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const src = await readFile(join(import.meta.dirname, "..", "ui", "ide.js"), "utf8");
    const start = src.indexOf("const OT = (() => {");
    const end = src.indexOf("})();", start) + 5;
    const OT = new Function(`${src.slice(start, end)}; return OT;`)() as { transform: typeof transform; compose: typeof compose; replacement: typeof replacement };
    const r = rng(5);
    for (let n = 0; n < 1000; n++) {
      const s = "the quick brown fox".slice(0, Math.floor(r() * 19));
      const a = randomOp(s, r);
      const b = randomOp(s, r);
      expect(OT.transform(a, b)).toEqual(transform(a, b));
      const c = randomOp(apply(s, a), r);
      expect(OT.compose(a, c)).toEqual(compose(a, c));
      expect(OT.replacement(10, 2, 3, "x")).toEqual(replacement(10, 2, 3, "x"));
    }
  });
});
