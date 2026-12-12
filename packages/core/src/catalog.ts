/**
 * Open AI models that BitPull users can install with one click and share with the community.
 * Only models whose licence allows serving them to third parties (Apache-2.0, MIT, BSD, Gemma
 * terms) are listed; licences checked on 2 Nov 2026 against the model cards and licence files.
 */

export type AiTask =
  | "chat" // text and code
  | "vision" // image → text
  | "ocr" // document image → text
  | "translate"
  | "embed" // text → vectors
  | "rerank" // order documents by relevance
  | "decide" // state + typed questions → probabilities (CLM, 2026-12-12)
  | "image" // text → image
  | "upscale" // image → bigger image
  | "stt" // speech → text
  | "tts" // text → speech
  | "music"; // text (+ lyrics) → music

/** Ollama: text, vision, OCR, embeddings. Lemonade: images, speech, music, reranking, upscaling. CLM: decisions. */
export type AiRuntime = "ollama" | "lemonade" | "clm";

export type Platform = "darwin-arm64" | "darwin-x64" | "win32-x64" | "linux-x64";

export interface OpenModel {
  /** Name used by the runtime and in jobs, e.g. "qwen3.5:4b" or "Z-Image-Turbo". */
  id: string;
  name: string;
  tasks: AiTask[];
  runtime: AiRuntime;
  /** Lemonade backend ("recipe") the model needs. */
  recipe?: "sd-cpp" | "whispercpp" | "kokoro" | "llamacpp" | "acestep";
  sizeGb: number;
  /** Memory (RAM, or unified memory on Apple silicon) needed to run it comfortably. */
  minRamGb: number;
  license: string;
  /** Platforms where the runtime supports this model; absent = every platform of the runtime. */
  platforms?: Platform[];
  /** Suggested first choice for its task. */
  recommended?: boolean;
}

const LEMONADE_PLATFORMS: Platform[] = ["darwin-arm64", "win32-x64", "linux-x64"];

export const OPEN_MODELS: OpenModel[] = [
  // Text and code (Ollama)
  { id: "qwen3.5:4b", name: "Qwen 3.5 4B", tasks: ["chat", "translate"], runtime: "ollama", sizeGb: 3.4, minRamGb: 8, license: "Apache-2.0", recommended: true },
  { id: "qwen3.5:9b", name: "Qwen 3.5 9B", tasks: ["chat", "translate"], runtime: "ollama", sizeGb: 6.6, minRamGb: 16, license: "Apache-2.0" },
  { id: "gemma4:e4b", name: "Gemma 4 E4B", tasks: ["chat", "vision", "translate"], runtime: "ollama", sizeGb: 6.6, minRamGb: 12, license: "Apache-2.0", recommended: true },
  { id: "gemma4:12b", name: "Gemma 4 12B", tasks: ["chat", "translate"], runtime: "ollama", sizeGb: 7.7, minRamGb: 16, license: "Apache-2.0" },
  { id: "gpt-oss:20b", name: "gpt-oss 20B", tasks: ["chat"], runtime: "ollama", sizeGb: 14, minRamGb: 24, license: "Apache-2.0" },
  { id: "qwen3.6:27b", name: "Qwen 3.6 27B", tasks: ["chat", "vision", "translate"], runtime: "ollama", sizeGb: 18, minRamGb: 32, license: "Apache-2.0" },
  { id: "qwen3.6:35b", name: "Qwen 3.6 35B", tasks: ["chat", "translate"], runtime: "ollama", sizeGb: 23, minRamGb: 48, license: "Apache-2.0" },
  // Decisions (2026-12-12): CLM-8B (Contrastive-LM, Apache-2.0), Qwen3-8B (Apache-2.0) read by llama.cpp and its 75 MB
  // decision head: answers yes/no, choices and scores in a fraction of a second, used by BitPull to shorten long
  // conversations without summarising them and to pick the best of several answers.
  { id: "clm-8b", name: "CLM 8B (decisions)", tasks: ["decide"], runtime: "clm", sizeGb: 8.8, minRamGb: 16, license: "Apache-2.0", recommended: true },
  // Vision (Ollama)
  { id: "qwen3-vl:2b", name: "Qwen3-VL 2B", tasks: ["vision"], runtime: "ollama", sizeGb: 1.9, minRamGb: 8, license: "Apache-2.0" },
  { id: "qwen3-vl:4b", name: "Qwen3-VL 4B", tasks: ["vision"], runtime: "ollama", sizeGb: 3.3, minRamGb: 8, license: "Apache-2.0", recommended: true },
  { id: "qwen3-vl:8b", name: "Qwen3-VL 8B", tasks: ["vision"], runtime: "ollama", sizeGb: 6.2, minRamGb: 16, license: "Apache-2.0" },
  // OCR (Ollama)
  { id: "glm-ocr", name: "GLM-OCR", tasks: ["ocr"], runtime: "ollama", sizeGb: 2.7, minRamGb: 8, license: "MIT", recommended: true },
  { id: "deepseek-ocr:3b", name: "DeepSeek-OCR 3B", tasks: ["ocr"], runtime: "ollama", sizeGb: 6.7, minRamGb: 16, license: "MIT" },
  // Translation (Ollama; Gemma terms allow hosted use under Google's prohibited-use policy)
  { id: "translategemma:4b", name: "TranslateGemma 4B", tasks: ["translate"], runtime: "ollama", sizeGb: 3.3, minRamGb: 8, license: "Gemma Terms of Use", recommended: true },
  // Embeddings (Ollama)
  { id: "qwen3-embedding:0.6b", name: "Qwen3 Embedding 0.6B", tasks: ["embed"], runtime: "ollama", sizeGb: 0.64, minRamGb: 4, license: "Apache-2.0", recommended: true },
  { id: "bge-m3", name: "BGE-M3", tasks: ["embed"], runtime: "ollama", sizeGb: 1.2, minRamGb: 4, license: "MIT" },
  { id: "nomic-embed-text", name: "Nomic Embed Text", tasks: ["embed"], runtime: "ollama", sizeGb: 0.27, minRamGb: 4, license: "Apache-2.0" },
  // Images (Lemonade, stable-diffusion.cpp)
  { id: "Z-Image-Turbo", name: "Z-Image Turbo", tasks: ["image"], runtime: "lemonade", recipe: "sd-cpp", sizeGb: 20.7, minRamGb: 24, license: "Apache-2.0", platforms: LEMONADE_PLATFORMS, recommended: true },
  { id: "Flux-2-Klein-4B", name: "FLUX.2 klein 4B", tasks: ["image"], runtime: "lemonade", recipe: "sd-cpp", sizeGb: 16.1, minRamGb: 16, license: "Apache-2.0", platforms: LEMONADE_PLATFORMS },
  { id: "Qwen-Image-GGUF", name: "Qwen-Image", tasks: ["image"], runtime: "lemonade", recipe: "sd-cpp", sizeGb: 18.2, minRamGb: 24, license: "Apache-2.0", platforms: LEMONADE_PLATFORMS },
  { id: "RealESRGAN-x4plus", name: "Real-ESRGAN ×4", tasks: ["upscale"], runtime: "lemonade", recipe: "sd-cpp", sizeGb: 0.064, minRamGb: 4, license: "BSD-3-Clause", platforms: LEMONADE_PLATFORMS, recommended: true },
  // Speech to text (Lemonade, whisper.cpp)
  { id: "Whisper-Base", name: "Whisper Base", tasks: ["stt"], runtime: "lemonade", recipe: "whispercpp", sizeGb: 0.15, minRamGb: 4, license: "MIT", platforms: LEMONADE_PLATFORMS },
  { id: "Whisper-Large-v3-Turbo", name: "Whisper Large v3 Turbo", tasks: ["stt"], runtime: "lemonade", recipe: "whispercpp", sizeGb: 1.62, minRamGb: 8, license: "MIT", platforms: LEMONADE_PLATFORMS, recommended: true },
  // Text to speech (Lemonade, Kokoro)
  { id: "kokoro-v1", name: "Kokoro 82M", tasks: ["tts"], runtime: "lemonade", recipe: "kokoro", sizeGb: 0.35, minRamGb: 4, license: "Apache-2.0", platforms: LEMONADE_PLATFORMS, recommended: true },
  // Reranking (Lemonade, llama.cpp)
  { id: "bge-reranker-v2-m3-GGUF", name: "BGE Reranker v2 M3", tasks: ["rerank"], runtime: "lemonade", recipe: "llamacpp", sizeGb: 0.64, minRamGb: 4, license: "Apache-2.0", platforms: LEMONADE_PLATFORMS, recommended: true },
  // Music (Lemonade, ACE-Step; GPU backends on Windows and Linux only)
  { id: "ACE-Step-Music", name: "ACE-Step 1.5", tasks: ["music"], runtime: "lemonade", recipe: "acestep", sizeGb: 10.5, minRamGb: 16, license: "MIT", platforms: ["win32-x64", "linux-x64"], recommended: true },
];

/**
 * Models that are never lent: the ones that run in someone else's cloud, as they would use the lender's
 * personal subscription (BitPull never shares people's subscriptions or credentials).
 *
 * Models whose licence limits commercial use (FLUX dev, MusicGen, NLLB, XTTS, research licences…)
 * may be lent by the owner's decision of 2026-11-09; the terms of use tell lenders and askers to
 * respect each model's licence (see legal/terms).
 */
const NOT_SHAREABLE = [/:cloud$|-cloud$/i];

export function isShareable(model: string): boolean {
  return !NOT_SHAREABLE.some((re) => re.test(model));
}

export function catalogModel(id: string): OpenModel | undefined {
  return OPEN_MODELS.find((m) => m.id === id);
}

/** Tasks a model can serve: from the catalogue, or "chat" for other installed Ollama models. */
export function modelTasks(id: string): AiTask[] {
  return catalogModel(id)?.tasks ?? (id.includes(":") || /^[\w.-]+$/.test(id) ? ["chat"] : []);
}

export function supportsTask(id: string, task: AiTask): boolean {
  const tasks = modelTasks(id);
  // A vision-capable model also answers text-only chats, and chat models also translate.
  return tasks.includes(task) || (task === "chat" && tasks.includes("vision")) || (task === "translate" && tasks.includes("chat"));
}

export function modelsFor(platform: Platform, ramGb: number) {
  return OPEN_MODELS.map((m) => ({
    ...m,
    available: !m.platforms || m.platforms.includes(platform),
    fits: ramGb >= m.minRamGb,
  }));
}
