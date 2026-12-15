import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./style.css";

const formats = {
  time: new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }),
  date: new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }),
};
const defaultFilters = { text: "", level: "", service: "", window: "1h" };
const limit = 150;
const scope = ({ text, level, service, window }) =>
  [
    text.trim(),
    level && "level:" + level,
    service.trim() && "service:" + service.trim(),
    "last " + window,
  ]
    .filter(Boolean)
    .join(" ");

async function fetchJson(url, signal) {
  const response = await fetch(url, { signal });
  const data = await response.json();
  if (!response.ok) throw Error(data.error ?? "Request failed");
  return data;
}

function Volume({ volume }) {
  const buckets = volume?.buckets ?? [];
  const max = Math.max(1, ...buckets.map((item) => item.count));
  const total = buckets.reduce((count, item) => count + item.count, 0);
  return (
    <section className="card" aria-label="Log volume">
      <div className="card-head">
        <div>
          <h2>Log volume</h2>
          <p>
            {volume
              ? total.toLocaleString() +
                (total === 1 ? " matching event" : " matching events")
              : "Loading volume…"}
          </p>
        </div>
        {volume && (
          <span className="unit">
            Peak {max === 1 && !total ? 0 : max} / bucket
          </span>
        )}
      </div>
      <div
        className="plot"
        role="img"
        aria-label={
          volume
            ? "Log volume over time. " + total + " matching events."
            : "Loading chart"
        }
      >
        {buckets.map(({ start, count }) => (
          <div className="bar-slot" key={start}>
            <div
              className="bar"
              title={formats.date.format(start) + " · " + count + " logs"}
              style={{
                height: count ? Math.max(2, (count / max) * 100) + "%" : "1px",
              }}
            />
          </div>
        ))}
      </div>
      <div className="axis">
        <span>
          {buckets.length ? formats.date.format(buckets[0].start) : ""}
        </span>
        <span>Now</span>
      </div>
    </section>
  );
}

function EventTable({ rows, selected, setSelected }) {
  return (
    <section className="card events">
      <div className="card-head">
        <div>
          <h2>Events</h2>
          <p>
            {rows.length} shown · latest {limit} matching arrivals
          </p>
        </div>
      </div>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">Time</th>
              <th scope="col">Level</th>
              <th scope="col">Service</th>
              <th scope="col">Message</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((entry) => (
              <React.Fragment key={entry.id}>
                <tr>
                  <td>
                    <time title={new Date(entry.ts).toISOString()}>
                      {formats.time.format(entry.ts)}
                    </time>
                  </td>
                  <td>
                    <span className={"severity " + entry.level}>
                      {entry.level}
                    </span>
                  </td>
                  <td>{entry.service}</td>
                  <td>
                    <button
                      className="entry"
                      aria-expanded={selected === entry.id}
                      onClick={() =>
                        setSelected(selected === entry.id ? null : entry.id)
                      }
                    >
                      {entry.message}
                    </button>
                  </td>
                </tr>
                {selected === entry.id && (
                  <tr className="details">
                    <td colSpan="4">
                      <pre>{JSON.stringify(entry.fields, null, 2)}</pre>
                    </td>
                  </tr>
                )}
              </React.Fragment>
            ))}
            {!rows.length && (
              <tr>
                <td className="empty" colSpan="4">
                  No matching logs.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function App() {
  const [form, setForm] = useState(defaultFilters);
  const [applied, setApplied] = useState(defaultFilters);
  const [rows, setRows] = useState([]);
  const [volume, setVolume] = useState(null);
  const [live, setLive] = useState(true);
  const [queryMode, setQueryMode] = useState(false);
  const [queryText, setQueryText] = useState(
    "level:error service:auth last 1h",
  );
  const [customQuery, setCustomQuery] = useState(null);
  const [status, setStatus] = useState("Connecting");
  const [error, setError] = useState("");
  const [selected, setSelected] = useState(null);
  const [revision, refresh] = useState(0);
  const query = customQuery ?? scope(applied);

  useEffect(() => {
    const params = encodeURIComponent(query);
    const controller = new AbortController();
    let stream, timer;
    setError("");
    setSelected(null);
    setRows([]);
    setVolume(null);
    setStatus(live ? "Connecting" : "Paused");
    const updateVolume = async () => {
      try {
        const nextVolume = await fetchJson(
          "/api/volume?q=" + params,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setVolume(nextVolume);
        setRows((current) =>
          current.filter((row) => row.ts >= nextVolume.buckets[0].start),
        );
      } catch (problem) {
        if (!controller.signal.aborted) setError(problem.message);
      }
    };
    async function start() {
      const data = await fetchJson(
        "/api/logs?limit=" + limit + "&q=" + params,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setRows(data.rows);
      void updateVolume();
      if (!live) return;
      stream = new EventSource(
        "/api/tail?after=" + data.cursor + "&q=" + params,
      );
      stream.onopen = () => setStatus("Live");
      stream.onerror = () => setStatus("Reconnecting");
      stream.onmessage = (event) => {
        const entry = JSON.parse(event.data);
        setRows((existing) =>
          [entry, ...existing.filter((row) => row.id !== entry.id)].slice(
            0,
            limit,
          ),
        );
      };
      timer = setInterval(updateVolume, 4000);
    }
    start().catch((problem) => {
      if (!controller.signal.aborted) {
        setError(problem.message);
        setStatus("Unavailable");
      }
    });
    return () => {
      controller.abort();
      stream?.close();
      clearInterval(timer);
    };
  }, [query, live, revision]);

  function apply(event) {
    event.preventDefault();
    if (queryMode) setCustomQuery(queryText);
    else {
      setApplied(form);
      setCustomQuery(null);
    }
    refresh((count) => count + 1);
  }
  return (
    <>
      <header>
        <div className="brand">
          <i aria-hidden="true">≋</i> Logline
        </div>
        <span className="header-label">Log explorer</span>
        <div className="live-controls">
          <span role="status" className={status === "Live" ? "connected" : ""}>
            {status}
          </span>
          <button onClick={() => setLive((value) => !value)}>
            {live ? "Pause tail" : "Resume tail"}
          </button>
        </div>
      </header>
      <main>
        <div className="page-head">
          <h1>Explore logs</h1>
        </div>
        <form className="card filters" onSubmit={apply}>
          {queryMode ? (
            <label>
              Query
              <input
                value={queryText}
                onChange={(event) => setQueryText(event.target.value)}
                maxLength={512}
              />
            </label>
          ) : (
            <div className="filter-grid">
              <label>
                Search
                <input
                  placeholder={'e.g. "token expired"'}
                  value={form.text}
                  onChange={(event) =>
                    setForm({ ...form, text: event.target.value })
                  }
                  maxLength={370}
                />
              </label>
              <label>
                Level
                <select
                  value={form.level}
                  onChange={(event) =>
                    setForm({ ...form, level: event.target.value })
                  }
                >
                  <option value="">All levels</option>
                  {["debug", "info", "warn", "error", "fatal"].map((level) => (
                    <option key={level}>{level}</option>
                  ))}
                </select>
              </label>
              <label>
                Service
                <input
                  placeholder="All services"
                  value={form.service}
                  onChange={(event) =>
                    setForm({ ...form, service: event.target.value })
                  }
                  pattern="[a-zA-Z0-9][a-zA-Z0-9._\-]{0,63}"
                  maxLength={64}
                />
              </label>
              <label>
                Time range
                <select
                  value={form.window}
                  onChange={(event) =>
                    setForm({ ...form, window: event.target.value })
                  }
                >
                  {["15m", "1h", "6h", "24h", "7d", "30d"].map((value) => (
                    <option key={value} value={value}>
                      Last {value}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
          <div className="filter-actions">
            <button type="submit" className="primary">
              Apply filters
            </button>
            <button
              type="button"
              onClick={() => {
                setQueryMode((value) => !value);
                if (!queryMode && customQuery === null) setQueryText(query);
              }}
            >
              {queryMode ? "Use filter fields" : "Use query syntax"}
            </button>
          </div>
        </form>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <Volume volume={volume} />
        <EventTable rows={rows} selected={selected} setSelected={setSelected} />
      </main>
    </>
  );
}

createRoot(document.getElementById("root")).render(<App />);
