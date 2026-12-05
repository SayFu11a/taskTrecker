/* Подделка supabase-js для теста Edge Function: таблицы в памяти,
   настоящий chain-API (select/eq/in/upsert/delete) и auth.getUser. */

export const DB = {
  push_subscriptions: [],
  days: [],
  settings: [],
  reminder_log: [],
  calls: [],
};

export function resetDb() {
  DB.push_subscriptions = [];
  DB.days = [];
  DB.settings = [];
  DB.reminder_log = [];
  DB.calls = [];
}

function matches(row, filters) {
  return filters.every(([col, kind, val]) => (kind === "eq" ? row[col] === val : val.includes(row[col])));
}

async function run(st) {
  const rows = DB[st.table] ?? [];

  if (st.op === "select") {
    const out = rows.filter((r) => matches(r, st.filters));
    if (st.cols && st.cols !== "*") {
      const cols = st.cols.split(",").map((c) => c.trim());
      return { data: out.map((r) => Object.fromEntries(cols.map((c) => [c, r[c]]))), error: null };
    }
    return { data: out.map((r) => ({ ...r })), error: null };
  }

  if (st.op === "delete") {
    DB[st.table] = rows.filter((r) => !matches(r, st.filters));
    return { data: null, error: null };
  }

  if (st.op === "upsert") {
    const keys = String(st.onConflict || "id").split(",").map((k) => k.trim());
    for (const row of st.rows || []) {
      const idx = rows.findIndex((r) => keys.every((k) => r[k] === row[k]));
      if (idx >= 0) rows[idx] = { ...rows[idx], ...row };
      else rows.push({ ...row });
    }
    return { data: null, error: null };
  }

  return { data: null, error: null };
}

function builder(table) {
  const st = { table, op: "select", cols: "*", filters: [], rows: null, onConflict: null };
  const api = {
    select(cols) { st.cols = cols; DB.calls.push({ table, op: "select", cols }); return api; },
    delete() { st.op = "delete"; DB.calls.push({ table, op: "delete" }); return api; },
    upsert(rows, opts) {
      st.op = "upsert";
      st.rows = rows;
      st.onConflict = opts?.onConflict;
      DB.calls.push({ table, op: "upsert", rows });
      return api;
    },
    eq(col, val) { st.filters.push([col, "eq", val]); return api; },
    in(col, vals) { st.filters.push([col, "in", vals]); return api; },
    then(resolve, reject) { return Promise.resolve(run(st)).then(resolve, reject); },
  };
  return api;
}

export function createClient() {
  return {
    from(table) { return builder(table); },
    auth: {
      async getUser(token) {
        if (!token || token === "bad-token") return { data: { user: null }, error: new Error("токен не принят") };
        return { data: { user: { id: "user-me" } }, error: null };
      },
    },
  };
}
