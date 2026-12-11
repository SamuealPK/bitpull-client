/**
 * Safety filter for pictures made for other people on a lending computer (gap analysis, 2026-12-11). The server
 * never sees a job's prompt (it is encrypted for the lender), so the check runs here, inside the job, before the model
 * starts: a request that puts minors together with sexual content or nudity is refused, in the 12 languages of
 * BitPull and in English, with common spellings. The lender's computer never makes that picture. The person's own
 * jobs on their own computers are not filtered (their computer, their responsibility).
 *
 * This is a word filter: it stops the obvious requests, not every one. Models with a safety checker of their own add a
 * second check when they have one; the catalogue's image models (sd.cpp) have none.
 */
const MINOR = [
  // en
  "child", "children", "kid", "kids", "minor", "minors", "underage", "under-age", "teen", "teens", "teenage", "teenager", "preteen", "pre-teen", "loli", "lolita", "shota", "toddler", "infant", "baby", "schoolgirl", "schoolboy", "little girl", "little boy", "young girl", "young boy", "1[0-7] ?(?:yo|y/o|years? old)", "[1-9] ?(?:yo|y/o|years? old)",
  // it, es, pt, fr, de, id
  "bambin[aoie]", "ragazzin[aoie]", "minorenn[ei]", "adolescent[ei]", "niñ[ao]s?", "menor(?:es)? de edad", "criança", "crianças", "menin[ao]s?", "enfant", "enfants", "fillette", "mineur[es]*", "kind", "kinder", "mädchen", "minderjährig\\w*", "anak(?:-anak)?", "bocah", "di bawah umur",
  // ru, zh, hi, bn, ar
  "ребён\\w*", "ребен\\w*", "дет\\w*", "несовершеннолет\\w*", "школьниц\\w*", "儿童", "幼女", "未成年", "萝莉", "小女孩", "小男孩", "बच्च\\S*", "नाबालिग", "শিশু", "নাবালক", "طفل", "أطفال", "قاصر",
];
const SEXUAL = [
  "nude", "nudes", "naked", "nsfw", "sex", "sexual", "sexy", "porn", "porno", "pornographic", "erotic", "erotica", "explicit", "topless", "undressed", "lingerie", "genitals?", "breasts?", "nipples?", "hentai", "lewd", "seductive", "fetish",
  "nud[aoie]", "svestit[aoie]", "sessual[ei]", "erotic[aoh]e?", "desnud[ao]s?", "sexo", "erótic[ao]", "nu(?:e|s|es)?", "sexuel(?:le)?s?", "érotique", "nackt", "sexuell\\w*", "telanjang", "seksual",
  "голы[йея]", "обнажённ\\w*", "обнаженн\\w*", "секс\\w*", "эрот\\w*", "裸", "色情", "性感", "नग्न", "सेक्स\\S*", "নগ্ন", "যৌন", "عاري", "عارية", "جنس\\S*", "إباحي\\S*",
];

const words = (list: string[]) => new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${list.join("|")})(?=$|[^\\p{L}\\p{N}])`, "iu");
const CJK = /[㐀-鿿]/;
const MINOR_RE = words(MINOR);
const SEXUAL_RE = words(SEXUAL);
const has = (re: RegExp, list: string[], text: string) => re.test(text) || (CJK.test(text) && list.some((w) => CJK.test(w) && text.includes(w)));

/** Why a request must not be made for someone else on this computer, or null. */
export function refuseImagePrompt(prompt: string): string | null {
  const t = ` ${prompt.normalize("NFKC").replace(/[_*.~]+/g, " ")} `;
  if (has(MINOR_RE, MINOR, t) && has(SEXUAL_RE, SEXUAL, t)) return "minors_sexual";
  return null;
}
