import { describe, expect, it } from "vitest";
import { voiceModelFor } from "../src/voice.js";

const GB = 1024 ** 3;

describe("the voice set up by itself", () => {
  it("chooses the Whisper that suits the computer", () => {
    expect(voiceModelFor("darwin", "arm64", 16 * GB)).toBe("Whisper-Large-v3-Turbo");
    expect(voiceModelFor("darwin", "arm64", 8 * GB)).toBe("Whisper-Large-v3-Turbo");
    expect(voiceModelFor("darwin", "arm64", 6 * GB)).toBe("Whisper-Base");
    expect(voiceModelFor("win32", "x64", 32 * GB)).toBe("Whisper-Large-v3-Turbo");
    expect(voiceModelFor("linux", "x64", 4 * GB)).toBe("Whisper-Base");
  });

  it("leaves computers where the speech engine does not run to the network", () => {
    expect(voiceModelFor("darwin", "x64", 16 * GB)).toBeNull();
    expect(voiceModelFor("linux", "arm64", 16 * GB)).toBeNull();
  });
});
