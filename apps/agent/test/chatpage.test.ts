import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const page = readFileSync(join(__dirname, "../ui/index.html"), "utf8");
const code = page.slice(page.indexOf("// renderMd:start"), page.indexOf("// renderMd:end"));
const { renderMd, safeMedia } = new Function(`${code}; return { renderMd, safeMedia };`)() as { renderMd: (s: string) => string; safeMedia: (s: string) => boolean };

const logic = page.slice(page.indexOf("// chatlogic:start"), page.indexOf("// chatlogic:end"));
const chat = new Function(`${logic}; return { attachmentPlan, modelFor, noModelReason, fileKind, looksLikeText, wavBytes, modelTask, chatSuggestions };`)() as any;
const model = (tasks: string[], extra = {}) => ({ name: "m", tasks, available: true, ...extra });
const image = { kind: "image", base64: "I" };
const audio = { kind: "audio", base64: "A" };
const video = { kind: "video", frames: ["F1", "F2"], audio: "V" };

describe("what the chat does with an attachment", () => {
  it("sends each kind only to a model that can use it", () => {
    expect(chat.attachmentPlan(model(["vision"]), [image, image])).toEqual({ task: "vision", files: ["I", "I"], need: null });
    expect(chat.attachmentPlan(model(["ocr"]), [image])).toMatchObject({ task: "ocr", files: ["I"] });
    expect(chat.attachmentPlan(model(["upscale"]), [image, image]).files).toHaveLength(1);
    expect(chat.attachmentPlan(model(["stt"]), [audio])).toEqual({ task: "stt", files: ["A"], need: null });
    expect(chat.attachmentPlan(model(["chat"]), [{ kind: "text", text: "x" }])).toEqual({ task: "chat", files: [], need: null });
  });

  it("says what is missing instead of ignoring the file", () => {
    expect(chat.attachmentPlan(model(["chat"]), [image]).need).toBe("vision");
    expect(chat.attachmentPlan(model(["chat"]), [audio]).need).toBe("stt");
    expect(chat.attachmentPlan(model(["chat"], { paid: true }), [image]).need).toBe("paid");
    expect(chat.attachmentPlan(model(["vision"]), [image, audio]).need).toBe("mix");
    expect(chat.attachmentPlan(model(["stt"]), [audio, audio]).need).toBe("mix");
  });

  it("uses the frames of a video with a model that sees, and its sound with one that listens", () => {
    expect(chat.attachmentPlan(model(["vision"]), [video])).toMatchObject({ task: "vision", files: ["F1", "F2"] });
    expect(chat.attachmentPlan(model(["stt"]), [video])).toMatchObject({ task: "stt", files: ["V"] });
    expect(chat.attachmentPlan(model(["stt"]), [{ ...video, audio: null }]).need).toBe("vision");
  });

  it("proposes only a model that is really usable", () => {
    const off = model(["vision"], { available: false });
    const on = model(["vision"], { key: "on" });
    expect(chat.modelFor("vision", [off, on])).toBe(on);
    expect(chat.modelFor("vision", [off])).toBeNull();
    expect(chat.modelFor("paid", [on])).toBeNull();
  });

  it("recognises files by what they are, and never takes binary files for text", () => {
    expect(chat.fileKind("a.mp3", "")).toBe("audio");
    expect(chat.fileKind("a.bin", "video/mp4")).toBe("unreadable");
    expect(chat.fileKind("a.MOV", "")).toBe("video");
    expect(chat.fileKind("a.HEIC", "")).toBe("image");
    expect(chat.fileKind("a.pdf", "application/pdf")).toBe("unreadable");
    expect(chat.fileKind("main.rs", "")).toBe("text");
    expect(chat.looksLikeText(new TextEncoder().encode("ciao"))).toBe(true);
    expect(chat.looksLikeText(new Uint8Array([1, 0, 2]))).toBe(false);
  });

  it("writes a WAV the speech models accept", () => {
    const w = chat.wavBytes(new Float32Array([0, 1, -1, 2]), 16000) as Uint8Array;
    const v = new DataView(w.buffer);
    expect(String.fromCharCode(...w.slice(0, 4))).toBe("RIFF");
    expect([v.getUint16(22, true), v.getUint32(24, true), v.getUint16(34, true), w.length]).toEqual([1, 16000, 16, 52]);
    expect(v.getInt16(46, true)).toBe(32767);
    expect(v.getInt16(50, true)).toBe(32767);
  });

  it("explains an empty list with the real reason", () => {
    expect(chat.noModelReason({ groupState: "waiting", computersOnline: 2 })).toBe("chat.none.group");
    expect(chat.noModelReason({ computersOnline: 0 })).toBe("chat.none.offline");
    expect(chat.noModelReason({ computersOnline: 1, hasCommunity: true, balance: 0 })).toBe("chat.none.credits");
    expect(chat.noModelReason({ computersOnline: 1, hasPaid: true, balance: 3 })).toBe("chat.none.paid");
    expect(chat.noModelReason({ computersOnline: 1, balance: 3 })).toBe("chat.none.empty");
  });

  it("suggests only what the chosen model can really do, at most three", () => {
    expect(chat.chatSuggestions(null)).toEqual([]);
    expect(chat.chatSuggestions(model(["chat"]))).toEqual(["write", "code"]);
    expect(chat.chatSuggestions(model(["chat", "vision"]))).toEqual(["photo", "write", "code"]);
    expect(chat.chatSuggestions(model(["image"], { paid: true }))).toEqual(["image"]);
    expect(chat.chatSuggestions(model(["stt"]))).toEqual(["audio"]);
    expect(chat.chatSuggestions(model(["tts"]))).toEqual(["speak"]);
    expect(chat.chatSuggestions(model(["chat", "vision", "translate", "image"]))).toHaveLength(3);
  });

  it("every chat suggestion is translated, with the text it starts from", () => {
    const en = JSON.parse(readFileSync(join(__dirname, "../ui/i18n/en.json"), "utf8"));
    for (const k of ["image", "photo", "audio", "speak", "music", "translate", "write", "code"]) expect(en[`chat.suggest.${k}`], k).toBeTruthy();
    for (const k of ["image", "speak", "music", "translate", "write", "code"]) expect(typeof en[`chat.suggest.${k}.fill`], k).toBe("string");
  });

  it("the file picker never hides files: what can be used is decided afterwards, with a reason", () => {
    expect(page).toMatch(/<input type="file" id="chat-file" multiple hidden>/);
    expect(page).not.toMatch(/chat-file"\)\.accept/);
  });
});

describe("what a model writes in the chat", () => {
  it("is formatted", () => {
    expect(renderMd("# Title\n**bold** and `code`\n- one\n- two")).toBe("<h3>Title</h3><p><strong>bold</strong> and <code>code</code></p><ul><li>one</li><li>two</li></ul>");
    expect(renderMd("```js\nlet a = 1 < 2;\n```")).toBe("<pre><code>let a = 1 &lt; 2;\n</code></pre>");
    // A page the model wrote is marked for the preview, and still shown only as escaped text here.
    expect(renderMd("```html\n<h1 onclick=x>Hi</h1>\n```")).toBe('<pre class="pv-code"><code>&lt;h1 onclick=x&gt;Hi&lt;/h1&gt;\n</code></pre>');
    expect(renderMd("```\n<svg viewBox='0 0 1 1'></svg>\n```")).toContain('<pre class="pv-code">');
    expect(renderMd("```python\nprint('<html>')\n```")).not.toContain("pv-code");
  });

  it("can never become code in the page, which holds the app's key", () => {
    for (const attack of [
      "<img src=x onerror=alert(1)>",
      "<script>alert(1)</script>",
      "```\n</code></pre><script>alert(1)</script>\n```",
      "- <svg onload=alert(1)>",
      '[x](https://a.b/"onmouseover="alert(1))',
      "[x](javascript:alert(1))",
      "# <iframe src=//evil>",
    ]) {
      const html = renderMd(attack);
      expect(html).not.toMatch(/<(img|script|svg|iframe)/i);
      expect(html).not.toMatch(/href="javascript/i);
      expect(html).not.toMatch(/"\s*onmouseover=/i);
    }
  });

  it("shows only pictures and sounds, never another kind of link", () => {
    expect(safeMedia("data:image/png;base64,AAAA")).toBe(true);
    expect(safeMedia("data:audio/wav;base64,AAAA")).toBe(true);
    expect(safeMedia("data:text/html;base64,AAAA")).toBe(false);
    expect(safeMedia("data:image/svg+xml;base64,AAAA")).toBe(false);
    expect(safeMedia("https://evil.example/x.png")).toBe(false);
    expect(safeMedia('data:image/png;base64,AA"onerror="x')).toBe(false);
  });
});

describe("what the chat page sends", () => {
  it("never sends an empty value the app would refuse", () => {
    expect(page).not.toMatch(/file: file && file\.base64/);
    expect(page).toMatch(/files: files\.length \? files : undefined/);
  });
});
