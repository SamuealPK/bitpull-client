/**
 * BitPull backend library for this app (runs on Cloudflare Workers, on BitPull's hosting).
 *
 * What the app gets, with no account to create:
 * - env.DB: the app's own SQL database (Cloudflare D1, SQLite). Tables come from db/migrations/*.sql.
 * - env.FILES: the app's own file storage (Cloudflare R2).
 * - sign-in: email and password, or "Continue with Google / GitHub" through BitPull.
 * - emails, sent by BitPull (no key in the app): sendEmail(env, { to, subject, html, text }), and the built-in
 *   "confirm your email" and "forgot password" emails, switched on or off by the owner in BitPull. Each email
 *   costs the app's owner a small amount of credits; they work once the app is published with BitPull.
 * - AI answers (a chatbot, a summary...), asked by BitPull with no key in the app, from the app's server only:
 *     const text = await ai.chat(env, { messages: [{ role: "user", content: "Hi" }], request });
 *     return new Response(await ai.stream(env, { messages, request }), { headers: { "content-type": "text/plain; charset=utf-8" } });
 *   Options: messages ([{ role: "user" | "assistant", content }], at most 50, 32,000 characters in all), system (the
 *   app's instructions), model ("fast", the default, or "balanced"), maxTokens (answer length, up to 4096), request (the
 *   visitor's request: BitPull limits questions per visitor per day). Paid by the app's OWNER with credits they
 *   bought, within a monthly limit they set; off until the owner turns "AI in the app" on in BitPull. On a refusal it
 *   throws an AiError with .code and .status: "site_ai_off", "site_ai_no_credits" (402), "site_ai_monthly_cap",
 *   "site_ai_daily_cap", "site_ai_visitor_limit", "site_ai_busy" (429), "site_ai_too_long", "ai_needs_publish"...
 *   and a short .message that can be shown to the visitor. Works once the app is published with BitPull.
 *   Pictures: const { image } = await ai.image(env, { prompt, size: "1024x1024", request }) (base64 PNG; same limits).
 *   Videos: const { id } = await ai.video(env, { prompt, seconds: 5, aspect: "16:9", request }) (1 to 10 seconds, 720p),
 *   then every few seconds const v = await ai.videoStatus(env, { id }) until v.status is "done" (v.video: base64 MP4)
 *   or "failed". A video takes one to a few minutes and costs more than a picture: keep it for what needs it.
 *   The law (EU AI Act, art. 50): a chatbot must tell visitors they are chatting with an AI: show a line such as
 *   "You are chatting with an AI assistant" next to it, before the first message, in the visitors' language.
 *
 * - scheduled tasks: cron.on("name", async (env, ctx) => { ... }) at the top of server/index.js registers a task; the
 *   owner chooses when it runs in BitPull (project ⋯ › Tools › Scheduled tasks: every 5+ minutes, hourly, daily or
 *   weekly, in a time zone), with "Run now". At most 10 tasks; each run is a normal Worker invocation.
 * - error reports: an uncaught error, or an answer 500+, shows in BitPull's "Backend" page (message, route, status;
 *   never the request's body). In a catch: await logError(env, err, request). Works once published with BitPull.
 *
 * Away from BitPull (the person's own Cloudflare account, or their own computer or server with run/run.mjs), nothing
 * above calls BitPull. The same functions use the owner's own keys, set as secrets or variables of the server:
 * - sign-in with email and password: always; Google: GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET; GitHub:
 *   GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET (the address to allow there: https://<the app>/auth/google/callback);
 * - emails: RESEND_API_KEY and EMAIL_FROM ("My app <hello@example.com>"); EMAIL_CONFIRM=1 also sends "confirm your email";
 * - AI: AI_API_KEY, AI_MODEL and, for a service other than OpenAI, AI_BASE_URL (any service with OpenAI's API, a model on
 *   the person's own computer too). Pictures: AI_IMAGE_MODEL. Voice: AI_SPEECH_MODEL. Videos need BitPull;
 * - scheduled tasks: CRON_TASKS, a JSON list such as [{"name":"report","schedule":{"kind":"daily","time":"08:00","tz":"Europe/Rome"}}].
 *
 * Keep this file as it is: BitPull may update it. Write the app's own routes in server/index.js.
 */

const enc = new TextEncoder();
const SESSION_DAYS = 30;
// "__Host-": only this exact site can set it (sites hosted side by side cannot plant a sign-in for it).
const COOKIE = "__Host-bp_session";
// While building, on http://localhost (no HTTPS), the plain name without Secure.
const DEV_COOKIE = "bp_session";

const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
const randomId = (bytes = 16) => b64u(crypto.getRandomValues(new Uint8Array(bytes)));
const sha256 = async (text) => b64u(await crypto.subtle.digest("SHA-256", enc.encode(text)));

/** A JSON answer. */
export const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", ...headers } });

async function passwordHash(password, salt) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  return b64u(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100000 }, key, 256));
}
function sameText(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

function cookieOf(request, name) {
  for (const part of (request.headers.get("cookie") || "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim() || null;
  }
  return null;
}
/** True only for local development over plain http (wrangler dev, the app's own preview). */
function localHttp(request) {
  const url = new URL(request.url);
  // On the person's own server without https (run/run.mjs says so), the plain cookie: the other one needs https.
  return url.protocol === "http:" && (globalThis.__bitpullHttp === true || url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]");
}
/** Away from BitPull: the owner's own keys are used (see the top of this file). In the preview on a computer, only if they are there. */
const outside = (env) => !env.BITPULL_URL && (env.SITE_ID !== "local" || !!(env.AI_API_KEY || env.AI_BASE_URL || env.RESEND_API_KEY));
const cookieName = (request) => (localHttp(request) ? DEV_COOKIE : COOKIE);
const sessionCookie = (request, token, maxAge) =>
  localHttp(request) ? `${DEV_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}` : `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

/** Requests that change something must come from the app's own pages (no other site can make them). */
export function sameOrigin(request) {
  if (request.method === "GET" || request.method === "HEAD") return true;
  const origin = request.headers.get("origin");
  return !origin || origin === new URL(request.url).origin;
}

async function startSession(request, env, userId) {
  const token = randomId(32);
  await env.DB.prepare("INSERT INTO _bp_sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").bind(await sha256(token), userId, Date.now() + SESSION_DAYS * 86400000).run();
  return sessionCookie(request, token, SESSION_DAYS * 86400);
}

/** The signed-in person, or null: { id, email, name }. */
export async function currentUser(request, env) {
  const token = cookieOf(request, cookieName(request));
  if (!token) return null;
  const row = await env.DB.prepare("SELECT u.id, u.email, u.name FROM _bp_sessions s JOIN _bp_users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?").bind(await sha256(token), Date.now()).first();
  return row ? { id: row.id, email: row.email, name: row.name } : null;
}

/** Too many tries for one key (an email address): ten per quarter of an hour. */
async function tooMany(env, key) {
  const now = Date.now();
  const row = await env.DB.prepare("SELECT count, since FROM _bp_attempts WHERE key = ?").bind(key).first();
  if (!row || now - row.since > 900000) {
    await env.DB.prepare("INSERT INTO _bp_attempts (key, count, since) VALUES (?, 1, ?) ON CONFLICT (key) DO UPDATE SET count = 1, since = excluded.since").bind(key, now).run();
    return false;
  }
  await env.DB.prepare("UPDATE _bp_attempts SET count = count + 1 WHERE key = ?").bind(key).run();
  return row.count >= 10;
}

/** Checks a sign-in token from BitPull: signed for this site, not expired, used once. */
async function readToken(env, token) {
  const [payload, sig] = String(token || "").split(".");
  if (!payload || !sig) return null;
  const key = await crypto.subtle.importKey("raw", enc.encode(env.AUTH_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  if (!(await crypto.subtle.verify("HMAC", key, fromB64u(sig), enc.encode(payload)))) return null;
  const p = JSON.parse(new TextDecoder().decode(fromB64u(payload)));
  if (p.site !== env.SITE_ID || !(p.exp > Date.now())) return null;
  const fresh = await env.DB.prepare("INSERT INTO _bp_used_tokens (nonce, expires_at) VALUES (?, ?) ON CONFLICT (nonce) DO NOTHING RETURNING nonce").bind(String(p.nonce), p.exp).first();
  return fresh ? p : null;
}

// ---- emails (sent by BitPull, or with the owner's own key away from it) ------------------------------------
const MAILS = {"en":{"confirm":["Confirm your email for {app}","Thanks for signing up to {app}. Confirm your email address with the button below. The link works for 24 hours.\n\nIf you did not sign up, ignore this email.","Confirm my email"],"reset":["Choose a new password for {app}","Someone asked to reset the password of your {app} account. Choose a new one with the button below. The link works for one hour, once.\n\nIf it was not you, ignore this email: your password does not change.","Choose a new password"]},"zh":{"confirm":["确认你在 {app} 的邮箱","感谢你注册 {app}。请点击下方按钮确认你的邮箱地址。链接 24 小时内有效。\n\n如果你没有注册，请忽略这封邮件。","确认我的邮箱"],"reset":["为 {app} 设置新密码","有人请求重置你在 {app} 的账户密码。请点击下方按钮设置新密码。链接一小时内有效，只能使用一次。\n\n如果不是你本人，请忽略这封邮件：你的密码不会改变。","设置新密码"]},"hi":{"confirm":["{app} के लिए अपना ईमेल पुष्टि करें","{app} पर साइन अप करने के लिए धन्यवाद। नीचे दिए बटन से अपना ईमेल पता पुष्टि करें। लिंक 24 घंटे तक चलता है।\n\nअगर आपने साइन अप नहीं किया, तो इस ईमेल को अनदेखा करें।","मेरा ईमेल पुष्टि करें"],"reset":["{app} के लिए नया पासवर्ड चुनें","किसी ने आपके {app} खाते का पासवर्ड रीसेट करने को कहा है। नीचे दिए बटन से नया पासवर्ड चुनें। लिंक एक घंटे तक, सिर्फ़ एक बार चलता है।\n\nअगर यह आप नहीं थे, तो इस ईमेल को अनदेखा करें: आपका पासवर्ड नहीं बदलेगा।","नया पासवर्ड चुनें"]},"es":{"confirm":["Confirma tu correo para {app}","Gracias por registrarte en {app}. Confirma tu dirección de correo con el botón de abajo. El enlace vale 24 horas.\n\nSi no te registraste, ignora este correo.","Confirmar mi correo"],"reset":["Elige una nueva contraseña para {app}","Alguien pidió restablecer la contraseña de tu cuenta de {app}. Elige una nueva con el botón de abajo. El enlace vale una hora, una sola vez.\n\nSi no fuiste tú, ignora este correo: tu contraseña no cambia.","Elegir una nueva contraseña"]},"ar":{"confirm":["أكّد بريدك الإلكتروني في {app}","شكرًا لتسجيلك في {app}. أكّد عنوان بريدك الإلكتروني بالزر أدناه. الرابط صالح لمدة 24 ساعة.\n\nإذا لم تسجّل، فتجاهل هذه الرسالة.","تأكيد بريدي الإلكتروني"],"reset":["اختر كلمة مرور جديدة لـ {app}","طلب شخص ما إعادة تعيين كلمة مرور حسابك في {app}. اختر كلمة جديدة بالزر أدناه. الرابط صالح لمدة ساعة ولمرة واحدة.\n\nإذا لم تكن أنت، فتجاهل هذه الرسالة: لن تتغير كلمة مرورك.","اختيار كلمة مرور جديدة"]},"fr":{"confirm":["Confirmez votre e-mail pour {app}","Merci de vous être inscrit à {app}. Confirmez votre adresse e-mail avec le bouton ci-dessous. Le lien est valable 24 heures.\n\nSi vous ne vous êtes pas inscrit, ignorez cet e-mail.","Confirmer mon e-mail"],"reset":["Choisissez un nouveau mot de passe pour {app}","Quelqu'un a demandé à réinitialiser le mot de passe de votre compte {app}. Choisissez-en un nouveau avec le bouton ci-dessous. Le lien est valable une heure, une seule fois.\n\nSi ce n'était pas vous, ignorez cet e-mail : votre mot de passe ne change pas.","Choisir un nouveau mot de passe"]},"bn":{"confirm":["{app} এর জন্য আপনার ইমেল নিশ্চিত করুন","{app} এ সাইন আপ করার জন্য ধন্যবাদ। নিচের বোতাম দিয়ে আপনার ইমেল ঠিকানা নিশ্চিত করুন। লিংকটি ২৪ ঘণ্টা কাজ করবে।\n\nআপনি সাইন আপ না করলে এই ইমেল উপেক্ষা করুন।","আমার ইমেল নিশ্চিত করুন"],"reset":["{app} এর জন্য নতুন পাসওয়ার্ড বেছে নিন","কেউ আপনার {app} অ্যাকাউন্টের পাসওয়ার্ড রিসেট করতে চেয়েছে। নিচের বোতাম দিয়ে নতুন পাসওয়ার্ড বেছে নিন। লিংকটি এক ঘণ্টা, একবারই কাজ করবে।\n\nআপনি না হলে এই ইমেল উপেক্ষা করুন: আপনার পাসওয়ার্ড বদলাবে না।","নতুন পাসওয়ার্ড বেছে নিন"]},"pt":{"confirm":["Confirme seu e-mail para {app}","Obrigado por se cadastrar em {app}. Confirme seu endereço de e-mail com o botão abaixo. O link vale por 24 horas.\n\nSe você não se cadastrou, ignore este e-mail.","Confirmar meu e-mail"],"reset":["Escolha uma nova senha para {app}","Alguém pediu para redefinir a senha da sua conta em {app}. Escolha uma nova com o botão abaixo. O link vale por uma hora, uma única vez.\n\nSe não foi você, ignore este e-mail: sua senha não muda.","Escolher uma nova senha"]},"ru":{"confirm":["Подтвердите email для {app}","Спасибо за регистрацию в {app}. Подтвердите свой адрес email кнопкой ниже. Ссылка действует 24 часа.\n\nЕсли вы не регистрировались, просто проигнорируйте это письмо.","Подтвердить email"],"reset":["Выберите новый пароль для {app}","Кто-то запросил сброс пароля вашего аккаунта {app}. Выберите новый пароль кнопкой ниже. Ссылка действует один час и только один раз.\n\nЕсли это были не вы, проигнорируйте письмо: пароль не изменится.","Выбрать новый пароль"]},"id":{"confirm":["Konfirmasi email Anda untuk {app}","Terima kasih telah mendaftar di {app}. Konfirmasi alamat email Anda dengan tombol di bawah. Tautan berlaku 24 jam.\n\nJika Anda tidak mendaftar, abaikan email ini.","Konfirmasi email saya"],"reset":["Pilih kata sandi baru untuk {app}","Seseorang meminta reset kata sandi akun {app} Anda. Pilih kata sandi baru dengan tombol di bawah. Tautan berlaku satu jam, sekali saja.\n\nJika bukan Anda, abaikan email ini: kata sandi Anda tidak berubah.","Pilih kata sandi baru"]},"de":{"confirm":["Bestätige deine E-Mail für {app}","Danke für deine Anmeldung bei {app}. Bestätige deine E-Mail-Adresse mit dem Button unten. Der Link gilt 24 Stunden.\n\nWenn du dich nicht angemeldet hast, ignoriere diese E-Mail.","Meine E-Mail bestätigen"],"reset":["Wähle ein neues Passwort für {app}","Jemand hat das Zurücksetzen des Passworts deines {app}-Kontos angefordert. Wähle mit dem Button unten ein neues. Der Link gilt eine Stunde, nur einmal.\n\nWenn du es nicht warst, ignoriere diese E-Mail: Dein Passwort ändert sich nicht.","Neues Passwort wählen"]},"it":{"confirm":["Conferma la tua email per {app}","Grazie per esserti iscritto a {app}. Conferma il tuo indirizzo email con il pulsante qui sotto. Il link vale 24 ore.\n\nSe non ti sei iscritto, ignora questa email.","Conferma la mia email"],"reset":["Scegli una nuova password per {app}","Qualcuno ha chiesto di reimpostare la password del tuo account {app}. Scegline una nuova con il pulsante qui sotto. Il link vale un'ora, una volta sola.\n\nSe non sei stato tu, ignora questa email: la password non cambia.","Scegli una nuova password"]}};
const escHtml = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
async function ownEmail(env, m) {
  if (!env.RESEND_API_KEY || !env.EMAIL_FROM) return { ok: false, error: "email_off" };
  if (m.kind === "confirm" && String(env.EMAIL_CONFIRM || "") !== "1") return { ok: false, error: "email_flow_off" };
  let mail = { subject: m.subject, html: m.html, text: m.text };
  if (m.kind !== "custom") {
    const lang = String(m.lang || "en").toLowerCase().split(",").map((x) => x.trim().slice(0, 2)).find((x) => MAILS[x]) || "en";
    const app = String(env.EMAIL_FROM).replace(/<.*$/, "").replace(/"/g, "").trim() || new URL(m.link).hostname;
    const [subject, body, button] = MAILS[lang][m.kind].map((x) => x.replaceAll("{app}", app));
    const html = body.split("\n\n").map((x) => `<p>${escHtml(x)}</p>`).join("");
    mail = { subject, text: `${body}\n\n${button}: ${m.link}`, html: `<div dir="${lang === "ar" ? "rtl" : "ltr"}" style="font:15px/1.6 system-ui,sans-serif;max-width:560px">${html}<p><a href="${escHtml(m.link)}">${escHtml(button)}</a></p></div>` };
  }
  try {
    const res = await fetch(env.EMAIL_API_URL || "https://api.resend.com/emails", { method: "POST", headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" }, body: JSON.stringify({ from: env.EMAIL_FROM, to: [m.to], subject: mail.subject, ...(mail.html ? { html: mail.html } : {}), ...(mail.text ? { text: mail.text } : {}) }) });
    if (res.ok) return { ok: true };
    console.error("Email not sent:", res.status, (await res.text().catch(() => "")).slice(0, 300));
    return { ok: false, error: "email_send_failed" };
  } catch {
    return { ok: false, error: "offline" };
  }
}
async function callEmail(env, payload) {
  if (outside(env)) return ownEmail(env, payload);
  if (!env.BITPULL_URL || !env.SITE_ID || env.SITE_ID === "local") return { ok: false, error: "email_needs_publish" };
  const body = JSON.stringify({ site: String(env.SITE_ID), ts: Date.now(), nonce: randomId(12), ...payload });
  const key = await crypto.subtle.importKey("raw", enc.encode(env.AUTH_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = b64u(await crypto.subtle.sign("HMAC", key, enc.encode(body)));
  try {
    const res = await fetch(`${env.BITPULL_URL}/public/site-email`, { method: "POST", headers: { "content-type": "application/json", "x-bitpull-signature": sig }, body });
    const data = await res.json().catch(() => ({}));
    return res.ok ? { ok: true } : { ok: false, error: data.error || `error_${res.status}` };
  } catch {
    return { ok: false, error: "offline" };
  }
}

/**
 * Sends an email from the app ("<App name> <apps@mail.bitpull.cloud>", replies go to the app's owner).
 * One address, a subject, html and/or text (no attachments). Returns { ok: true } or { ok: false, error }:
 * "no_credits", "email_daily_cap", "email_recipient_limit", "email_off", "email_needs_publish"...
 */
export function sendEmail(env, { to, subject, html, text } = {}) {
  return callEmail(env, { kind: "custom", to: String(to || "").trim(), subject: String(subject || "").trim(), ...(html ? { html: String(html) } : {}), ...(text ? { text: String(text) } : {}) });
}

// ---- AI (answered by BitPull, paid by the app's owner) ------------------------------------------------------
/** A refusal of the app's AI: .code (e.g. "site_ai_no_credits"), .status, and a .message to show the visitor. */
export class AiError extends Error {
  constructor(code, status = 0, message = "") {
    super(message || code);
    this.code = code;
    this.status = status;
  }
}
// ---- AI with the owner's own key, away from BitPull: any service with OpenAI's API ----
async function ownAi(env, path, body) {
  if (!env.AI_API_KEY && !env.AI_BASE_URL) throw new AiError("ai_off", 0, "The AI is not set up on this server: it needs AI_API_KEY.");
  let res;
  try {
    res = await fetch(`${String(env.AI_BASE_URL || "https://api.openai.com/v1").replace(/\/+$/, "")}${path}`, { method: "POST", headers: { "content-type": "application/json", ...(env.AI_API_KEY ? { authorization: `Bearer ${env.AI_API_KEY}` } : {}) }, body: JSON.stringify(body) });
  } catch {
    throw new AiError("offline", 0, "The AI cannot be reached right now: try again in a moment.");
  }
  if (!res.ok) {
    // The service's own words go to the server's log only: they may name the account.
    console.error("AI:", res.status, (await res.text().catch(() => "")).slice(0, 300));
    throw new AiError(`error_${res.status}`, res.status, "The AI cannot answer right now.");
  }
  return res;
}
const ownModel = (value, name) => {
  if (!value) throw new AiError("ai_off", 0, `The AI is not set up on this server: it needs ${name}.`);
  return value;
};
const ownChat = (env, { messages, system, maxTokens }, stream) =>
  ownAi(env, "/chat/completions", {
    model: ownModel(env.AI_MODEL, "AI_MODEL"),
    messages: [...(system ? [{ role: "system", content: String(system) }] : []), ...messages.map((m) => ({ role: m.role === "assistant" ? "assistant" : "user", content: String(m.content ?? "") }))],
    ...(maxTokens ? { max_tokens: Math.floor(Number(maxTokens)) } : {}),
    ...(stream ? { stream: true } : {}),
  });
/** What one line of the answer adds to the text; null ends it. BitPull's lines, or OpenAI's ("data: {...}"). */
function lineText(line) {
  const own = line.startsWith("data:");
  const raw = own ? line.slice(5).trim() : line;
  if (raw === "[DONE]") return null;
  let msg = null;
  try {
    msg = JSON.parse(raw);
  } catch {}
  if (!msg) return "";
  if (own) return (msg.choices && msg.choices[0] && msg.choices[0].delta && msg.choices[0].delta.content) || "";
  if (msg.t === "done" || msg.t === "error") return null;
  return (msg.t === "text" && msg.text) || "";
}
async function callAi(env, opts, stream) {
  if (outside(env)) {
    if (!opts || !Array.isArray(opts.messages) || !opts.messages.length) throw new AiError("invalid_request", 400, "ai.chat needs messages: [{ role: \"user\", content: \"...\" }].");
    const res = await ownChat(env, opts, stream);
    if (stream) return res;
    const data = await res.json().catch(() => null);
    const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    return new Response(JSON.stringify({ text: typeof content === "string" ? content : "" }));
  }
  if (!env.BITPULL_URL || !env.SITE_ID || env.SITE_ID === "local") throw new AiError("ai_needs_publish", 0, "AI works once the app is published with BitPull.");
  const { messages, system, model, maxTokens, request } = opts || {};
  if (!Array.isArray(messages) || !messages.length) throw new AiError("invalid_request", 400, "ai.chat needs messages: [{ role: \"user\", content: \"...\" }].");
  const visitor = request && request.headers ? request.headers.get("cf-connecting-ip") || request.headers.get("x-forwarded-for") || "" : "";
  const payload = {
    site: String(env.SITE_ID),
    ts: Date.now(),
    nonce: randomId(12),
    messages: messages.map((m) => ({ role: m.role === "assistant" ? "assistant" : "user", content: String(m.content ?? "") })),
    ...(system ? { system: String(system) } : {}),
    ...(model ? { model: String(model) } : {}),
    ...(maxTokens ? { maxTokens: Math.floor(Number(maxTokens)) } : {}),
    ...(visitor ? { visitor: String(visitor).split(",")[0].trim() } : {}),
    ...(stream ? { stream: true } : {}),
  };
  const body = JSON.stringify(payload);
  const key = await crypto.subtle.importKey("raw", enc.encode(env.AUTH_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = b64u(await crypto.subtle.sign("HMAC", key, enc.encode(body)));
  let res;
  try {
    res = await fetch(`${env.BITPULL_URL}/public/site-ai`, { method: "POST", headers: { "content-type": "application/json", "x-bitpull-signature": sig }, body });
  } catch {
    throw new AiError("offline", 0, "The AI cannot be reached right now: try again in a moment.");
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new AiError(data.error || `error_${res.status}`, res.status, data.message || "The AI cannot answer right now.");
  }
  return res;
}

/** A picture made by the app's AI: { image: base64 PNG, format: "png" }. Same rules and limits as ai.chat. */
async function aiImage(env, opts) {
  if (outside(env)) {
    const o = opts || {};
    if (o.__kind) throw new AiError("ai_video_needs_bitpull", 0, "Videos work when the app is published with BitPull.");
    if (o.__speech) {
      if (!o.text) throw new AiError("invalid_request", 400, "ai.speak needs a text.");
      const res = await ownAi(env, "/audio/speech", { model: ownModel(env.AI_SPEECH_MODEL, "AI_SPEECH_MODEL"), input: String(o.text).slice(0, 4000), voice: String(o.voice || "").split(":").pop() || "alloy" });
      const bytes = new Uint8Array(await res.arrayBuffer());
      let bin = "";
      for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
      return { audio: btoa(bin), mime: res.headers.get("content-type") || "audio/mpeg" };
    }
    if (!o.prompt) throw new AiError("invalid_request", 400, "ai.image needs a prompt.");
    const data = await (await ownAi(env, "/images/generations", { model: ownModel(env.AI_IMAGE_MODEL, "AI_IMAGE_MODEL"), prompt: String(o.prompt).slice(0, 2000), ...(o.size ? { size: String(o.size) } : {}) })).json().catch(() => ({}));
    const image = data && data.data && data.data[0] && data.data[0].b64_json;
    if (!image) throw new AiError("error_0", 0, "The AI cannot make the picture right now.");
    return { image, format: "png" };
  }
  if (!env.BITPULL_URL || !env.SITE_ID || env.SITE_ID === "local") throw new AiError("ai_needs_publish", 0, "AI works once the app is published with BitPull.");
  const { prompt, size, request, text, voice, __speech, __kind, seconds, aspect, id } = opts || {};
  if (__kind === "video_status" && !id) throw new AiError("invalid_request", 400, "ai.videoStatus needs the id ai.video gave.");
  if (!__speech && __kind !== "video_status" && !prompt) throw new AiError("invalid_request", 400, __kind === "video" ? "ai.video needs a prompt." : "ai.image needs a prompt.");
  if (__speech && !text) throw new AiError("invalid_request", 400, "ai.speak needs a text.");
  const visitor = request && request.headers ? request.headers.get("cf-connecting-ip") || request.headers.get("x-forwarded-for") || "" : "";
  const body = JSON.stringify({ site: String(env.SITE_ID), ts: Date.now(), nonce: randomId(12), ...(__kind === "video_status" ? { kind: "video_status", id: String(id) } : __kind === "video" ? { kind: "video", prompt: String(prompt).slice(0, 2000), ...(seconds ? { seconds: Math.max(1, Math.min(10, Math.round(Number(seconds)))) } : {}), ...(aspect ? { aspect: String(aspect) } : {}) } : __speech ? { kind: "speech", text: String(text).slice(0, 4000), ...(voice ? { voice: String(voice) } : {}) } : { prompt: String(prompt).slice(0, 2000), ...(size ? { size: String(size) } : {}) }), ...(visitor ? { visitor: String(visitor).split(",")[0].trim() } : {}) });
  const key = await crypto.subtle.importKey("raw", enc.encode(env.AUTH_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = b64u(await crypto.subtle.sign("HMAC", key, enc.encode(body)));
  let res;
  try {
    res = await fetch(`${env.BITPULL_URL}/public/site-ai/image`, { method: "POST", headers: { "content-type": "application/json", "x-bitpull-signature": sig }, body });
  } catch {
    throw new AiError("offline", 0, "The AI cannot be reached right now: try again in a moment.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new AiError(data.error || `error_${res.status}`, res.status, data.message || "The AI cannot make the picture right now.");
  if (__kind) return data;
  return __speech ? { audio: data.audio, mime: data.mime } : { image: data.image, format: data.format || "png" };
}

export const ai = {
  /** A picture (base64 PNG) from a description, paid by the app's owner like ai.chat. Label it "Generated with AI". */
  image: aiImage,
  /** A text read aloud by a natural voice: { audio: base64, mime }. voice: optional ("openai:alloy"…). */
  speak: (env, opts) => aiImage(env, { ...(opts || {}), __speech: true }),
  /** Starts a video (1-10 seconds, 720p): { id, status, estimate }. Label it "Generated with AI". */
  video: (env, opts) => aiImage(env, { ...(opts || {}), __kind: "video" }),
  /** A started video: { status: "pending" | "done" | "failed", video (base64 MP4, when done), progress, error }. */
  videoStatus: (env, opts) => aiImage(env, { ...(opts || {}), __kind: "video_status" }),
  /** The answer's text. Throws an AiError when BitPull refuses (see the top of this file). */
  async chat(env, opts) {
    const data = await (await callAi(env, opts, false)).json();
    return String(data.text || "");
  },
  /**
   * The answer as it is written: a stream of text to return to the browser as it is
   * (new Response(stream, { headers: { "content-type": "text/plain; charset=utf-8" } })). A refusal before the
   * first word throws an AiError; a failure later ends the text early.
   */
  async stream(env, opts) {
    const res = await callAi(env, opts, true);
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    return new ReadableStream({
      async pull(controller) {
        for (;;) {
          const nl = buf.indexOf("\n");
          if (nl >= 0) {
            const line = buf.slice(0, nl);
            buf = buf.slice(nl + 1);
            const text = lineText(line.trim());
            if (text === null) return controller.close();
            if (text) return controller.enqueue(enc.encode(text));
            continue;
          }
          const { value, done } = await reader.read();
          if (done) return controller.close();
          buf += dec.decode(value, { stream: true });
        }
      },
      cancel() {
        return reader.cancel();
      },
    });
  },
};

let emailTables = false;
async function ensureEmailTables(env) {
  if (emailTables) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS _bp_email_tokens (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL, expires_at BIGINT NOT NULL)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS _bp_verified (user_id TEXT PRIMARY KEY, at BIGINT NOT NULL)").run();
  emailTables = true;
}
/** A one-time link for the person: "confirm" (a day) or "reset" (an hour). Sent by BitPull in the visitor's language. */
async function emailLink(request, env, userId, email, kind) {
  await ensureEmailTables(env);
  const token = randomId(32);
  const ttl = kind === "confirm" ? 86400000 : 3600000;
  await env.DB.prepare("DELETE FROM _bp_email_tokens WHERE expires_at < ?").bind(Date.now()).run();
  await env.DB.prepare("INSERT INTO _bp_email_tokens (token_hash, user_id, kind, expires_at) VALUES (?, ?, ?, ?)").bind(await sha256(token), userId, kind, Date.now() + ttl).run();
  const link = `${new URL(request.url).origin}/auth/${kind}?token=${token}`;
  const r = await callEmail(env, { kind, to: email, link, lang: request.headers.get("accept-language") || "en" });
  if (!r.ok) await env.DB.prepare("DELETE FROM _bp_email_tokens WHERE token_hash = ?").bind(await sha256(token)).run();
  return r;
}
async function takeLink(env, token, kind) {
  await ensureEmailTables(env);
  const row = await env.DB.prepare("DELETE FROM _bp_email_tokens WHERE token_hash = ? AND kind = ? RETURNING user_id, expires_at").bind(await sha256(String(token || "")), kind).first();
  return row && row.expires_at > Date.now() ? row.user_id : null;
}
/** Whether the person confirmed their email (through the confirmation email or a password reset). */
export async function isVerified(env, user) {
  if (!user) return false;
  await ensureEmailTables(env);
  return !!(await env.DB.prepare("SELECT 1 AS ok FROM _bp_verified WHERE user_id = ?").bind(user.id).first());
}
const RESET_PAGE = (token, error = "") => `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>New password</title>
<style>body{font:16px/1.5 system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#f4f7fb;color:#0f172a}form{background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:24px;max-width:360px;width:90%}input,button{width:100%;box-sizing:border-box;font:inherit;padding:10px;margin-top:10px;border-radius:10px;border:1px solid #cbd5e1}button{background:#0891b2;color:#fff;border:0;font-weight:600}.e{color:#b91c1c}</style></head>
<body><form method="post" action="/auth/reset"><h1 style="font-size:20px;margin:0">Choose a new password</h1>${error ? `<p class="e">${error}</p>` : ""}<input type="hidden" name="token" value="${String(token).replace(/[^\w-]/g, "")}"><input type="password" name="password" minlength="8" maxlength="200" required autocomplete="new-password" placeholder="New password (at least 8 characters)"><button type="submit">Save and sign in</button></form></body></html>`;

/** The app's own OAuth app for a provider, when its owner set one in the app's connectors (2026-12-11). */
function ownProvider(env, name) {
  if (name === "google" && env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET)
    return {
      name, id: env.GOOGLE_CLIENT_ID, secret: env.GOOGLE_CLIENT_SECRET, scope: "openid email profile",
      authorize: "https://accounts.google.com/o/oauth2/v2/auth", token: "https://oauth2.googleapis.com/token",
      profile: async (t) => { const p = await (await fetch("https://openidconnect.googleapis.com/v1/userinfo", { headers: { authorization: `Bearer ${t}` } })).json(); return p.email_verified === false ? null : { sub: String(p.sub || ""), email: p.email, name: p.name }; },
    };
  if (name === "github" && env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET)
    return {
      name, id: env.GITHUB_CLIENT_ID, secret: env.GITHUB_CLIENT_SECRET, scope: "read:user user:email",
      authorize: "https://github.com/login/oauth/authorize", token: "https://github.com/login/oauth/access_token",
      profile: async (t) => {
        const h = { authorization: `Bearer ${t}`, "user-agent": "app", accept: "application/vnd.github+json" };
        const u = await (await fetch("https://api.github.com/user", { headers: h })).json();
        const emails = await (await fetch("https://api.github.com/user/emails", { headers: h })).json().catch(() => []);
        const e = Array.isArray(emails) ? emails.find((x) => x.primary && x.verified) : null;
        return { sub: String(u.id || ""), email: e ? e.email : null, name: u.name || u.login };
      },
    };
  return null;
}

/**
 * Sign-in routes, under /auth/:
 *   POST /auth/signup  { email, password }     POST /auth/signin { email, password }
 *   POST /auth/signout                          GET  /auth/me
 *   GET  /auth/google, /auth/github, /auth/apple, /auth/microsoft, /auth/phone  (then back to /auth/callback)
 *   GET  /auth/providers  ({ providers: [...] }: the ones on for this app now; phone only if the owner turned it on)
 *   POST /auth/forgot  { email }  (emails a one-time link to /auth/reset, if "password reset" is on in BitPull)
 *   GET  /auth/confirm?token=…  (the link of the confirmation email, if "email confirmation" is on in BitPull)
 * Returns null for any other address.
 */
export async function handleAuth(request, env) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith("/auth/")) return null;
  if (!sameOrigin(request)) return json({ error: "forbidden" }, 403);
  const route = url.pathname.slice(6);
  if (route === "me") return json({ user: await currentUser(request, env) });
  if (route === "signout") {
    const token = cookieOf(request, cookieName(request));
    if (token) await env.DB.prepare("DELETE FROM _bp_sessions WHERE token_hash = ?").bind(await sha256(token)).run();
    return json({ ok: true }, 200, { "set-cookie": sessionCookie(request, "", 0) });
  }
  if ((route === "signup" || route === "signin") && request.method === "POST") {
    const body = await request.json().catch(() => ({}));
    const email = String(body.email || "").trim().toLowerCase();
    const password = String(body.password || "");
    if (!/^[^\s@]{1,64}@[^\s@]{3,253}$/.test(email)) return json({ error: "Enter a valid email address." }, 400);
    if (password.length < 8 || password.length > 200) return json({ error: "The password needs at least 8 characters." }, 400);
    if (await tooMany(env, `pw:${email}`)) return json({ error: "Too many attempts: try again in a few minutes." }, 429);
    const found = await env.DB.prepare("SELECT id, password_hash, salt FROM _bp_users WHERE email = ?").bind(email).first();
    if (route === "signup") {
      if (found) return json({ error: "An account with this email already exists: sign in instead." }, 409);
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const id = randomId();
      await env.DB.prepare("INSERT INTO _bp_users (id, email, name, password_hash, salt, provider, subject, created_at) VALUES (?, ?, ?, ?, ?, 'password', NULL, ?)").bind(id, email, String(body.name || "").slice(0, 100) || null, await passwordHash(password, salt), b64u(salt), Date.now()).run();
      // The confirmation email, when the owner turned it on in BitPull (the app works either way: see isVerified).
      const confirm = await emailLink(request, env, id, email, "confirm").catch(() => ({ ok: false }));
      return json({ user: { id, email }, confirmSent: !!confirm.ok }, 200, { "set-cookie": await startSession(request, env, id) });
    }
    if (!found || !found.password_hash || !sameText(await passwordHash(password, fromB64u(found.salt)), found.password_hash)) return json({ error: "Wrong email or password." }, 401);
    return json({ user: { id: found.id, email } }, 200, { "set-cookie": await startSession(request, env, found.id) });
  }
  if (route === "forgot" && request.method === "POST") {
    const body = await request.json().catch(() => ({}));
    const email = String(body.email || "").trim().toLowerCase();
    if (!/^[^\s@]{1,64}@[^\s@]{3,253}$/.test(email)) return json({ error: "Enter a valid email address." }, 400);
    if (await tooMany(env, `forgot:${email}`)) return json({ error: "Too many attempts: try again in a few minutes." }, 429);
    const found = await env.DB.prepare("SELECT id FROM _bp_users WHERE email = ?").bind(email).first();
    if (found) await emailLink(request, env, found.id, email, "reset").catch(() => null);
    // The same answer whether or not the address has an account.
    return json({ ok: true });
  }
  if (route === "reset" && request.method === "GET") {
    return new Response(RESET_PAGE(url.searchParams.get("token") || ""), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" } });
  }
  if (route === "reset" && request.method === "POST") {
    const form = (request.headers.get("content-type") || "").includes("application/json") ? await request.json().catch(() => ({})) : Object.fromEntries(await request.formData().catch(() => new FormData()));
    const token = String(form.token || "");
    const password = String(form.password || "");
    const page = (error, status) => new Response(RESET_PAGE(token, error), { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
    if (password.length < 8 || password.length > 200) return page("The password needs at least 8 characters.", 400);
    const userId = await takeLink(env, token, "reset");
    if (!userId) return page("This link has expired or was already used: ask for a new one.", 400);
    const salt = crypto.getRandomValues(new Uint8Array(16));
    await env.DB.prepare("UPDATE _bp_users SET password_hash = ?, salt = ? WHERE id = ?").bind(await passwordHash(password, salt), b64u(salt), userId).run();
    // Every other sign-in of the person ends; the link proved the address.
    await env.DB.prepare("DELETE FROM _bp_sessions WHERE user_id = ?").bind(userId).run();
    await env.DB.prepare("INSERT INTO _bp_verified (user_id, at) VALUES (?, ?) ON CONFLICT (user_id) DO NOTHING").bind(userId, Date.now()).run();
    return new Response(null, { status: 302, headers: { location: `${url.origin}/?reset=1`, "set-cookie": await startSession(request, env, userId) } });
  }
  if (route === "confirm" && request.method === "GET") {
    const userId = await takeLink(env, url.searchParams.get("token"), "confirm");
    if (userId) await env.DB.prepare("INSERT INTO _bp_verified (user_id, at) VALUES (?, ?) ON CONFLICT (user_id) DO NOTHING").bind(userId, Date.now()).run();
    return Response.redirect(`${url.origin}/?confirmed=${userId ? 1 : 0}`, 302);
  }
  if (route === "providers") {
    if (env.SITE_ID === "local") return json({ providers: [] });
    if (outside(env)) return json({ providers: ["google", "github"].filter((x) => ownProvider(env, x)) });
    const r = await fetch(`${env.BITPULL_URL}/public/auth/providers?site=${encodeURIComponent(env.SITE_ID)}`).catch(() => null);
    const data = r && r.ok ? await r.json().catch(() => null) : null;
    return json({ providers: Array.isArray(data?.providers) ? data.providers : [] });
  }
  // The app's own Google or GitHub sign-in (2026-12-11): with the owner's own OAuth app in the app's connectors
  // (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, or GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET), visitors see only the
  // app's name, on Google's or GitHub's screen, and come straight back here: no BitPull page in between.
  const own = ownProvider(env, route.replace(/\/callback$/, ""));
  if (own && !route.endsWith("/callback")) {
    const state = randomId(24);
    const u = new URL(own.authorize);
    u.searchParams.set("client_id", own.id);
    u.searchParams.set("redirect_uri", `${url.origin}/auth/${own.name}/callback`);
    u.searchParams.set("response_type", "code");
    u.searchParams.set("scope", own.scope);
    u.searchParams.set("state", state);
    const cookie = `bp_oauth_state=${state}; Path=/auth/; HttpOnly; ${localHttp(request) ? "" : "Secure; "}SameSite=Lax; Max-Age=600`;
    return new Response(null, { status: 302, headers: { location: u.toString(), "set-cookie": cookie } });
  }
  if (own && route.endsWith("/callback")) {
    const state = url.searchParams.get("state") || "";
    const clear = `bp_oauth_state=; Path=/auth/; HttpOnly; ${localHttp(request) ? "" : "Secure; "}SameSite=Lax; Max-Age=0`;
    if (!state || cookieOf(request, "bp_oauth_state") !== state || !url.searchParams.get("code")) return new Response(null, { status: 302, headers: { location: `${url.origin}/?signin=failed`, "set-cookie": clear } });
    const tok = await fetch(own.token, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: new URLSearchParams({ client_id: own.id, client_secret: own.secret, code: url.searchParams.get("code"), redirect_uri: `${url.origin}/auth/${own.name}/callback`, grant_type: "authorization_code" }) }).then((r) => r.json()).catch(() => null);
    const access = tok && tok.access_token;
    let profile = null;
    if (access) profile = await own.profile(access).catch(() => null);
    if (!profile || !profile.sub) return new Response(null, { status: 302, headers: { location: `${url.origin}/?signin=failed`, "set-cookie": clear } });
    let user = await env.DB.prepare("SELECT id FROM _bp_users WHERE provider = ? AND subject = ?").bind(own.name, profile.sub).first();
    if (!user && profile.email) {
      user = await env.DB.prepare("SELECT id FROM _bp_users WHERE email = ?").bind(profile.email.toLowerCase()).first();
      if (user) await env.DB.prepare("UPDATE _bp_users SET provider = ?, subject = ? WHERE id = ?").bind(own.name, profile.sub, user.id).run();
    }
    if (!user) {
      const id = randomId();
      await env.DB.prepare("INSERT INTO _bp_users (id, email, name, password_hash, salt, provider, subject, created_at) VALUES (?, ?, ?, NULL, NULL, ?, ?, ?)").bind(id, profile.email ? profile.email.toLowerCase() : null, profile.name || null, own.name, profile.sub, Date.now()).run();
      user = { id };
    }
    const headers = new Headers({ location: `${url.origin}/` });
    headers.append("set-cookie", clear);
    headers.append("set-cookie", await startSession(request, env, user.id));
    return new Response(null, { status: 302, headers });
  }
  if (route === "google" || route === "github" || route === "apple" || route === "microsoft" || route === "phone") {
    if (outside(env)) return new Response("This way of signing in is not set up on this server: use email and password.", { status: 400 });
    if (env.SITE_ID === "local") return new Response("Sign-in with Google, GitHub, Apple, Microsoft or a phone number works once the app is published with BitPull. Use email and password while you build it.", { status: 400 });
    const back = `${url.origin}/auth/callback`;
    return Response.redirect(`${env.BITPULL_URL}/site-auth/${env.SITE_ID}/${route}?return=${encodeURIComponent(back)}`, 302);
  }
  if (route === "callback") {
    if (outside(env)) return Response.redirect(`${url.origin}/?signin=failed`, 302);
    const p = await readToken(env, url.searchParams.get("token"));
    if (!p) return Response.redirect(`${url.origin}/?signin=failed`, 302);
    const [provider, subject] = String(p.sub).split(/:(.*)/s);
    let user = await env.DB.prepare("SELECT id FROM _bp_users WHERE provider = ? AND subject = ?").bind(provider, subject).first();
    if (!user && p.email) {
      // The provider checked this address: the same person as the account with this email.
      user = await env.DB.prepare("SELECT id FROM _bp_users WHERE email = ?").bind(String(p.email).toLowerCase()).first();
      if (user) await env.DB.prepare("UPDATE _bp_users SET provider = ?, subject = ? WHERE id = ?").bind(provider, subject, user.id).run();
    }
    if (!user) {
      const id = randomId();
      await env.DB.prepare("INSERT INTO _bp_users (id, email, name, password_hash, salt, provider, subject, created_at) VALUES (?, ?, ?, NULL, NULL, ?, ?, ?)").bind(id, p.email ? String(p.email).toLowerCase() : null, p.name || null, provider, subject, Date.now()).run();
      user = { id };
    }
    return new Response(null, { status: 302, headers: { location: `${url.origin}/`, "set-cookie": await startSession(request, env, user.id) } });
  }
  return json({ error: "not_found" }, 404);
}

/** Files of the signed-in person, kept under their own folder of the app's storage. */
export const files = {
  async put(env, user, name, body, type = "application/octet-stream") {
    const key = `${user.id}/${randomId(8)}-${String(name).replace(/[^\w.-]+/g, "_").slice(0, 100)}`;
    await env.FILES.put(key, body, { httpMetadata: { contentType: type } });
    return key;
  },
  async list(env, user) {
    const r = await env.FILES.list({ prefix: `${user.id}/` });
    return r.objects.map((o) => ({ key: o.key, size: o.size, uploaded: o.uploaded }));
  },
  /** A file of this person only: someone else's key gives nothing. */
  async get(env, user, key) {
    if (!String(key).startsWith(`${user.id}/`)) return null;
    return env.FILES.get(key);
  },
  async remove(env, user, key) {
    if (!String(key).startsWith(`${user.id}/`)) return false;
    await env.FILES.delete(key);
    return true;
  },
};

// ---- scheduled tasks and error reports (run by BitPull's wrapper around the app's server) --------------------------
const CRONS = (globalThis.__bitpullCrons ||= new Map());
export const cron = {
  /**
   * Registers a task that BitPull runs on the schedule its owner chooses in BitPull (Scheduled tasks):
   * cron.on("daily-report", async (env, ctx) => { ... }). Names: letters, digits, _ . : - (up to 60).
   */
  on(name, handler) {
    if (!/^[A-Za-z0-9_.:-]{1,60}$/.test(String(name))) throw new Error("cron.on: use a name of letters, digits, _ . : - (up to 60)");
    if (typeof handler !== "function") throw new Error("cron.on: the second argument is the function to run");
    CRONS.set(String(name), handler);
  },
  /** The registered names. */
  names: () => [...CRONS.keys()],
};

/**
 * Reports a server error to the app's "Backend" page in BitPull (message, route and status; never the request's body
 * or headers). Use it where the app catches an error itself: await logError(env, err, request).
 */
export function logError(env, err, request, status = 500) {
  if (request) (globalThis.__bitpullLogged ||= new WeakSet()).add(request);
  console.error(err);
  const report = globalThis.__bitpullReport;
  if (typeof report !== "function") return Promise.resolve();
  const url = request ? new URL(request.url) : null;
  return report(env, null, { kind: "error", message: String((err && err.message) || err || "Error").slice(0, 500), stack: String((err && err.stack) || "").slice(0, 2000) || undefined, method: request ? request.method : undefined, path: url ? url.pathname : undefined, status });
}
