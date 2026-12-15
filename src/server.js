import { createServer } from "node:http";
import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { openStore, parseEntries } from "./store.js";
import { parseQuery } from "./query.js";

const day = 86400000;
const files = {
  "/": ["../ui/index.html", "text/html"],
  "/app.js": ["../dist/app.js", "text/javascript"],
  "/app.css": ["../dist/app.css", "text/css"],
};

async function readBody(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size <= 1024 * 1024) chunks.push(chunk);
  }
  if (size > 1024 * 1024)
    throw Object.assign(Error("Body exceeds 1 MiB"), { status: 413 });
  try {
    return JSON.parse(Buffer.concat(chunks));
  } catch {
    throw Object.assign(Error("Invalid JSON"), { status: 400 });
  }
}

function cursor(raw, fallback = 0) {
  if (raw === null || raw === undefined) return fallback;
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)))
    throw Error("Invalid cursor");
  return Number(raw);
}

export function createLogServer({ filename, retentionDays = 30 }) {
  const store = openStore(filename);
  const streams = new Set();
  const prune = () => store.prune(Date.now() - retentionDays * day);
  const cleanup = setInterval(prune, 3600000);
  cleanup.unref();
  prune();
  const json = (response, status, body) =>
    response
      .writeHead(status, {
        "content-type": "application/json",
        "cache-control": "no-store",
      })
      .end(JSON.stringify(body));
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, "http://localhost");
      const { pathname, searchParams } = url;
      if (pathname === "/api/logs" && request.method === "POST") {
        const body = await readBody(request);
        let entries;
        try {
          entries = parseEntries(body);
        } catch (error) {
          return json(response, 400, { error: error.message });
        }
        if (
          entries.some((entry) => entry.ts < Date.now() - retentionDays * day)
        ) {
          return json(response, 400, {
            error: "Log is older than the retention period",
          });
        }
        store.ingest(entries);
        return json(response, 201, { accepted: entries.length });
      }
      if (
        request.method === "GET" &&
        ["/api/logs", "/api/volume", "/api/tail"].includes(pathname)
      ) {
        let filters, before, after, limit;
        try {
          filters = parseQuery(searchParams.get("q") ?? "");
          before = cursor(searchParams.get("before"));
          after = cursor(
            request.headers["last-event-id"] ?? searchParams.get("after"),
          );
          limit = cursor(searchParams.get("limit"), 100);
          if (limit < 1 || limit > 250)
            throw Error("Limit must be from 1 to 250");
        } catch (error) {
          return json(response, 400, { error: error.message });
        }
        const now = Date.now();
        if (pathname === "/api/logs")
          return json(
            response,
            200,
            store.search(filters, { now, before, limit }),
          );
        if (pathname === "/api/volume")
          return json(response, 200, store.volume(filters, now));
        if (streams.size >= 64)
          return json(response, 503, { error: "Too many live connections" });
        response.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache,no-transform",
          "x-accel-buffering": "no",
        });
        response.flushHeaders();
        streams.add(response);
        const tick = () => {
          try {
            if (response.writableLength > 1024 * 1024)
              return response.destroy();
            const entries = store.tail(filters, Date.now(), after);
            if (!entries.length) return response.write(": heartbeat\n\n");
            for (const entry of entries) {
              const writable = response.write(
                "id: " + entry.id + "\ndata: " + JSON.stringify(entry) + "\n\n",
              );
              after = entry.id;
              if (!writable) break;
            }
          } catch (error) {
            console.error(error.message);
            response.destroy();
          }
        };
        const timer = setInterval(tick, 1000);
        response.once("close", () => {
          clearInterval(timer);
          streams.delete(response);
        });
        return tick();
      }
      const file = files[pathname];
      if (request.method === "GET" && Array.isArray(file)) {
        const bytes = await readFile(new URL(file[0], import.meta.url));
        return response
          .writeHead(200, {
            "content-type": file[1],
            "x-content-type-options": "nosniff",
          })
          .end(bytes);
      }
      return json(response, 404, { error: "Not found" });
    } catch (error) {
      if (!error.status) console.error(error.message);
      if (!response.headersSent)
        return json(response, error.status ?? 500, {
          error: error.status ? error.message : "Request failed",
        });
      response.destroy();
    }
  });
  server.on("close", () => {
    clearInterval(cleanup);
    store.close();
  });
  server.stop = () => {
    for (const stream of streams) stream.destroy();
    return new Promise((resolve) => server.close(resolve));
  };
  return server;
}

if (import.meta.main) {
  const filename = process.env.DB_PATH || "data/logline.sqlite";
  const retentionDays = Number(process.env.RETENTION_DAYS || 30);
  if (!Number.isInteger(retentionDays) || retentionDays < 1)
    throw Error("RETENTION_DAYS must be a positive integer");
  await mkdir(dirname(filename), { recursive: true });
  const server = createLogServer({ filename, retentionDays });
  const port = Number(process.env.PORT || 3400);
  server.listen(port, process.env.HOST || "127.0.0.1", () =>
    console.log("Logline listening on port", port),
  );
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => server.stop());
}
