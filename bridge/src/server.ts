import { BrowsmeBridgeServer } from "./bridgeServer.js";

const host = process.env.BROWSME_HOST || "127.0.0.1";
const port = Number(process.env.BROWSME_PORT || 9229);
const authToken = process.env.BROWSME_TOKEN || "";

const bridge = new BrowsmeBridgeServer({ host, port, authToken });

async function main() {
  const info = await bridge.start();
  console.log(
    `[Browsme Bridge] Listening on ${info.wsUrl} (HTTP API: http://${info.host}:${info.port}/api/status)`
  );

  const shutdown = async () => {
    console.log("[Browsme Bridge] Shutting down...");
    await bridge.stop();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

main().catch((err) => {
  console.error("[Browsme Bridge] Fatal:", err);
  process.exit(1);
});
