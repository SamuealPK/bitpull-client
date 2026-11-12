// Starts a shell the way the app does, runs a program in the background, then waits to be killed.
import { Terminals } from "../../src/terminal.js";
const t = new Terminals();
let out = "";
const s = t.open({}, process.argv[2]!, 80, 24, (d) => {
  out += d;
  const m = /BG=(\d+)/.exec(out);
  if (m) console.log(JSON.stringify({ shell: s.pty.pid, bg: Number(m[1]) }));
}, () => undefined);
setTimeout(() => s.pty.write("sleep 301 & echo BG=$!\r"), 400);
setInterval(() => undefined, 1000);
