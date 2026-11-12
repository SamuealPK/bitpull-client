import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Tests never touch the real ~/.bitpull of the person running them.
process.env.BITPULL_HOME = mkdtempSync(join(tmpdir(), "bitpull-test-home-"));
process.env.BITPULL_TEST_FREE_DISK = String(1e12);
// Nor show notifications on that person's screen (scheduled tasks).
process.env.BITPULL_NO_NOTIFY = "1";
