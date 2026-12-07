// What BitPull's extension runs inside a page (through the browser's debugger, in the page's own world):
// reading it, and finding what a click or a key would touch. Kept as plain functions that are turned into
// source text, so nothing is fetched from anywhere. Every check that protects the person lives here too.

/** Words of buttons whose click could send, buy, publish, sign or delete: such a click waits for the person. */
export const RISKY_WORDS = /(?:^|[^\p{L}])(?:buy|order|pay|checkout|purchase|subscribe|donate|send|submit|publish|post|tweet|share|delete|remove|confirm|sign|transfer|book|reserve|apply|place order|save|continue|ok|accept|agree|allow|approve|authori[sz]e|finish|salva|salvare|continua|accetta|consenti|autorizza|guardar|continuar|aceptar|permitir|enregistrer|continuer|accepter|autoriser|speichern|weiter|akzeptieren|zulassen|genehmigen|salvar|aceitar|simpan|lanjutkan|terima|setuju|acquista|acquistare|compra|paga|pagare|ordina|ordinare|invia|inviare|pubblicare|eliminare|confermare|pubblica|elimina|conferma|firma|prenota|iscriviti|comprar|pagar|enviar|publicar|eliminar|confirmar|acheter|payer|envoyer|publier|supprimer|confirmer|kaufen|bezahlen|senden|veröffentlichen|löschen|bestätigen|bestellen|excluir|beli|bayar|kirim|hapus|terbitkan|konfirmasi)(?![\p{L}])|купить|оплатить|отправить|удалить|опубликовать|подтвердить|заказать|购买|支付|付款|发送|提交|发布|删除|确认|下单|खरीदें|भुगतान|भेजें|हटाएँ|पुष्टि|شراء|ادفع|دفع|إرسال|ارسال|نشر|حذف|تأكيد|কিনুন|পরিশোধ|পাঠান|মুছুন|নিশ্চিত|সংরক্ষণ|চালিয়ে যান|сохранить|продолжить|принять|разрешить|保存|继续|接受|同意|允许|購入|注文|支払|送信|削除|確定|確認|投稿|公開|予約|続行|許可|구매|결제|주문|전송|보내기|삭제|확인|저장|게시|예약|동의|계속|허용|सहेजें|जारी रखें|स्वीकार|حفظ|متابعة|موافق|قبول|السماح/iu;

/** Reads the page: its text, and its controls with a ref each (data-bitpull-ref). Runs in the page. */
export function readPage() {
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
  };
  // What the person reads next to it first: its own label, then what is written on it, the name last.
  const label = (el) => {
    const forIt = (el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`)) || el.closest("label");
    const t = el.getAttribute("aria-label") || (forIt && forIt !== el ? forIt.innerText : "") || el.getAttribute("placeholder") || el.innerText || (el.type === "password" ? "" : el.value) || el.getAttribute("title") || el.getAttribute("alt") || el.getAttribute("name") || "";
    return t.replace(/\s+/g, " ").trim().slice(0, 120);
  };
  const items = [];
  let n = 0;
  for (const el of document.querySelectorAll("a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=tab],[role=menuitem],[contenteditable=true],[onclick]")) {
    if (items.length >= 300 || !visible(el)) continue;
    const ref = el.getAttribute("data-bitpull-ref") || `e${++n}`;
    el.setAttribute("data-bitpull-ref", ref);
    const tag = el.tagName.toLowerCase();
    const type = el.getAttribute("type") || "";
    const item = { ref, tag, text: label(el) };
    if (type) item.type = type;
    if (tag === "a") item.href = el.href.slice(0, 200);
    if (type === "password") item.text = "(password field: typed only by the person)";
    if (/^cc-/.test(el.getAttribute("autocomplete") || "")) item.text = "(card field: typed only by the person)";
    items.push(item);
  }
  // Text the person would see; never the content of password fields.
  const text = (document.body ? document.body.innerText : "").replace(/\n{3,}/g, "\n\n").slice(0, 20000);
  return { url: location.href, title: document.title, text, elements: items, scrolled: Math.round(scrollY), height: Math.round(document.documentElement.scrollHeight) };
}

/**
 * What a ref is, where to click it, and whether the step must wait for the person. Runs in the page.
 * kind: "click", "type" (text into it) or "key" (a key in the focused element).
 */
export function target(ref, kind, key, riskySource) {
  const risky = new RegExp(riskySource, "iu");
  const el = ref ? document.querySelector(`[data-bitpull-ref="${CSS.escape(ref)}"]`) : document.activeElement;
  if (!el || el === document.body) return { found: false };
  el.scrollIntoView({ block: "center", inline: "center" });
  const r = el.getBoundingClientRect();
  const tag = el.tagName.toLowerCase();
  const type = (el.getAttribute("type") || "").toLowerCase();
  const forIt = (el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`)) || el.closest("label");
  const text = (el.getAttribute("aria-label") || (forIt && forIt !== el ? forIt.innerText : "") || el.getAttribute("placeholder") || el.innerText || (type === "password" ? "" : el.value) || el.getAttribute("title") || el.getAttribute("name") || "").replace(/\s+/g, " ").trim().slice(0, 80);
  const what = `${tag === "a" ? "link" : tag === "input" || tag === "textarea" || tag === "select" ? "field" : tag === "button" || el.getAttribute("role") === "button" ? "button" : tag} "${text || type || ref}"`;
  const secret = type === "password" || /^cc-|one-time-code/.test(el.getAttribute("autocomplete") || "") || /card.?number|cvc|cvv|iban/i.test(`${el.name || ""} ${el.id || ""}`);
  const form = el.closest("form");
  let needsPerson = false;
  // A button with no words on it (only an icon) may do anything: the person looks at it first.
  const buttonLike = tag === "button" || el.getAttribute("role") === "button" || (tag === "input" && /^(button|image|submit)$/.test(type));
  const wordless = buttonLike && !text.replace(/[^\p{L}\p{N}]/gu, "");
  if (kind === "click") needsPerson = type === "submit" || (tag === "button" && form && (el.getAttribute("type") || "submit") === "submit") || wordless || risky.test(text);
  if (kind === "key" && key === "Enter") needsPerson = !!form || risky.test(text);
  return { found: true, x: r.left + r.width / 2, y: r.top + r.height / 2, what, secret, needsPerson, editable: tag === "input" || tag === "textarea" || el.isContentEditable };
}

export function focusAndClear(ref) {
  const el = document.querySelector(`[data-bitpull-ref="${CSS.escape(ref)}"]`);
  if (!el) return false;
  el.focus();
  if ("value" in el) {
    el.value = "";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  } else if (el.isContentEditable) el.textContent = "";
  return true;
}
