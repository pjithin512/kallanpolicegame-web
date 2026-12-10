import { io } from "https://cdn.socket.io/4.8.1/socket.io.esm.min.js";

const url = globalThis.ORACLE_GAME_URL || "https://40-233-119-248.sslip.io";
const socket = io(url, { transports: ["websocket"], autoConnect: true });
const pending = new Map();
const rooms = new Map();
const watchers = new Map();
let requestNumber = 0;

const parts = (path) => Array.isArray(path) ? path : String(path || "").split("/").filter(Boolean);
const roomCode = (path) => {
  const values = parts(path);
  if (values[0] !== "rooms" || !values[1]) throw new Error("A room path is required.");
  return values[1];
};
const dataPath = (path) => parts(path).slice(2);
const clone = (value) => value == null ? value : JSON.parse(JSON.stringify(value));
const read = (root, path) => parts(path).reduce((value, key) => value && typeof value === "object" ? value[key] : undefined, root);
const order = (value, orderBy, endAt, limitToLast) => {
  if (!value || typeof value !== "object" || !orderBy) return clone(value);
  let entries = Object.entries(value).filter(([, item]) => endAt == null || !item || typeof item !== "object" || Number(item[orderBy] || 0) <= Number(endAt));
  entries.sort(([, left], [, right]) => Number(left?.[orderBy] || 0) - Number(right?.[orderBy] || 0));
  if (limitToLast != null) entries = entries.slice(-Number(limitToLast));
  return Object.fromEntries(entries.map(([key, item]) => [key, clone(item)]));
};

socket.on("room:response", (response) => {
  const request = pending.get(response?.id);
  if (!request) return;
  pending.delete(response.id);
  if (response.ok) request.resolve(response.result);
  else request.reject(new Error(response.error || "Oracle request failed."));
});

function applyRoom(room) {
  const code = room?.code;
  if (!code) return;
  if (room.data == null) rooms.delete(code); else rooms.set(code, { data: clone(room.data), version: Number(room.version || 0) });
  for (const watcher of [...(watchers.get(code) || [])]) {
    if (watcher.closed) continue;
    const current = rooms.get(code);
    const value = order(read(current?.data, dataPath(watcher.reference.path)), watcher.reference.orderBy, watcher.reference.end, watcher.reference.limit);
    const encoded = JSON.stringify(value);
    if (watcher.hasValue && watcher.lastEncoded === encoded) continue;
    watcher.hasValue = true;
    watcher.lastEncoded = encoded;
    watcher.callback(new Snapshot(watcher.reference.path, value));
  }
}
socket.on("room:changed", applyRoom);

function request(event, payload, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const id = `web_${Date.now()}_${requestNumber++}`;
    pending.set(id, { resolve, reject });
    socket.emit(event, { id, ...payload });
    setTimeout(() => {
      const item = pending.get(id);
      if (item) { pending.delete(id); item.reject(new Error("Oracle request timed out.")); }
    }, timeoutMs);
  });
}

class Snapshot {
  constructor(path, value) { this.path = path; this._value = value; }
  get key() { return parts(this.path).at(-1) || null; }
  val() { return this._value; }
  exists() { return this._value !== null && this._value !== undefined; }
  child(path) { return new Snapshot(`${this.path}/${parts(path).join("/")}`, read(this._value, path)); }
  get children() { return Object.entries(this._value || {}).map(([key, value]) => new Snapshot(`${this.path}/${key}`, value)); }
  get ref() { return new Reference(this.path); }
}

class Reference {
  constructor(path, options = {}) { this.path = path; this.orderBy = options.orderBy || null; this.end = options.end; this.limit = options.limit; }
  get key() { return parts(this.path).at(-1) || null; }
  child(path) { return new Reference(`${this.path}/${parts(path).join("/")}`, { orderBy: this.orderBy, end: this.end, limit: this.limit }); }
  orderByChild(path) { return new Reference(this.path, { orderBy: path, end: this.end, limit: this.limit }); }
  endAt(value) { return new Reference(this.path, { orderBy: this.orderBy, end: value, limit: this.limit }); }
  limitToLast(value) { return new Reference(this.path, { orderBy: this.orderBy, end: this.end, limit: value }); }
  push() { return this.child(`${Date.now()}_${Math.random().toString(36).slice(2)}`); }
}

export const db = {};
export const serverTimestamp = () => Date.now();
export const ref = (_db, path = "") => new Reference(path);
export const joinRandomRoom = async ({ playerId, playerName, botNames = [] }) => request("room:random-join", { playerId, playerName, botNames }, 5000);
export const get = async (reference) => {
  const result = await request("room:read", { path: reference.path, orderBy: reference.orderBy, endAt: reference.end, limitToLast: reference.limit });
  if (result?.code) applyRoom({ code: result.code, data: result.data, version: result.version });
  return new Snapshot(reference.path, order(result?.value, reference.orderBy, reference.end, reference.limit));
};
export const set = async (reference, value) => applyRoom(await request("room:write", { path: reference.path, value: clone(value) }));
export const update = async (reference, values) => applyRoom(await request("room:update", { path: reference.path, updates: Object.fromEntries(Object.entries(values).map(([key, value]) => [key, clone(value)])) }));
export const remove = (reference) => set(reference, null);
export const push = (reference) => reference.push();
export const onDisconnect = () => ({ update: async () => {}, set: async () => {}, remove: async () => {} });
export const runTransaction = async (reference, callback) => {
  const code = roomCode(reference.path);
  for (let attempt = 0; attempt < 8; attempt += 1) {
    if (!rooms.has(code)) applyRoom(await request("room:read", { path: `rooms/${code}` }));
    const room = rooms.get(code);
    const current = read(room?.data, dataPath(reference.path));
    const next = callback(clone(current));
    if (next === undefined) return { committed: false, snapshot: new Snapshot(reference.path, current) };
    const result = await request("room:transaction", { path: reference.path, expectedVersion: room?.version || 0, value: clone(next) });
    applyRoom(result);
    if (result.committed) return { committed: true, snapshot: new Snapshot(reference.path, clone(result.value)) };
  }
  throw new Error("Oracle transaction failed after retrying.");
};

function watch(reference, callback) {
  const code = roomCode(reference.path);
  const watcher = { reference, callback, closed: false, hasValue: false, lastEncoded: undefined };
  const active = watchers.get(code) || new Set();
  const first = active.size === 0;
  active.add(watcher); watchers.set(code, active);
  request("room:watch", { code }).then(applyRoom).catch(() => {});
  if (first) rooms.delete(code);
  return () => {
    watcher.closed = true;
    const current = watchers.get(code);
    current?.delete(watcher);
    if (current?.size === 0) { watchers.delete(code); request("room:unwatch", { code }).catch(() => {}); }
  };
}
export const onValue = (reference, callback) => watch(reference, callback);
export const onChildAdded = (reference, callback) => {
  const seen = new Set();
  return watch(reference, (snapshot) => snapshot.children.forEach((child) => { if (!seen.has(child.key)) { seen.add(child.key); callback(child); } }));
};
