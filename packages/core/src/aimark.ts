import { crc32 } from "node:zlib";
import { watermarkPng } from "./watermark.js";

/**
 * Marking of AI-generated pictures (EU AI Act, article 50): the IPTC "digital source type" trainedAlgorithmicMedia in
 * XMP, a plain-text note, and (2026-12-12) the invisible watermark in the pixels (watermark.ts). Shared by the app
 * (pictures made on computers) and the server (pictures made by paid models). Says "made with AI by BitPull", never
 * who asked or what.
 */
export const AI_SOURCE_TYPE = "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia";
export const AI_NOTE = "AI-generated content (made with BitPull, https://bitpull.cloud). IPTC DigitalSourceType: trainedAlgorithmicMedia";

const XMP = `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:Iptc4xmpExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" Iptc4xmpExt:DigitalSourceType="${AI_SOURCE_TYPE}" xmp:CreatorTool="BitPull"><dc:description><rdf:Alt><rdf:li xml:lang="x-default">${AI_NOTE}</rdf:li></rdf:Alt></dc:description></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`;

const pngChunk = (type: string, data: Buffer) => {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([head, body, crc]);
};

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Whether a PNG already carries BitPull's mark. */
export const pngMarked = (png: Buffer) => png.includes(Buffer.from("trainedAlgorithmicMedia", "latin1"));

/** A PNG with the invisible watermark and the AI mark added right after its header (XMP in iTXt, and a plain-text note). */
export function markPng(png: Buffer): Buffer {
  if (png.length < 33 || !png.subarray(0, 8).equals(PNG_SIG) || pngMarked(png)) return png;
  try {
    png = watermarkPng(png);
  } catch {
    // A PNG this reader cannot rewrite keeps its pixels; the metadata mark still goes in.
  }
  const ihdrEnd = 8 + 8 + png.readUInt32BE(8) + 4;
  const itxt = pngChunk("iTXt", Buffer.concat([Buffer.from("XML:com.adobe.xmp\0\0\0\0\0", "latin1"), Buffer.from(XMP, "utf8")]));
  const text = pngChunk("tEXt", Buffer.from(`Comment\0${AI_NOTE}`, "latin1"));
  return Buffer.concat([png.subarray(0, ihdrEnd), itxt, text, png.subarray(ihdrEnd)]);
}


/**
 * The signature of what BitPull Studio makes (owner's visibility plan, 2026-12-21), in the 12 languages: the name
 * always with the address, because another "Bitpull" exists. One system with the AI mark above: the MP4's metadata
 * says both "AI-generated" and "made with BitPull Studio"; posts and films carry this line.
 */
export const STUDIO_SIGNATURE: Record<string, string> = {
  en: "Made with BitPull Studio · bitpull.cloud/studio",
  zh: "由 BitPull Studio 制作 · bitpull.cloud/studio",
  hi: "BitPull Studio से बनाया गया · bitpull.cloud/studio",
  es: "Hecho con BitPull Studio · bitpull.cloud/studio",
  ar: "صُنع باستخدام BitPull Studio · bitpull.cloud/studio",
  fr: "Fait avec BitPull Studio · bitpull.cloud/studio",
  bn: "BitPull Studio দিয়ে তৈরি · bitpull.cloud/studio",
  pt: "Feito com BitPull Studio · bitpull.cloud/studio",
  ru: "Сделано в BitPull Studio · bitpull.cloud/studio",
  id: "Dibuat dengan BitPull Studio · bitpull.cloud/studio",
  de: "Erstellt mit BitPull Studio · bitpull.cloud/studio",
  it: "Fatto con BitPull Studio · bitpull.cloud/studio",
};
export const STUDIO_HASHTAG = "#BitPullStudio";
/** The line under a post: the signature in its language and the hashtag. */
export const signatureLine = (lang?: string) => `${STUDIO_SIGNATURE[lang ?? ""] ?? STUDIO_SIGNATURE.en} ${STUDIO_HASHTAG}`;
