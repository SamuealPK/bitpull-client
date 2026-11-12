import { join } from "node:path";
import { CoordinatorClient } from "../../src/client.js";
import { bitpullHome, loadConfig, saveConfig } from "../../src/config.js";
import { startControlServer } from "../../src/control.js";
import { startNode } from "../../src/node.js";
import type { AgentContext } from "../../src/tools.js";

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
/** The real app, in its own process, built the way it is released, with a stand-in for the engine. */
const env = process.env as Record<string, string>;
async function main() {
  const config = await loadConfig();
  config.coordinatorUrl = env.KIT_COORDINATOR!;
  config.token = env.KIT_TOKEN!;
  config.ollamaUrl = "http://127.0.0.1:9";
  config.lending = { ...config.lending, enabled: true, paused: false, idleMinutes: 0, onlyOnAc: false, containers: false, keepAwake: false, maxMemoryMb: 2048 };
  await saveConfig(config);
  const ctx: AgentContext = { config, client: new CoordinatorClient(config.coordinatorUrl, config.token), save: () => saveConfig(config), deviceHash: env.KIT_DEVICE!, groupReadyWaitMs: 2000 };
  const node = await startNode(ctx, bitpullHome(), {
    heartbeatMs: 200,
    workerPollMs: 100,
    groups: {
      program: (name) => ({ exe: process.execPath, args: [env.KIT_STUB!, name] }),
      modelFile: join(bitpullHome(), "model.gguf"),
      keepaliveMs: Number(env.KIT_KEEPALIVE_MS),
      retryMs: 300,
      localGpu: true,
      directAddresses: () => (env.KIT_DIRECT ? ["127.0.0.1"] : []),
      // A firewall in the way: the offered port cannot be reached.
      directRoute: (to) => (env.KIT_DIRECT === "blocked" ? { host: to.host, port: 9 } : to),
    },
  });
  const control = await startControlServer(ctx, node, 0);
  console.log(JSON.stringify({ port: (control.address() as { port: number }).port, token: config.controlToken, nodeId: config.nodeId }));
}

void main();
