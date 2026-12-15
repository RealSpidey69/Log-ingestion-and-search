import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

const base = process.env.LOG_URL || "http://127.0.0.1:3400";
const scenarios = [
  ["auth", "error", "Access token expired", 401],
  ["auth", "info", "Session created", 201],
  ["auth", "warn", "Login retry requested", 429],
  ["payments", "info", "Payment authorized", 200],
  ["payments", "error", "Payment gateway timeout", 504],
  ["web", "debug", "Cache hit for home page", 200],
  ["web", "info", "Home page rendered", 200],
];
function entry(ago = 0) {
  const [service, level, message, status] =
    scenarios[Math.floor(Math.random() * scenarios.length)];
  return {
    service,
    level,
    message,
    timestamp: new Date(Date.now() - ago).toISOString(),
    fields: {
      requestId: randomUUID(),
      status,
      environment: "demo",
      durationMs: Math.round(Math.random() * 230),
    },
  };
}
async function send(logs) {
  const response = await fetch(base + "/api/logs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(logs),
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok)
    throw Error(
      "Ingestion returned " + response.status + " " + (await response.text()),
    );
  console.log("Emitted", (await response.json()).accepted, "logs");
}
await send(
  Array.from({ length: 90 }, () => entry(Math.floor(Math.random() * 3540000))),
);
if (!process.argv.includes("--once")) {
  while (true) {
    await delay(1200);
    try {
      await send([entry()]);
    } catch (error) {
      console.error(error.message);
    }
  }
}
