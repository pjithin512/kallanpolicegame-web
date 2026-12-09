import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";

const url = globalThis.SUPABASE_URL || "";
const anonKey = globalThis.SUPABASE_ANON_KEY || "";
if (!url || !anonKey) {
  throw new Error("Set SUPABASE_URL and SUPABASE_ANON_KEY in web/config.js before loading the game.");
}
const client = createClient(url, anonKey);
const timestamp = Symbol("supabase-server-timestamp");
const parts = (path) => Array.isArray(path) ? path : String(path || "").split("/").filter(Boolean);
const roomCode = (path) => {
  const values = parts(path);
  if (values[0] !== "rooms" || !values[1]) throw new Error("A room path is required.");
  return values[1];
};
const dataPath = (path) => parts(path).slice(2);
const clone = (value) => value == null ? value : JSON.parse(JSON.stringify(value));
function resolve(value) {
  if (value === timestamp) return Date.now();
  if (Array.isArray(value)) return value.map(resolve);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolve(item)]));
  return value;
}
function read(root, path) {
  return parts(path).reduce((value, key) => value && typeof value === "object" ? value[key] : undefined, root);
}
function write(root, path, value) {
  const keys = parts(path);
  const result = root && typeof root === "object" ? clone(root) : {};
  if (!keys.length) return value == null ? null : clone(resolve(value));
  let current = result;
  keys.forEach((key, index) => {
    if (index === keys.length - 1) {
      if (value == null) delete current[key]; else current[key] = clone(resolve(value));
    } else {
      if (!current[key] || typeof current[key] !== "object") current[key] = {};
      current = current[key];
    }
  });
  return result;
}
const pendingRows = new Map();
async function row(code) {
  if (pendingRows.has(code)) return pendingRows.get(code);
  const request = (async () => {
    const { data, error } = await client.from("rooms").select("code,data,updated_at").eq("code", code).maybeSingle();
    if (error) throw error;
    return data;
  })();
  pendingRows.set(code, request);
  try { return await request; }
  finally { if (pendingRows.get(code) === request) pendingRows.delete(code); }
}
async function readPath(path, orderBy = null, endAt = null) {
  const values = parts(path);
  if (values.length === 1 && values[0] === "rooms") {
    const { data, error } = await client.from("rooms").select("code,data");
    if (error) throw error;
    return Object.fromEntries((data || []).map((item) => [item.code, item.data || {}]));
  }
  const current = row(roomCode(path));
  let value = read((await current)?.data, dataPath(path));
  if (value && typeof value === "object" && orderBy) {
    value = Object.fromEntries(Object.entries(value)
      .filter(([, item]) => endAt == null || Number(item?.[orderBy] || 0) <= Number(endAt))
      .sort(([, left], [, right]) => Number(left?.[orderBy] || 0) - Number(right?.[orderBy] || 0)));
  }
  return clone(value);
}
const localListeners = new Map();
function notify(code) { (localListeners.get(code) || []).forEach((listener) => listener()); (localListeners.get("*") || []).forEach((listener) => listener()); }
function addLocal(code, listener) { const listeners = localListeners.get(code) || []; listeners.push(listener); localListeners.set(code, listeners); return () => localListeners.set(code, listeners.filter((item) => item !== listener)); }
async function mutateRoom(code, mutate) {
  let lastError;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const current = await row(code);
    const next = mutate(current?.data);
    const payload = { code, data: clone(resolve(next || {})), updated_at: new Date().toISOString() };
    try {
      if (!current) {
        const { data, error } = await client.from("rooms").insert(payload).select("code");
        if (error) throw error;
        if (data?.length) { notify(code); return; }
      } else {
        const changed = await client.from("rooms").update({ data: payload.data, updated_at: payload.updated_at })
          .eq("code", code).eq("updated_at", current.updated_at).select("code");
        if (changed.data?.length) { notify(code); return; }
        if (changed.error) throw changed.error;
      }
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error("Room update conflicted too many times.");
}
async function transaction(path, callback) {
  const code = roomCode(path);
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const currentRow = await row(code);
    const current = read(currentRow?.data, dataPath(path));
    const next = callback(clone(current));
    if (next === undefined) return { committed: false, snapshot: new Snapshot(path, current) };
    const nextData = write(currentRow?.data, dataPath(path), next);
    if (!dataPath(path).length && next == null) {
      let query = client.from("rooms").delete().eq("code", code);
      query = currentRow?.updated_at ? query.eq("updated_at", currentRow.updated_at) : query.is("updated_at", null);
      const { data, error } = await query.select("code");
      if (error) throw error;
      if (data?.length) { notify(code); return { committed: true, snapshot: new Snapshot(path, null) }; }
      continue;
    }
    let query = client.from("rooms").update({ data: clone(resolve(nextData || {})), updated_at: new Date().toISOString() }).eq("code", code);
    query = currentRow?.updated_at ? query.eq("updated_at", currentRow.updated_at) : query.is("updated_at", null);
    const { data, error } = await query.select("code");
    if (error) throw error;
    if (data?.length) { notify(code); return { committed: true, snapshot: new Snapshot(path, read((await row(code))?.data, dataPath(path))) }; }
  }
  throw new Error("Supabase transaction failed after retrying.");
}
class Snapshot {
  constructor(path, value) { this.path = path; this._value = value; }
  get key() { const values = parts(this.path); return values.at(-1) || null; }
  val() { return this._value; }
  exists() { return this._value !== null && this._value !== undefined; }
  child(path) { return new Snapshot(`${this.path}/${parts(path).join("/")}`, read(this._value, path)); }
  get children() { return Object.entries(this._value || {}).map(([key, value]) => new Snapshot(`${this.path}/${key}`, value)); }
  get ref() { return new Reference(this.path); }
}
class Reference {
  constructor(path, options = {}) { this.path = path; this.orderBy = options.orderBy || null; this.end = options.end; }
  get key() { const values = parts(this.path); return values.at(-1) || null; }
  child(path) { return new Reference(`${this.path}/${parts(path).join("/")}`, { orderBy: this.orderBy, end: this.end }); }
  orderByChild(path) { return new Reference(this.path, { orderBy: path, end: this.end }); }
  endAt(value) { return new Reference(this.path, { orderBy: this.orderBy, end: value }); }
  push() { return this.child(`${Date.now()}_${Math.random().toString(36).slice(2)}`); }
}
export const db = {};
export const serverTimestamp = () => timestamp;
export const ref = (_db, path = "") => new Reference(path);
export const get = async (reference) => new Snapshot(reference.path, await readPath(reference.path, reference.orderBy, reference.end));
export const set = async (reference, value) => {
  if (dataPath(reference.path).length === 0 && value == null) {
    const code = roomCode(reference.path);
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const current = await row(code);
      if (!current) return;
      const deleted = await client.from("rooms").delete().eq("code", code).eq("updated_at", current.updated_at).select("code");
      if (deleted.error) throw deleted.error;
      if (deleted.data?.length) { notify(code); return; }
    }
    throw new Error("Room deletion conflicted too many times.");
    return;
  }
  const code = roomCode(reference.path);
  await mutateRoom(code, (current) => write(current, dataPath(reference.path), value));
};
export const update = async (reference, values) => {
  const code = roomCode(reference.path);
  await mutateRoom(code, (current) => {
    let data = current;
    Object.entries(values).forEach(([path, value]) => { data = write(data, [...dataPath(reference.path), ...parts(path)], value); });
    return data;
  });
};
export const remove = (reference) => set(reference, null);
export const push = (reference) => reference.push();
export const onDisconnect = () => ({ update: async () => {}, set: async () => {}, remove: async () => {} });
function watch(reference, callback) {
  const code = parts(reference.path)[1] || "";
  let closed = false;
  let latestEmit = 0;
  const emit = async () => {
    const emitId = ++latestEmit;
    const value = await readPath(reference.path, reference.orderBy, reference.end);
    // Realtime events can overlap while a room is being started. Ignore an
    // older read that finishes after a newer one, or the UI can roll back to
    // a partial role assignment.
    if (!closed && emitId === latestEmit) callback(new Snapshot(reference.path, value));
  };
  const stopLocal = addLocal(code || "*", emit);
  emit();
  const channel = client.channel(`rooms-watch-${code || "all"}-${Math.random().toString(36).slice(2)}`);
  channel.on("postgres_changes", { event: "*", schema: "public", table: "rooms", ...(code ? { filter: `code=eq.${code}` } : {}) }, emit);
  channel.subscribe();
  return () => { closed = true; stopLocal(); client.removeChannel(channel); };
}
export const onValue = (reference, callback) => watch(reference, callback);
export const onChildAdded = (reference, callback) => {
  const seen = new Set();
  return watch(reference, (snapshot) => snapshot.children.forEach((child) => { if (!seen.has(child.key)) { seen.add(child.key); callback(child); } }));
};
export const runTransaction = (reference, callback) => transaction(reference.path, callback);
