import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error: the extension is plain JavaScript, loaded by Chrome.
import { RISKY_WORDS } from "../browser-extension/page.js";

describe("clicks the person approves in the browser extension (2026-12-07)", () => {
  it("covers saving, continuing and accepting, and Japanese and Korean too", () => {
    for (const w of ["Save", "Continue", "OK", "Accept all", "I agree", "Salva", "Continua", "Weiter", "保存", "購入する", "送信", "결제하기", "저장", "확인", "Pay now", "Elimina"]) expect(RISKY_WORDS.test(w), w).toBe(true);
    for (const w of ["Menu", "Search", "Next page", "Bookmark", "Okra recipes", "Savings guide", "Home"]) expect(RISKY_WORDS.test(w), w).toBe(false);
  });

  it("asks the person about buttons with only an icon", () => {
    const page = readFileSync(new URL("../browser-extension/page.js", import.meta.url), "utf8");
    expect(page).toMatch(/wordless \|\| risky\.test\(text\)/);
  });
});
