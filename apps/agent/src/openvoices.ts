import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { bitpullHome } from "./config.js";
import { downloadVerified } from "./group.js";

/**
 * Open voices for the languages Kokoro does not speak (2026-12-12, gap review: dubbing without paid voices).
 *
 * Engine: sherpa-onnx (Apache-2.0, k2-fsa), its ready-made program for each system, which reads Piper's voices
 * (VITS + espeak-ng). Piper's own last MIT build is broken on macOS (an x86_64 program without its ONNX library), so it
 * is not used. Voices: Piper's, chosen for a licence that allows commercial use:
 * - German: thorsten (dataset CC0);
 * - Russian: denis and dmitri (datasets CC0);
 * - Arabic: clartts (Classical Arabic audiobook, CC BY 4.0: credited in the voice's note and in llms.txt);
 * - Bengali: google (OpenSLR 37, CC BY-SA 4.0, and the CMU Indic licence), 16 speakers.
 * Indonesian has no Piper voice with a clear licence (news_tts points to an unrelated dataset), so it keeps the paid
 * voices. Everything runs on this computer, free, on the processor; each file is checked against its SHA-256.
 *
 * Piper's files are turned into what sherpa-onnx reads, here: tokens.txt from the voice's phoneme map, and the
 * model's metadata (ONNX metadata_props) appended to the model file (protobuf merges repeated fields), exactly as
 * sherpa-onnx's own packages are made.
 */

const SHERPA_VERSION = "2.0.4";
const SHERPA: Record<string, { file: string; sha256: string }> = {
  "darwin-arm64": { file: "sherpa-onnx-v2.0.4-osx-arm64-shared.tar.bz2", sha256: "c90764fa60b1a9df34e67e2770a41d1f55e7e412c0f8a38cf43415b5ab8e028e" },
  "darwin-x64": { file: "sherpa-onnx-v2.0.4-osx-x64-shared.tar.bz2", sha256: "c4b5c47486516affccd26200e14dd0c4553fee1e8239bce901dac4e9948d7bf5" },
  "linux-x64": { file: "sherpa-onnx-v2.0.4-linux-x64-shared.tar.bz2", sha256: "941e4d2617bd6cc7a57c0b5db13d1066cecaf1972c500e885bbfd754d441f4d0" },
  "linux-arm64": { file: "sherpa-onnx-v2.0.4-linux-aarch64-shared-cpu.tar.bz2", sha256: "e17a7c8a8871863f7d6ea5521d33b1ac9700dbf5ee131772834fbe17a1eced4e" },
  "win32-x64": { file: "sherpa-onnx-v2.0.4-win-x64-shared-MT-Release.tar.bz2", sha256: "111d4a471e049b65137bef589837f4fdcab4d4732cc4e4a7f2412f16063d41bc" },
  "win32-arm64": { file: "sherpa-onnx-v2.0.4-win-arm64-shared-MT-Release.tar.bz2", sha256: "3d47e4be9a235fbee895c3e0ab066480bcca29cde768acd9609645ddf51259a1" },
};
const ESPEAK = { url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/espeak-ng-data.tar.bz2", sha256: "4135ccf82e1f40613491c0874d4945ae9e9c7840933d8e25a6f9e003d9ebf533" };
/** Piper's voices at one fixed revision of rhasspy/piper-voices. */
const PIPER_REV = "5e5cbfd83ff2692b1220d72e3effc4a4a62c6dd7";

export type OpenVoice = { id: string; name: string; kind: "f" | "m"; language: string; path: string; onnx: string; json: string; speaker?: number; licence: string };

export const OPEN_VOICES: Record<string, OpenVoice[]> = {
  de: [{ id: "piper:de_thorsten", name: "Thorsten", kind: "m", language: "German", path: "de/de_DE/thorsten/medium/de_DE-thorsten-medium", onnx: "fd270eb3d1ebf91d763f8a0f949b1b1bebdfefaea18c3aaf8577dd34536e064f", json: "e5bb7410dcbbcc0be6f4544f6bc66612b315ab5cb3099ec44bb46d860bc7cca9", licence: "Thorsten-Voice dataset, CC0" }],
  ru: [
    { id: "piper:ru_denis", name: "Denis", kind: "m", language: "Russian", path: "ru/ru_RU/denis/medium/ru_RU-denis-medium", onnx: "879bc365cb14d1380e3f5ed6044162ccf54c99f6161871569b7f830aec3ce841", json: "5891b94580ae739a8cdc5d17591db6800333f85164d13599aca893883d99b9eb", licence: "OHF-Voice datasets, CC0" },
    { id: "piper:ru_dmitri", name: "Dmitri", kind: "m", language: "Russian", path: "ru/ru_RU/dmitri/medium/ru_RU-dmitri-medium", onnx: "9ed9941bac7373f2ec1be36627e0e71a349a59ca5522d4363fd50701db05193a", json: "c3741c9c1558fc38e902fd80d39155c32a7d019d7d17e3a43eac66b7bd3fbe09", licence: "OHF-Voice datasets, CC0" },
  ],
  ar: [{ id: "piper:ar_clartts", name: "ClArTTS", kind: "m", language: "Arabic", path: "ar/ar_JO/clartts/medium/ar_JO-clartts-medium", onnx: "51b34b7b88800a6c76ec6e7ea9a6f968b7c8a76803ca7cf4410b0fc801bc8a09", json: "45a33261eefcb92547bda8a2dd3b3071dc3be1b55a9bdaed266a0dd2deb189bd", licence: "ClArTTS (clartts.com), CC BY 4.0" }],
  bn: [
    { id: "piper:bn_google_0", name: "Bangla 1", kind: "f", language: "Bengali", path: "bn/bn_BD/google/medium/bn_BD-google-medium", onnx: "825dd8c2315957e0287a14b9744eca1852a688bc369ae33cf8d005b28d9e4ab1", json: "d33f871f293f8351498884ee61b23eba39daf92e760e997d7532d819258788fb", speaker: 0, licence: "OpenSLR 37 (Google), CC BY-SA 4.0" },
    { id: "piper:bn_google_1", name: "Bangla 2", kind: "m", language: "Bengali", path: "bn/bn_BD/google/medium/bn_BD-google-medium", onnx: "825dd8c2315957e0287a14b9744eca1852a688bc369ae33cf8d005b28d9e4ab1", json: "d33f871f293f8351498884ee61b23eba39daf92e760e997d7532d819258788fb", speaker: 1, licence: "OpenSLR 37 (Google), CC BY-SA 4.0" },
  ],
};

const run = promisify(execFile);
const root = () => join(bitpullHome(), "runtimes", "openvoices");

/** One protobuf length-delimited field. */
function field(tag: number, data: Buffer): Buffer {
  const head: number[] = [(tag << 3) | 2];
  let n = data.length;
  while (n > 127) {
    head.push((n & 127) | 128);
    n >>>= 7;
  }
  head.push(n);
  return Buffer.concat([Buffer.from(head), data]);
}

/** ONNX metadata_props entries (ModelProto field 14: key 1, value 2), to append to a model file. */
export function onnxMetadata(props: Record<string, string>): Buffer {
  return Buffer.concat(Object.entries(props).map(([k, v]) => field(14, Buffer.concat([field(1, Buffer.from(k, "utf8")), field(2, Buffer.from(v, "utf8"))]))));
}

/** sherpa-onnx's tokens.txt from a Piper voice's config: one "symbol id" a line. */
export function piperTokens(config: { phoneme_id_map: Record<string, number[]> }): string {
  return Object.entries(config.phoneme_id_map).map(([s, ids]) => `${s} ${ids[0]}`).join("\n") + "\n";
}

/** What sherpa-onnx expects in a Piper voice's metadata. */
export function piperMetadata(config: { espeak: { voice: string }; audio: { sample_rate: number }; num_speakers?: number; language?: { name_english?: string } }): Record<string, string> {
  return { model_type: "vits", comment: "piper", language: config.language?.name_english ?? "", voice: config.espeak.voice, has_espeak: "1", n_speakers: String(config.num_speakers ?? 1), sample_rate: String(config.audio.sample_rate) };
}

export const openVoiceFor = (language: string) => OPEN_VOICES[language.slice(0, 2)] ?? [];
export const openVoicesSupported = () => !!SHERPA[`${process.platform}-${process.arch}`];

async function untar(archive: string, into: string) {
  await mkdir(into, { recursive: true });
  // tar reads bzip2 on macOS, Linux and Windows 10 and later (bsdtar).
  await run("tar", ["-xjf", archive, "-C", into], { timeout: 10 * 60_000, windowsHide: true });
}

/** The engine's program, installed on first use. */
async function engine(onProgress: (p: number) => void): Promise<{ exe: string; espeak: string }> {
  const a = SHERPA[`${process.platform}-${process.arch}`];
  if (!a) throw new Error("open_voices_unsupported");
  const dir = join(root(), `sherpa-onnx-${SHERPA_VERSION}`);
  const exe = join(dir, a.file.replace(/\.tar\.bz2$/, ""), "bin", process.platform === "win32" ? "sherpa-onnx-offline-tts.exe" : "sherpa-onnx-offline-tts");
  const espeak = join(root(), "espeak-ng-data");
  if (!existsSync(exe)) {
    await mkdir(root(), { recursive: true });
    const tmp = join(root(), a.file);
    await downloadVerified(`https://github.com/k2-fsa/sherpa-onnx/releases/download/v${SHERPA_VERSION}/${a.file}`, tmp, a.sha256, (p) => onProgress(p * 0.5));
    await untar(tmp, dir);
    await rm(tmp, { force: true });
  }
  if (!existsSync(join(espeak, "phontab"))) {
    const tmp = join(root(), "espeak-ng-data.tar.bz2");
    await downloadVerified(ESPEAK.url, tmp, ESPEAK.sha256, (p) => onProgress(50 + p * 0.1));
    await untar(tmp, root());
    await rm(tmp, { force: true });
  }
  return { exe, espeak };
}

/** A voice's files ready for sherpa-onnx (downloaded once, then turned into its format). */
async function voiceFiles(v: OpenVoice, onProgress: (p: number) => void): Promise<{ model: string; tokens: string }> {
  const name = v.path.split("/").pop()!;
  const dir = join(root(), "voices", name);
  const model = join(dir, "model.onnx");
  const tokens = join(dir, "tokens.txt");
  if (existsSync(model) && existsSync(tokens)) return { model, tokens };
  await mkdir(dir, { recursive: true });
  const base = `https://huggingface.co/rhasspy/piper-voices/resolve/${PIPER_REV}/${v.path}`;
  await downloadVerified(`${base}.onnx.json`, join(dir, "voice.onnx.json"), v.json, () => undefined);
  await downloadVerified(`${base}.onnx`, join(dir, "voice.onnx"), v.onnx, (p) => onProgress(60 + p * 0.4));
  const config = JSON.parse(await readFile(join(dir, "voice.onnx.json"), "utf8"));
  await writeFile(tokens, piperTokens(config));
  await writeFile(join(dir, "model.part"), Buffer.concat([await readFile(join(dir, "voice.onnx")), onnxMetadata(piperMetadata(config))]));
  await rename(join(dir, "model.part"), model);
  await rm(join(dir, "voice.onnx"), { force: true });
  return { model, tokens };
}

/**
 * Reads a text aloud with an open voice on this computer: WAV bytes. Installs the engine and the voice the first time
 * (about 40 MB for the engine, 7 MB of pronunciation data, 60–75 MB a voice).
 */
export async function speakOpen(voiceId: string, text: string, onProgress: (p: number) => void = () => undefined): Promise<Buffer> {
  const v = Object.values(OPEN_VOICES).flat().find((x) => x.id === voiceId);
  if (!v) throw new Error("open_voice_unknown");
  const { exe, espeak } = await engine(onProgress);
  const { model, tokens } = await voiceFiles(v, onProgress);
  const out = join(root(), `out-${process.pid}-${Date.now()}.wav`);
  try {
    await run(exe, [`--vits-model=${model}`, `--vits-tokens=${tokens}`, `--vits-data-dir=${espeak}`, `--sid=${v.speaker ?? 0}`, "--num-threads=2", `--output-filename=${out}`, text], { timeout: 10 * 60_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
    return await readFile(out);
  } finally {
    await rm(out, { force: true });
  }
}

/** Whether the engine is already on this computer (for the dubbing's message: first use downloads it). */
export async function openVoicesInstalled(): Promise<boolean> {
  return existsSync(root()) && (await readdir(root()).catch(() => [] as string[])).some((d) => d.startsWith("sherpa-onnx-"));
}
