import { describe, expect, it } from "vitest";
import { onnxMetadata, OPEN_VOICES, openVoiceFor, piperMetadata, piperTokens } from "../src/openvoices.js";

// Open voices for dubbing (2026-12-12): Piper's voices turned into what sherpa-onnx reads.
describe("open voices", () => {
  it("writes the model's metadata byte for byte as sherpa-onnx's own German package has it", () => {
    const meta = piperMetadata({ espeak: { voice: "de" }, audio: { sample_rate: 22050 }, num_speakers: 1, language: { name_english: "German" } });
    // The tail of vits-piper-de_DE-thorsten-medium/de_DE-thorsten-medium.onnx, from sherpa-onnx's tts-models release.
    const theirs = Buffer.from("r\x12\n\nmodel_type\x12\x04vitsr\x10\n\x07comment\x12\x05piperr\x12\n\x08language\x12\x06Germanr\x0b\n\x05voice\x12\x02der\x0f\n\nhas_espeak\x12\x011r\x0f\n\nn_speakers\x12\x011r\x14\n\x0bsample_rate\x12\x0522050", "latin1");
    expect(onnxMetadata(meta)).toEqual(theirs);
  });

  it("makes tokens.txt from the phoneme map, and long values get a multi-byte length", () => {
    expect(piperTokens({ phoneme_id_map: { _: [0], "^": [1], " ": [3] } })).toBe("_ 0\n^ 1\n  3\n");
    const long = onnxMetadata({ k: "x".repeat(300) });
    expect(long[0]).toBe(0x72);
    expect(long.subarray(1, 3)).toEqual(Buffer.from([0xb2, 0x02])); // 306 bytes: key field (3) + value field (1 + 2 + 300)
  });

  it("covers German, Russian, Arabic and Bengali, with a licence that allows commercial use; not Indonesian", () => {
    for (const l of ["de", "ru", "ar", "bn"]) expect(openVoiceFor(l).length).toBeGreaterThan(0);
    expect(openVoiceFor("id")).toEqual([]);
    for (const v of Object.values(OPEN_VOICES).flat()) {
      expect(v.onnx).toMatch(/^[0-9a-f]{64}$/);
      expect(v.licence).toMatch(/CC0|CC BY/);
    }
  });
});
