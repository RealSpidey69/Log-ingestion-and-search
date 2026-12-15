# Logline

Logline accepts JSON logs over HTTP and stores them in SQLite with an FTS5 index. The React explorer combines text search, structured filters, an event stream, and a log-volume chart.

## Run locally

Use Node.js 24.4 or newer.

```sh
npm ci
npm run build
npm start
```

Open http://127.0.0.1:3400. In a second terminal, run `npm run demo` to seed the previous hour with synthetic logs and then emit roughly one event per second. Use `npm run demo -- --once` for the seed batch alone.

The server defaults to 127.0.0.1:3400. Configure HOST, PORT, DB_PATH and RETENTION_DAYS as needed. The default database is `data/logline.sqlite`. The emitter accepts LOG_URL as an alternate server URL.

## Query logs

Use the dashboard's filter fields or choose **Use query syntax**. Try `level:error service:auth last 1h` or `level:error last 15m "token expired"`. Unquoted words and quoted phrases are matched together using AND. Text search applies to the message and serialized fields. Service matching is exact and case-sensitive. The default time window is one hour, and explicit windows range from one minute to 30 days.

Click a message to inspect its structured fields. Pause freezes the tail after refreshing the current query snapshot. Resume loads the latest snapshot and starts streaming again. The chart counts every match in the time window and the table displays up to 150 recent arrivals.

## HTTP API

```sh
curl -fsS http://127.0.0.1:3400/api/logs \
  -H 'Content-Type: application/json' \
  -d '{"level":"error","service":"auth","message":"Token expired","fields":{"status":401}}'

curl -fsS --get http://127.0.0.1:3400/api/logs \
  --data-urlencode 'q=level:error service:auth last 1h'
```

| Endpoint | Behavior |
| --- | --- |
| POST /api/logs | Accepts one object or a batch of up to 250 logs, with a body limit of 1 MiB. Returns 201 with the accepted count. Invalid entries reject the entire batch. |
| GET /api/logs | Returns rows, an ingestion watermark named cursor, and a next-page cursor named next. Pass next as before and use limit from 1 to 250. |
| GET /api/volume | Returns 30 zero-filled time buckets, each with a start timestamp and matching event count. |
| GET /api/tail | Streams matching logs as server-sent events in ingestion order. Pass the search watermark as after to replay entries arriving after search. Reconnects use Last-Event-ID. |

All read endpoints accept q. Send level, service and message on ingest. Supported levels are debug, info, warn, error and fatal. Optional fields is a JSON object. Optional timestamp is an ISO date with a timezone. When omitted, the server uses its ingestion time. The service rejects future timestamps and events beyond retention. Returned ts and bucket start values are Unix milliseconds. Pagination follows ingestion ID while the time filter and chart use event timestamps.

```mermaid
flowchart LR
  Demo -->|JSON logs| API[Node HTTP service]
  API --> DB[(SQLite + FTS5)]
  UI[React explorer] -->|Query and volume| API
  API -->|Server-sent events| UI
```

## Operational scope

- The service is a single-node implementation and binds to loopback by default. Both ingestion and reads are unauthenticated. Put them behind authenticated access before exposing the service and avoid sending secrets as log fields.
- Each stream reads matching rows once per second. Search and tail use one ingestion watermark to avoid a gap on initial connection. SQLite WAL permits concurrent reads and transactionally indexes accepted batches.
- A retention sweep runs at startup and hourly. It removes expired rows and their FTS entries. Retention defaults to 30 days.
- The demo emits synthetic records. Retrying an ingest request after an ambiguous timeout can produce duplicate events.

## Verify

`npm test` checks query parsing, atomic ingestion, SQLite FTS, pagination, filtered volume and replay across the search-to-tail boundary. GitHub Actions also builds the React UI.
