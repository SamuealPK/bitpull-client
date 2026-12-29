import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { deflateRawSync } from "node:zlib";
import { fromJsonl, fromTable, languageOf, keepExamples, makeExamples, examplesOf, parseCsv, supported, pieces, readTrainFile, savedExamples, toJsonl } from "../src/traindata.js";
import { trainMinutes } from "../src/modellab.js";
import { loadFor, trainingCard, UNSLOTH_SCRIPT } from "../src/unslothtrain.js";

/** A zip with one deflated file, as Word writes them. */
function zip(name: string, text: string): Buffer {
  const raw = Buffer.from(text), data = deflateRawSync(raw), n = Buffer.from(name);
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(n.length, 26);
  const dir = Buffer.alloc(46); dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(8, 10); dir.writeUInt32LE(data.length, 20); dir.writeUInt32LE(raw.length, 24); dir.writeUInt16LE(n.length, 28);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + n.length, 12); end.writeUInt32LE(30 + n.length + data.length, 16);
  return Buffer.concat([local, n, data, dir, n, end]);
}
/** A one-page PDF with the given lines. */
function pdf(lines: string[]): Buffer {
  const stream = `BT /F1 12 Tf 40 700 Td ${lines.map((l) => `(${l}) Tj 0 -16 Td`).join(" ")} ET`;
  const objs = ["<</Type/Catalog/Pages 2 0 R>>", "<</Type/Pages/Kids[3 0 R]/Count 1>>", "<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>", `<</Length ${stream.length}>>\nstream\n${stream}\nendstream`, "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"];
  let out = "%PDF-1.4\n";
  const at = objs.map((o, i) => { const p = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return p; });
  const x = out.length;
  out += `xref\n0 6\n0000000000 65535 f \n${at.map((p) => `${String(p).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<</Size 6/Root 1 0 R>>\nstartxref\n${x}\n%%EOF`;
  return Buffer.from(out, "latin1");
}

describe("teaching from documents", () => {
  it("reads PDF, Word, tables and ready examples", async () => {
    const p = await readTrainFile("hours.pdf", pdf(["The shop opens at nine and closes at seven.", "On Sunday it is closed all day."]));
    expect(p.text).toContain("opens at nine");
    expect(p.text).toContain("closed all day");
    await expect(readTrainFile("scan.pdf", pdf([" "]))).rejects.toThrow("lab_pdf_scanned");
    await expect(readTrainFile("bad.pdf", Buffer.from("nothing"))).rejects.toThrow("lab_file_unreadable");
    const w = await readTrainFile("a.docx", zip("word/document.xml", "<w:document><w:p><w:r><w:t>Returns &amp; refunds</w:t></w:r></w:p><w:p><w:r><w:t>Within 30 days.</w:t></w:r></w:p></w:document>"));
    expect(w.text).toBe("Returns & refunds\nWithin 30 days.");
    await expect(readTrainFile("a.docx", Buffer.from("no"))).rejects.toThrow("lab_file_unreadable");
    await expect(readTrainFile("a.xlsx", Buffer.from("no"))).rejects.toThrow("lab_file_kind");
    expect(fromTable(parseCsv('Domanda;Risposta\n"Quando; aprite?";"Alle ""nove"""\n')).examples).toEqual([{ q: "Quando; aprite?", a: 'Alle "nove"' }]);
    expect(fromTable(parseCsv("name,price,colour\nLamp,20,red\n")).text).toBe("name: Lamp; price: 20; colour: red");
    const odd = '{"prompt":"p","chosen":"c","rejected":"r"}';
    const j = fromJsonl(`{"messages":[{"role":"user","content":"a"},{"role":"assistant","content":"b"}]}\n${odd}`);
    expect(j[0]).toEqual({ q: "a", a: "b" });
    expect(toJsonl(j).split("\n")[1]).toBe(odd);
    expect(() => fromJsonl('{"text":"x"}\nnope')).toThrow("line 2");
  });

  it("keeps the rows of one shape, and cuts long texts without losing words", () => {
    expect(toJsonl([{ a: "Only a text." }])).toBe('{"text":"Only a text."}');
    const mixed = toJsonl([{ q: "Q", a: "A" }, { a: "Opening hours.\nFrom nine." }]).split("\n").map((l) => JSON.parse(l));
    expect(mixed.every((r) => r.messages?.length === 2)).toBe(true);
    const text = Array.from({ length: 400 }, (_, i) => `Sentence number ${i} is here.`).join(" ");
    const cut = pieces(text);
    expect(Math.max(...cut.map((c) => c.length))).toBeLessThanOrEqual(2201);
    expect(cut.join(" ").match(/number \d+/g)).toHaveLength(400);
  });

  it("knows the language of a text", () => {
    expect(languageOf("La garanzia dura tre anni su tutte le lampade e un anno sui cavi. Per attivarla si scrive il numero di serie.")).toBe("Italian");
    expect(languageOf("The shop is open in the morning and closed on Sunday.")).toBe("English");
    expect(languageOf("El pedido se paga en la tienda y los gastos no se devuelven.")).toBe("Spanish");
    expect(languageOf("商店早上九点开门")).toBe("Chinese");
    expect(languageOf("XJ-9 4000 K")).toBeNull();
  });

  it("drops the answers that are not in the text", () => {
    const text = "Il negozio apre alle 9:30. I resi si accettano entro 45 giorni dalla consegna. 商店早上九点开门，晚上七点关门。";
    expect(supported("Si accettano resi entro 45 giorni.", text)).toBe(true);
    expect(supported("Il negozio accetta pagamenti in contanti e carte di credito.", text)).toBe(false);
    expect(supported("商店早上九点开门，晚上七点关门", text)).toBe(true);
    expect(supported("可以使用信用卡或者现金付款购买", text)).toBe(false);
  });

  const until = async (id: string) => { for (let i = 0; i < 200 && (await examplesOf(id))?.state === "running"; i++) await new Promise((r) => setTimeout(r, 10)); return (await examplesOf(id))!; };
  const doc = { name: "a.txt", data: Buffer.from("The shop opens at nine. ".repeat(30)) };
  it("writes the examples with a model here, adds files to what was corrected, and uses the texts when no model can", async () => {
    const asked: string[] = [];
    const http = (async (u: URL | string, init?: RequestInit) => {
      if (String(u).endsWith("/api/tags")) return Response.json({ models: [{ name: "small", size: 1 }, { name: "large", size: 9 }, { name: "nomic-embed-text", size: 99 }] });
      const b = JSON.parse(String(init!.body));
      asked.push(b.model);
      if ("think" in b) return new Response("this model does not support thinking", { status: 400 });
      return Response.json({ message: { content: JSON.stringify({ examples: [{ question: "When?", answer: "At nine." }] }) } });
    }) as typeof fetch;
    await makeExamples({ ollamaUrl: "http://x", model: "m1", files: [doc] }, http);
    expect((await until("m1")).examples).toEqual([{ q: "When?", a: "At nine." }]);
    expect(new Set(asked)).toEqual(new Set(["large"]));
    await keepExamples("m1", [{ q: "When?", a: "At ten." }]);
    await makeExamples({ ollamaUrl: "http://x", model: "m1", files: [doc] }, http);
    // The same question again: the person's correction stays.
    expect((await until("m1")).examples).toEqual([{ q: "When?", a: "At ten." }]);
    expect(await savedExamples("m1")).toContain("At ten.");
    const none = (async () => { throw new Error("off"); }) as unknown as typeof fetch;
    const job = await makeExamples({ ollamaUrl: "http://x", model: "m2", files: [doc] }, none);
    expect(job).toMatchObject({ state: "done", writer: null });
    expect(job.examples[0]!.a).toContain("opens at nine");
  });
});

describe("Unsloth on every card it knows", () => {
  const on = (name: string, os: NodeJS.Platform = "linux", memoryMb = 16_000) => trainingCard([{ name, memoryMb }], os, "x64");
  it("picks the PyTorch made for the card, and leaves Macs and unknown cards to the other way", () => {
    expect(on("NVIDIA GeForce RTX 4070")?.maker).toBe("nvidia");
    expect(on("AMD Radeon RX 9070 XT", "win32")?.torch.join(" ")).toContain("2.11.0+rocm7.14.0");
    expect(on("AMD Radeon RX 9070 XT")?.torch.join(" ")).toContain("2.11.0+rocm7.14.1");
    expect(on("AMD Radeon RX 7800 XT")?.torch.join(" ")).toContain("gfx1100");
    expect(on("AMD Radeon 8060S Graphics", "win32")?.torch.join(" ")).toContain("gfx1151");
    expect(on("Intel(R) Arc(TM) B580 Graphics", "win32")).toMatchObject({ maker: "intel" });
    expect(on("AMD Radeon RX 580")).toBeNull();
    expect(on("Intel(R) UHD Graphics 770")).toBeNull();
    expect(trainingCard([{ name: "Apple M2" }], "darwin", "arm64")).toBeNull();
    expect(trainingCard([{ name: "AMD Radeon RX 7800 XT", memoryMb: 16_000 }, { name: "NVIDIA RTX 3060", memoryMb: 12_000 }], "linux", "x64")?.maker).toBe("nvidia");
  });
  it("loads the base whole, in 4 bits, or says it does not fit", () => {
    expect(loadFor(3e9, 16_000)).toBe("16bit");
    expect(loadFor(16e9, 12_000)).toBe("4bit");
    expect(loadFor(64e9, 8_000)).toBeNull();
  });
  it("reads every usual shape of rows", () => {
    const dir = mkdtempSync(join(tmpdir(), "bp-us-"));
    writeFileSync(join(dir, "u.py"), UNSLOTH_SCRIPT);
    writeFileSync(join(dir, "t.py"), `from u import text_of
class T:
    eos_token = "<e>"
    chat_template = "x"
    def apply_chat_template(self, m, tokenize): return "|".join(x["role"] + "=" + x["content"] for x in m)
class P:
    eos_token = "<e>"
for r in [{"messages": [{"role": "user", "content": "q"}, {"role": "assistant", "content": "a"}]}, {"conversations": [{"from": "human", "value": "q"}, {"from": "gpt", "value": "a"}]}, {"instruction": "q", "output": "a"}, {"prompt": "q", "completion": "a"}]:
    assert text_of(r, T()) == "user=q|assistant=a", r
assert text_of({"text": "z"}, T()) == "z<e>"
assert text_of({"prompt": "q", "response": "a"}, P()) == "user: q\\nassistant: a<e>"
print("fine")
`);
    let py = "python3";
    try { execFileSync(py, ["--version"]); } catch { py = "python"; }
    expect(execFileSync(py, [join(dir, "t.py")]).toString()).toContain("fine");
  });
  it("gives longer times to slower places", () => {
    const work = { params: 1.5e9, tokens: 60_000, setup: 10 };
    expect(trainMinutes({ ...work, on: "cpu" })[1]).toBeGreaterThan(trainMinutes({ ...work, on: "nvidia" })[1]);
  });
});
