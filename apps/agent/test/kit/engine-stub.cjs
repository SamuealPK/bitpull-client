// Stands in for llama-server and ggml-rpc-server: same arguments, same way of failing, no model.
// Like the real engine, the host notices a lost computer only when it next needs it, and then stops.
const http = require("node:http");
const net = require("node:net");
const { appendFileSync } = require("node:fs");

// Test processes end with the test runner, even when it is killed without cleaning up: otherwise they
// stay behind, keep calling ports that later tests reuse, and make those tests fail for no reason.
const kitRunner = Number(process.env.KIT_RUNNER);
if (kitRunner) {
  setInterval(() => {
    try {
      process.kill(kitRunner, 0);
    } catch {
      process.exit(0);
    }
  }, 2000).unref();
}
const [role, ...args] = process.argv.slice(2);
const opt = (name) => args[args.indexOf(name) + 1];
if (process.env.KIT_PIDS) appendFileSync(process.env.KIT_PIDS, `${process.pid}\n`);

/** Frames of 4 bytes of length plus data, in both directions. */
function frames(socket, onFrame) {
  let buf = Buffer.alloc(0);
  socket.on("data", (d) => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32BE(0)) {
      const n = buf.readUInt32BE(0);
      onFrame(buf.subarray(4, 4 + n));
      buf = buf.subarray(4 + n);
    }
  });
}
const frame = (data) => Buffer.concat([Buffer.from([0, 0, 0, 0].map((_, i) => (data.length >>> (24 - i * 8)) & 255)), data]);

if (role === "ggml-rpc-server") {
  net
    .createServer((s) => {
      s.on("error", () => s.destroy());
      frames(s, (d) => s.write(frame(d)));
    })
    .listen(Number(opt("-p")), "127.0.0.1");
} else {
  const crash = () => {
    process.stderr.write("/x/ggml-rpc.cpp:1: Remote RPC server crashed or returned malformed response\n5   libsystem_pthread.dylib   0x0000000195578b80 thread_start + 8\n");
    process.exit(134);
  };
  const peers = opt("--rpc").split(",").map((endpoint) => {
    const [host, port] = endpoint.split(":");
    const socket = net.connect(Number(port), host);
    const peer = { socket, waiting: [], gone: false };
    socket.on("error", () => (peer.gone = true));
    socket.on("close", () => (peer.gone = true));
    frames(socket, (d) => peer.waiting.shift()?.(d));
    return peer;
  });
  /** One round trip through every other computer; a real answer needs them all. */
  const roundTrip = (bytes) =>
    Promise.all(
      peers.map((p) => {
        if (p.gone) crash();
        return new Promise((resolve) => {
          p.waiting.push(resolve);
          p.socket.write(frame(Buffer.alloc(bytes, 7)));
        });
      }),
    );
  let loaded = false;
  // Sending the model: far larger than one frame of the tunnel.
  roundTrip(3_000_000).then(() => (loaded = true));
  http
    .createServer((req, res) => {
      const json = (status, body) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (req.url === "/health") return loaded ? json(200, { status: "ok" }) : json(503, { error: "loading" });
      if (req.headers.authorization !== `Bearer ${opt("--api-key")}`) return json(401, {});
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", async () => {
        const request = JSON.parse(body);
        const text = String(request.messages.at(-1).content);
        const tokens = Math.ceil(text.length / 4);
        if (tokens > Number(opt("-c"))) {
          return json(400, { error: { code: 400, type: "exceed_context_size_error", message: "the request exceeds the available context size", n_prompt_tokens: tokens, n_ctx: Number(opt("-c")) } });
        }
        await roundTrip(200_000);
        if (request.stream) {
          res.writeHead(200, { "content-type": "text/event-stream" });
          let stopped = false;
          res.on("close", () => {
            stopped = !res.writableFinished;
            if (stopped && process.env.KIT_PIDS) appendFileSync(`${process.env.KIT_PIDS}.stopped`, "answer stopped\n");
          });
          const words = text === "slow" ? Array.from({ length: 200 }, (_, i) => `word${i} `) : ["Echo ", "word ", "by ", "word"];
          for (const content of words) {
            if (stopped) return;
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
            await new Promise((r) => setTimeout(r, text === "slow" ? 50 : 5));
          }
          res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 3, completion_tokens: words.length }, timings: { predicted_per_second: 12.34 } })}\n\n`);
          return res.end("data: [DONE]\n\n");
        }
        json(200, { choices: [{ message: { content: `Echo from ${peers.length + 1} computers: ${text}` } }], usage: { prompt_tokens: tokens, completion_tokens: 5 } });
      });
    })
    .listen(Number(opt("--port")), "127.0.0.1");
}
