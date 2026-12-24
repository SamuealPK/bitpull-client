import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Tests never touch the real ~/.bitpull of the person running them.
process.env.BITPULL_HOME = mkdtempSync(join(tmpdir(), "bitpull-test-home-"));
// Nor the skills other tools keep in that person's home (~/.claude/skills, ~/.agents/skills).
process.env.BITPULL_OTHER_TOOLS_HOME = mkdtempSync(join(tmpdir(), "bitpull-test-other-home-"));
process.env.BITPULL_TEST_FREE_DISK = String(1e12);
// Nor show notifications on that person's screen (scheduled tasks).
process.env.BITPULL_NO_NOTIFY = "1";
// Nor build project indexes with the person's own Ollama when a test opens a project.
process.env.BITPULL_NO_INDEX = "1";
// Nor install language servers to check the agent's changes (a test turns it on by itself).
process.env.BITPULL_NO_DIAGNOSTICS = "1";
// Nor reach the Lemonade engine the person may have running on its usual port.
process.env.BITPULL_LEMONADE_PORT = String(20000 + Math.floor(Math.random() * 20000));
// Nor keep agents across app restarts in the shared test home (a test turns it on with its own home).
process.env.BITPULL_NO_PERSIST = "1";

// Nor the Blender installed on that computer (renders plan without it, as on a computer that has none).
process.env.BITPULL_BLENDER = "none";
// A busy AI provider is asked again after seconds: not in tests.
process.env.BITPULL_TEST_NO_WAIT = "1";
