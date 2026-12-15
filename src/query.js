export const levels = ["debug", "info", "warn", "error", "fatal"];
export const servicePattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const units = { m: 60000, h: 3600000, d: 86400000 };
const day = units.d;

export function parseQuery(input = "") {
  if (input.length > 512)
    throw new Error("Query must be at most 512 characters");
  const tokens = input.match(/"[^"]*"|[^\s"]+|"/g) ?? [];
  const filters = { duration: units.h, level: null, service: null, terms: [] };
  let timeSpecified = false;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === '"') throw new Error("Unclosed quote");
    if (token === "last") {
      const match = /^(\d+)([mhd])$/.exec(tokens[++i] ?? "");
      const duration = match && Number(match[1]) * units[match[2]];
      if (timeSpecified || !duration || duration > 30 * day)
        throw new Error("Use one window from last 1m through last 30d");
      filters.duration = duration;
      timeSpecified = true;
    } else if (token.startsWith("level:")) {
      const value = token.slice(6).toLowerCase();
      if (filters.level || !levels.includes(value))
        throw new Error("Use one level: debug, info, warn, error, or fatal");
      filters.level = value;
    } else if (token.startsWith("service:")) {
      const value = token.slice(8);
      if (filters.service || !servicePattern.test(value))
        throw new Error("Use one valid service name");
      filters.service = value;
    } else {
      const text = token.replace(/^"|"$/g, "");
      if (!/[\p{L}\p{N}]/u.test(text))
        throw new Error("Search terms need a letter or number");
      filters.terms.push(text);
    }
  }
  return filters;
}

export function conditions(filters, now) {
  const where = ["l.ts >= ?", "l.ts <= ?"];
  const parameters = [now - filters.duration, now];
  for (const field of ["level", "service"]) {
    if (filters[field]) {
      where.push("l." + field + " = ?");
      parameters.push(filters[field]);
    }
  }
  if (filters.terms.length) {
    where.push("l.id IN (SELECT rowid FROM logs_fts WHERE logs_fts MATCH ?)");
    // Quote every user term to pass literals to FTS5, including AND and OR.
    parameters.push(
      filters.terms
        .map((term) => '"' + term.replaceAll('"', '""') + '"')
        .join(" AND "),
    );
  }
  return { where: where.join(" AND "), parameters };
}
