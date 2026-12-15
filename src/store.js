import { DatabaseSync } from "node:sqlite";
import { conditions, levels, servicePattern } from "./query.js";

export function parseEntries(payload, now = Date.now()) {
  const entries = Array.isArray(payload) ? payload : [payload];
  if (!entries.length || entries.length > 250)
    throw Error("Send between 1 and 250 logs");
  return entries.map((entry, index) => {
    const fail = (reason) => {
      throw Error("Log " + (index + 1) + ": " + reason);
    };
    if (!entry || typeof entry !== "object" || Array.isArray(entry))
      fail("expected an object");
    const { level, service, message, timestamp, fields = {} } = entry;
    if (typeof level !== "string" || !levels.includes(level.toLowerCase()))
      fail("invalid level");
    if (typeof service !== "string" || !servicePattern.test(service))
      fail("invalid service");
    if (typeof message !== "string" || !message.trim() || message.length > 8192)
      fail("message must contain 1–8192 characters");
    if (!fields || typeof fields !== "object" || Array.isArray(fields))
      fail("fields must be an object");
    const iso =
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
    const ts =
      timestamp === undefined
        ? now
        : typeof timestamp === "string" && iso.test(timestamp)
          ? Date.parse(timestamp)
          : NaN;
    if (!Number.isFinite(ts) || ts > now)
      fail("timestamp must be an ISO date at or before ingestion time");
    return {
      level: level.toLowerCase(),
      service,
      message,
      ts,
      fields: JSON.stringify(fields),
    };
  });
}

export function openStore(filename) {
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL, level TEXT NOT NULL, service TEXT NOT NULL,
      message TEXT NOT NULL, fields TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS log_time ON logs(ts);
    CREATE INDEX IF NOT EXISTS log_level_time ON logs(level,ts);
    CREATE INDEX IF NOT EXISTS log_service_time ON logs(service,ts);
    CREATE VIRTUAL TABLE IF NOT EXISTS logs_fts USING fts5(message, fields, content='logs', content_rowid='id');
    CREATE TRIGGER IF NOT EXISTS logs_index AFTER INSERT ON logs BEGIN
      INSERT INTO logs_fts(rowid,message,fields) VALUES(new.id,new.message,new.fields);
    END;
    CREATE TRIGGER IF NOT EXISTS logs_unindex AFTER DELETE ON logs BEGIN
      INSERT INTO logs_fts(logs_fts,rowid,message,fields) VALUES('delete',old.id,old.message,old.fields);
    END;
  `);
  const insert = db.prepare(
    "INSERT INTO logs(ts,level,service,message,fields) VALUES (?,?,?,?,?)",
  );
  const newest = db.prepare("SELECT COALESCE(MAX(id),0) AS cursor FROM logs");
  const sweep = db.prepare("DELETE FROM logs WHERE ts < ?");
  const readRows = (rows) =>
    rows.map((row) => ({ ...row, fields: JSON.parse(row.fields) }));
  return {
    close: () => db.close(),
    ingest(entries) {
      db.exec("BEGIN IMMEDIATE");
      try {
        for (const { ts, level, service, message, fields } of entries)
          insert.run(ts, level, service, message, fields);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    prune: (cutoff) => sweep.run(cutoff),
    search(filters, { now, before, limit }) {
      const { where, parameters } = conditions(filters, now);
      db.exec("BEGIN");
      try {
        // Watermark and page share a snapshot, so the tail can replay the gap.
        const { cursor } = newest.get();
        const rows = db
          .prepare(
            "SELECT l.* FROM logs l WHERE " +
              where +
              (before ? " AND l.id < ?" : "") +
              " ORDER BY l.id DESC LIMIT ?",
          )
          .all(...parameters, ...(before ? [before] : []), limit + 1);
        const result = {
          cursor,
          rows: readRows(rows.slice(0, limit)),
          next: rows.length > limit ? rows[limit - 1].id : null,
        };
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    tail(filters, now, after) {
      const { where, parameters } = conditions(filters, now);
      return readRows(
        db
          .prepare(
            "SELECT l.* FROM logs l WHERE l.id > ? AND " +
              where +
              " ORDER BY l.id LIMIT 100",
          )
          .all(after, ...parameters),
      );
    },
    volume(filters, now) {
      const { where, parameters } = conditions(filters, now);
      const start = now - filters.duration;
      const step = Math.ceil((filters.duration + 1) / 30);
      const buckets = Array.from({ length: 30 }, (_, i) => ({
        start: start + i * step,
        count: 0,
      }));
      const rows = db
        .prepare(
          "SELECT CAST((l.ts - ?) / ? AS INTEGER) AS bucket, COUNT(*) count FROM logs l WHERE " +
            where +
            " GROUP BY bucket",
        )
        .all(start, step, ...parameters);
      for (const { bucket, count } of rows) buckets[bucket].count = count;
      return { buckets, bucketMs: step };
    },
  };
}
