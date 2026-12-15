import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { parseQuery } from "../src/query.js";
import { createLogServer } from "../src/server.js";

test("parse structured filters and quoted phrases", () => {
  assert.deepEqual(
    parseQuery('level:error service:auth last 1h "token expired" OR'),
    {
      level: "error",
      service: "auth",
      duration: 3600000,
      terms: ["token expired", "OR"],
    },
  );
  for (const value of [
    "last 0h",
    "last 40d",
    "level:bogus",
    "service:",
    '"missing',
    "last 1h last 1d",
  ]) {
    assert.throws(() => parseQuery(value));
  }
});

test(
  "ingest, FTS, chart counts, cursor pagination and live tail",
  { timeout: 6000 },
  async (t) => {
    const server = createLogServer({ filename: ":memory:" }).listen(
      0,
      "127.0.0.1",
    );
    t.after(() => server.stop());
    await once(server, "listening");
    const base = "http://127.0.0.1:" + server.address().port;
    const post = (body) =>
      fetch(base + "/api/logs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const auth = {
      service: "auth",
      level: "error",
      message: "token expired",
      fields: { region: "eu-west" },
    };
    const query = encodeURIComponent(
      'level:error service:auth last 1h "token expired"',
    );
    const get = async (path) => (await fetch(base + path)).json();
    assert.equal((await post([auth, { ...auth, level: "bad" }])).status, 400);
    assert.equal((await get("/api/logs")).rows.length, 0);
    const entry = {
      ...auth,
      timestamp: new Date(Date.now() - 7200000).toISOString(),
    };
    assert.equal(
      (await post([auth, auth, { ...auth, service: "billing" }, entry])).status,
      201,
    );
    const page = await get("/api/logs?limit=1&q=" + query);
    assert.equal(page.rows.length, 1);
    assert.equal(page.cursor, 4);
    assert.equal(
      (await get("/api/logs?q=" + query + "&before=" + page.next)).rows[0].id,
      1,
    );
    assert.equal(
      (await get("/api/logs?q=" + encodeURIComponent('"eu-west"'))).rows.length,
      3,
    );
    const volume = await get("/api/volume?q=" + query);
    assert.equal(
      volume.buckets.reduce((sum, item) => sum + item.count, 0),
      2,
    );
    // A write between the search snapshot and stream connection must be replayed.
    assert.equal((await post(auth)).status, 201);
    const controller = new AbortController();
    t.after(() => controller.abort());
    const stream = await fetch(
      base + "/api/tail?q=" + query + "&after=" + page.cursor,
      { signal: controller.signal },
    );
    const reader = stream.body.getReader();
    const { value } = await reader.read();
    const text = new TextDecoder().decode(value);
    assert.match(text, /id: 5/);
    assert.match(text, /token expired/);
    await reader.cancel();
  },
);
