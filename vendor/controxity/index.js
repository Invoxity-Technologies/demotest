// controxity-sdk 0.36.0 (Node.js)
"use strict";
/* Controxity for Node.js. Sends codes and counts only: an error's type and where it happened, never its message,
   so nothing a user typed can leave the server. It must never hurt the app: nothing here throws, and a Controxity
   that can't be reached only means signals wait for the next try. */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { AsyncLocalStorage } = require("node:async_hooks");
const diagnostics = require("node:diagnostics_channel");

const EVERY = 60_000;      // ms between sends
const MAX_WAITING = 200;   // kinds of signal kept while Controxity can't be reached
let cfg = null, timer = null, waiting = new Map(), handlers = null;
const STEPS = 20;  // the last steps kept, to send with an error
const trails = new AsyncLocalStorage();  // (each request its own steps, with trail(); else the app's, all together)
let appTrail = [], realFetch = null;
let flagValues = {}, flagCounts = new Map(), flagsUsed = false;  // (switches: the last answer, and uses and errors each way)
let checkCounts = new Map(), watching = false;  // (expectations: how often each held and broke since the last send)
const MAX_CHECKS = 200;
const TALLIES = { flag: ["on", "off", "errors_on", "errors_off"], check: ["held", "broken"] };
const KEY = /^[A-Za-z_$][\w$-]{0,40}$/, DATA = /\d{5,}|[0-9a-f]{8}-[0-9a-f]{4}|[A-Za-z0-9_-]{24,}/i;  // (a name, not data: an id or token as a key isn't kept)

/** The version a deploy stamped, when the app doesn't say: CONTROXITY_VERSION, else controxity-release.json (which
    `controxity deploy` writes beside the code), looked for from root upwards. */
function deployedVersion(root) {
  if (process.env.CONTROXITY_VERSION) return String(process.env.CONTROXITY_VERSION).slice(0, 60);
  for (let dir = path.resolve(root || "."), i = 0; i < 6; i++, dir = path.dirname(dir)) {
    try { const v = JSON.parse(fs.readFileSync(path.join(dir, "controxity-release.json"), "utf8")).version; if (v) return String(v).slice(0, 60); } catch { /* (none here) */ }
    if (path.dirname(dir) === dir) break;
  }
  return "";
}

function init({ key, url, version = "", every = EVERY, root = process.cwd(), captureUncaught = true, sourceMaps = true, heartbeat = true, captureInput = true, breadcrumbs = true,
  messages = process.env.CONTROXITY_MESSAGES === "on", checkIn = true } = {}) {
  if (typeof window !== "undefined") return warn("runs on your server only: its key must never reach a browser.");
  if (!key || !url) return warn(`needs a key and a url: reporting is off. (${!key ? "key" : "url"} is empty: is the environment variable set?)`);
  shutdown(false);
  refused = { key: "", until: 0 };
  const sendOnly = String(key).startsWith("pub_");  // (an app key, on customers' own computers: it can only send, so no heartbeat and no switches: asking would be refused, and a refusal stops sending for an hour)
  if (sendOnly) heartbeat = false;
  cfg = { key, url: url.replace(/\/+$/, ""), version: version || deployedVersion(root), root, every, heartbeat, captureInput, breadcrumbs, messages: messages !== false, sendOnly };
  if (breadcrumbs) { watchFetch(); watchRequests(); }
  if (sourceMaps) process.setSourceMapsEnabled?.(true);  // (TypeScript: errors point at your .ts files, when the build keeps its maps)
  recover();
  timer = setInterval(() => { flush(); if (!sendOnly && (flagsUsed || Object.keys(flagValues).length)) pullFlags(); }, every);
  if (!sendOnly) setImmediate(pullFlags);  // (the switches, as soon as it starts)
  timer.unref?.();  // (never what keeps the app alive)
  if (heartbeat) setImmediate(beat);  // (up as soon as it starts: a restart ends a "down" at once)
  if (sendOnly && checkIn) setImmediate(sayUp);  // (an installed copy: "I'm up on this version", once per version)
  if (captureUncaught) {
    handlers = { uncaughtExceptionMonitor: onCrash, unhandledRejection: onRejection };
    for (const [name, fn] of Object.entries(handlers)) process.on(name, fn);
  }
}

/* A crash ends the process before any send can finish, so what's waiting goes in a file, written at once, and out at the
   next start. Only what would have been sent anyway is in it: types, places and counts. */
function crashFile(key) {
  return path.join(os.tmpdir(), `controxity-${crypto.createHash("sha256").update(key).digest("hex").slice(0, 16)}.json`);
}

/* A promise nobody caught. Listening to it would stop Node's own crash, so the app behaves as it did without the SDK:
   when nothing else listens and Node would crash (its default, --unhandled-rejections=throw or strict), it's thrown on,
   and the crash is reported like any other (uncaughtExceptionMonitor). Otherwise it's reported, and Node's warning kept. */
function onRejection(error) {
  const opts = `${process.execArgv.join(" ")} ${process.env.NODE_OPTIONS || ""}`;
  const mode = (opts.match(/--unhandled-rejections[= ]([\w-]+)/) || [])[1] || "throw";
  if (process.listenerCount("unhandledRejection") <= 1 && (mode === "throw" || mode === "strict")) throw error;
  captureError(error);
  if (mode === "warn-with-error-code") process.exitCode = 1;
  if (mode.startsWith("warn")) process.emitWarning(`Unhandled promise rejection: ${error?.stack || error}`);
}

function onCrash(error) {
  captureError(error, { crash: true });
  try { fs.writeFileSync(crashFile(cfg.key), JSON.stringify([...waiting.entries()]), { mode: 0o600 }); } catch {}
}

function recover() {
  const file = crashFile(cfg.key);
  try {
    for (const [key, signal] of JSON.parse(fs.readFileSync(file, "utf8"))) add(key, signal, signal.count || 0);
    cfg.saved = file;  // (it goes only once it's been sent: an app crashing again right away would have lost it)
    setImmediate(flush);  // (the crash is the news, and the app may not last: send it now)
  } catch {}
}

function warn(text) { console.warn(`controxity: ${text}`); }

/** "file:line:function", outermost first: what the server's frames expect. Your own code only, when there's any. */
function frames(stack, root, columns = false) {  // (columns: an app's bundle, all on line 1, needs them for its source map)
  const out = [];
  for (const line of String(stack || "").split("\n").slice(1)) {
    const m = line.match(/^\s*at (?:async )?(?:(.+?) \()?(?:address at )?(?:file:\/\/)?([^()\s]+):(\d+):(\d+)\)?$/)
      || line.match(/^(?:(.+?)@)?(?:address at )?([^()\s@]+):(\d+):(\d+)$/);  // (Hermes and Firefox: name@file:line:col)
    if (!m || m[2].startsWith("node:")) continue;
    const file = (path.isAbsolute(m[2]) ? path.relative(root, m[2]) : m[2]).split(path.sep).join("/");
    out.push({ file, text: `${file}:${m[3]}:${columns ? `${m[4]}:` : ""}${(m[1] || "").trim().replace(/\s.*$/, "")}` });
  }
  const mine = out.filter((f) => !f.file.includes("node_modules/") && !f.file.startsWith("../"));
  return (mine.length ? mine : out).map((f) => f.text).reverse();
}

const JVM_AT = /^\s*at\s+([\w.$<>/-]+)\s*\(([^():]+?)(?::(\d+))?\)/;  // (Kotlin and Java, read as Google Play's reports are)
const DART_AT = /^#\d+\s+(.+?)\s+\(((?:package|dart|file):[^()]+?)(?::(\d+))?(?::\d+)?\)$/;  // (Flutter: #0 Class.method (package:app/file.dart:42:7))
const MAX_NATIVE = 12;

/** A Kotlin or Java stack, as Google Play's reports have it (so the same crash is one problem either way), or a Flutter
    one (the app's own package:… files, when there are any), as "file:line:function", outermost first. */
function nativeFrames(stack) {
  const jvm = [], dart = [];
  for (const line of String(stack || "").split("\n")) {
    if (jvm.length && /^\s*(Caused by|Suppressed)/.test(line)) break;  // (the first block is where it surfaced)
    let m = line.match(JVM_AT);
    if (m) {
      if (jvm.length < MAX_NATIVE) jvm.push(`${m[2].replace(/[^\w./@$<>+\-[\]]/g, "")}:${m[3] || "0"}:${m[1].replace(/[^\w.$<>\-[\]]/g, "")}`);
      continue;
    }
    m = line.match(DART_AT);
    if (m) dart.push({ file: m[2], text: `${m[2].replace(/^file:\/+/, "/").replace(/:/g, "/")}:${m[3] || "0"}:${m[1].replace(/[^\w.$<>\-[\]]/g, "")}` });  // (package:shop/cart.dart is kept as package/shop/cart.dart)
  }
  if (jvm.length) return jvm.reverse();
  const mine = dart.filter((f) => !f.file.startsWith("dart:") && !f.file.startsWith("package:flutter/"));
  return (mine.length ? mine : dart).map((f) => f.text).reverse();
}

/** An app's error type from what it sent: the word before the first ":" (String(error), Kotlin's toString(), Dart's
    "${error.runtimeType}: $error"), or a bare type name (Kotlin's exception with no message). */
function clientType(message) {
  const first = String(message || "").split("\n")[0].trim();
  return (first.match(/^([A-Za-z_$][\w$.]{0,80}):/) || first.match(/^([A-Za-z_$][\w$.]{0,80}(?:Exception|Error|Throwable))$/) || [])[1] || "AppError";
}

function add(key, signal, count) {
  const { user, ...rest } = signal;
  const have = waiting.get(key);
  if (have) {
    have.count = (have.count || 0) + count;
    Object.assign(have, rest, { count: have.count });
    if (user && !(have.users || []).includes(user) && (have.users || []).length < 50) have.users = [...(have.users || []), user];
    return;
  }
  if (waiting.size < MAX_WAITING) waiting.set(key, { ...rest, ...(user ? { users: [user] } : {}), ...(count ? { count } : {}) });
}

/** An error's code, from what it carries: its own code, else http-<status> from a status anywhere on it, else
    "timeout" for a timeout. Never its message: that stays here. */
function codeOf(error) {
  if (!error || typeof error !== "object") return "";
  const own = (x) => typeof x === "string" || typeof x === "number" ? String(x).slice(0, 60) : "";
  const net = /^(E[A-Z]+|UND_ERR_[A-Z_]+|CERT_[A-Z_]+|UNABLE_TO_[A-Z_]+)$/;
  if (Number.isInteger(error.code) && error.code >= 100 && error.code < 600) return `http-${error.code}`;  // (a library putting the status in code)
  if (own(error.code) && !/^ERR_/.test(String(error.code))) return own(error.code);  // (ECONNREFUSED, 23505, play-403…)
  const status = [error.status, error.statusCode, error.response?.status, error.response?.statusCode, error.cause?.status, error.cause?.statusCode]
    .find((x) => Number.isInteger(x) && x >= 100 && x < 600);
  if (status) return `http-${status}`;
  if (error.name === "AbortError" || error.name === "TimeoutError" || error.code === "ETIMEDOUT" || error.cause?.name === "TimeoutError") return "timeout";
  if (error.cause && net.test(String(error.cause.code || ""))) return String(error.cause.code);  // (fetch: the network's own reason, in cause)
  return own(error.code);
}

/** An error's message with every value taken out: emails, addresses, ids, tokens, quoted text and numbers become
    <email>, <url>, <ip>, <id>, <token>, <text> and <n>. "Order 81723 not found for mary@example.com" is sent as
    "Order <n> not found for <email>". Its first line only, at most 200 characters. Off unless asked for, with
    messages: true (CONTROXITY_MESSAGES=on): masking can't tell a name written in plain words ("mary said no"), so the
    message stays here until you say your messages carry none. Controxity masks it again when it arrives. */
function mask(text) {
  let t = String(text || "").split("\n")[0].trim().slice(0, 400);
  t = t.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "<email>").replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "<url>")
    .replace(/\b\d{1,3}(\.\d{1,3}){3}\b/g, "<ip>").replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<id>")
    .replace(/"[^"]*"|'[^']*'|`[^`]*`/g, "<text>").replace(/\b(?=[A-Za-z_-]*\d)(?=[\d_-]*[A-Za-z])[\w-]{16,}\b/g, "<token>")
    .replace(/\b[0-9a-f]{8,}\b/gi, "<id>").replace(/\d+(?:[.,]\d+)*/g, "<n>").replace(/\s+/g, " ");
  return t.slice(0, 200);
}

/** Where this server runs, sent with each report: its runtime and system. */
const ENV = (() => { try { const os = require("node:os"); return { runtime: `node ${process.versions.node}`, os: `${os.type()} ${os.release().split(".").slice(0, 2).join(".")}` }; } catch { return {}; } })();

let appUser = "";
/** Who it happened to, so a problem says how many people it reached: setUser(user.id) once you know (in a request, it
    holds for that request). Only a keyed one-way hash of it is sent, never the id: Controxity counts them, and can't
    tell who they are. */
function setUser(id) {
  if (!cfg || id === undefined || id === null || id === "") return;
  const h = require("node:crypto").createHmac("sha256", String(cfg.key)).update(String(id)).digest("hex").slice(0, 16);
  const t = trails.getStore();
  if (t) t.user = h; else appUser = h;
}
const userNow = () => { const h = (trails.getStore() || {}).user || appUser; return h ? { user: h } : {}; };

/** The request an error happened in, as its framework says: method, route (the pattern, never the path asked for),
    the status it answers with, and how long it had been running. */
function requestOf(req, pattern, status) {
  const t = trails.getStore();
  const r = { method: String((req && req.method) || "").toUpperCase().slice(0, 10), route: String(pattern || "").slice(0, 120), status: Number(status) || 500 };
  if (t && t.start) r.ms = Math.max(0, Date.now() - t.start);
  return r.method || r.route ? { request: r } : {};
}

/** Report a caught error. Only its type and where it happened are sent, and, given `input` (what the failing code
    was given), its shape: key names and types, never a value. captureError(e, { input: { cart, coupon } }) sends
    {cart: {items: undefined}, coupon: string}, and the fixer writes its failing test from that. */
/** A test sent on purpose to check the setup (an error whose message starts "Controxity test"): Controxity records it
    on the place as received, never as a problem. Only this flag leaves: never the message. */
const isTest = (message) => /^\s*(\w+:\s*)?controxity test\b/i.test(String(message || ""));

function captureError(error, { where = "", crash = false, input, request } = {}) {
  if (!cfg) return;
  const name = (error && (error.name || error.constructor?.name)) || "Error";
  const list = frames(error && error.stack, cfg.root);
  const given = input !== undefined && cfg.captureInput ? { input: shape(input) } : {};
  const said = cfg.messages && error && error.message && !isTest(error.message) ? { message: mask(error.message) } : {};
  add(`e|${name}|${list[list.length - 1] || ""}`, { type: "error", exception: name, frames: list, where, code: codeOf(error), crash, ...given, ...trailNow(),
    ...said, ...userNow(), ...(request ? request : {}), ...(isTest(error && error.message) ? { test: true } : {}) }, 1);
  step(`error:${name}`);  // (a later error sees this one in its steps)
  flagErrors();
}

/** Note a step, so an error after it shows how the app got there: step("cart.loaded"). A short code, never a value:
    letters, digits and - _ . : / and spaces. The last 20 are kept; routes, calls out with fetch, event() and failing
    health checks are noted by themselves. */
function step(name) {
  if (!cfg || !cfg.breadcrumbs) return;
  const code = String(name || "").replace(/[^\w:./ <>{}\[\]-]+/g, "-").replace(/\d{6,}/g, "#").slice(0, 100);
  if (!code) return;
  const t = trails.getStore() || appTrail;
  t.push({ step: code, at: Date.now() });
  if (t.length > STEPS) t.splice(0, t.length - STEPS);
}

/** The steps so far, as sent with an error: { trail: [{ step, ago }] } (ago: ms before now), or {} when none. */
function trailNow() {
  if (!cfg || !cfg.breadcrumbs) return {};
  const t = trails.getStore() || appTrail, now = Date.now();
  const steps = t.slice(-STEPS).map((x) => ({ step: x.step, ago: Math.max(0, now - x.at) }));
  return steps.length ? { trail: steps } : {};
}

/* Each request to a Node server (http, https, and Express, Koa, Nest… on top) gets its own steps by itself: Node says
   when a request starts, and its handling, all the way through its awaits, runs with a fresh trail. */
function newTrail() {
  if (cfg && cfg.breadcrumbs) trails.enterWith(Object.assign([], { start: Date.now() }));
}

function watchRequests() {
  if (watching) return;
  try { diagnostics.subscribe("http.server.request.start", newTrail); watching = true; } catch {}  // (older Node: trail() does it)
}

/** Each request its own steps, for a server Node's http doesn't start (most do it by themselves, see newTrail):
    app.use(controxity.trail()), before your routes. Harmless where it isn't needed. */
function trail() {
  return (req, res, next) => trails.run(Object.assign([], { start: Date.now() }), next);
}

/** A site, not an address: api.stripe.com → stripe.com, so no account or tenant in a subdomain is kept. */
function siteOf(input) {
  try {
    const host = new URL(typeof input === "string" ? input : input.url || input.href || String(input)).hostname;
    if (/^[\d.]+$/.test(host) || host.includes(":")) return "ip";
    const parts = host.split(".");
    const n = parts.length >= 3 && parts[parts.length - 2].length <= 3 ? 3 : 2;  // (co.uk, com.au)
    return parts.slice(-n).join(".");
  } catch { return "?"; }
}

/* fetch calls are steps: method, site, answer and time. Controxity's own sends aren't. */
function watchFetch() {
  if (realFetch || typeof globalThis.fetch !== "function") return;
  realFetch = globalThis.fetch;
  const real = realFetch;
  globalThis.fetch = async function fetch(input, init) {
    if (!cfg || !cfg.breadcrumbs) return real.apply(this, arguments);
    let mine = false;
    try { mine = new URL(typeof input === "string" ? input : input.url || String(input)).origin === new URL(cfg.url).origin; } catch {}
    if (mine) return real.apply(this, arguments);
    const t0 = Date.now(), method = String((init && init.method) || (input && input.method) || "GET").toUpperCase();
    try {
      const r = await real.apply(this, arguments);
      step(`http:${method} ${siteOf(input)} ${r.status} ${Date.now() - t0}ms`);
      return r;
    } catch (e) {
      step(`http:${method} ${siteOf(input)} ${codeOf(e) || (e && e.name) || "failed"} ${Date.now() - t0}ms`);
      throw e;
    }
  };
}

/** Say what must always be true: expect("total-not-negative", total >= 0). When it doesn't hold, that's a problem in
    Controxity, like an error, but nothing is thrown: the app carries on. It returns the condition, so
    `if (!controxity.expect("has-items", cart.items?.length > 0, { input: { cart } })) return emptyCart();` works too.
    The name is a short code (letters, digits, - _ . : /). Sent: the name, where it was checked, the shape of `input`,
    and how often it held and broke (counts only), so a problem can say "broken 3 of 1,200 times". */
function expect(name, condition, { input, where = "" } = {}) {
  const ok = !!condition;
  if (!cfg) return ok;
  try {
    const code = String(name || "").replace(/[^\w:./-]+/g, "-").slice(0, 80) || "unnamed";
    const c = checkCounts.get(code) || (checkCounts.size < MAX_CHECKS ? { held: 0, broken: 0 } : null);
    if (c) { c[ok ? "held" : "broken"]++; checkCounts.set(code, c); }
    if (ok) return ok;
    const here = new Error();
    const list = frames(String(here.stack || "").split("\n").filter((l, i) => i === 0 || !l.includes(__filename)).join("\n"), cfg.root);
    const given = input !== undefined && cfg.captureInput ? { input: shape(input) } : {};
    add(`x|${code}|${list[list.length - 1] || ""}`, { type: "error", exception: "ExpectationFailed", expect: code, frames: list, where, code: "", crash: false, ...given, ...trailNow() }, 1);
    step(`expect:${code}`);
    flagErrors();
  } catch {}
  return ok;
}

/** A switch: is "new-checkout" on? Code ships with it off, a person turns it on in Controxity, and it turns itself off
    when errors are plainly worse where it's on. A switch Controxity hasn't been told about gives `default` (false).
    Turned on for a share of uses: pass a steady `id` (a user's or account's own id: only a hash of it is used here,
    nothing is sent) so the same one always gets the same answer. Within a request it keeps its first answer.
      if (controxity.flag("new-checkout", { id: user.id })) return newCheckout(cart);   */
function flag(name, { default: dflt = false, id } = {}) {
  if (!cfg) return !!dflt;
  flagsUsed = true;
  const code = String(name || "").replace(/[^\w.:/-]+/g, "-").slice(0, 60);
  const req = trails.getStore();
  if (req && req.flags && code in req.flags) return req.flags[code];
  const f = flagValues[code];
  let on = !!dflt;
  if (f) {
    const pct = Math.max(0, Math.min(100, Number(f.percent)));
    on = !!f.on && (pct >= 100 || (id !== undefined && id !== null && id !== ""
      ? crypto.createHash("sha256").update(`${code}:${id}`).digest().readUInt32BE(0) % 100 < pct : Math.random() * 100 < pct));
  }
  const c = flagCounts.get(code) || { on: 0, off: 0, errors_on: 0, errors_off: 0 };
  c[on ? "on" : "off"] += 1;
  flagCounts.set(code, c);
  if (req) { req.flags = req.flags || {}; req.flags[code] = on; }
  step(`flag:${code} ${on ? "on" : "off"}`);
  return on;
}

/* An error in a request: counted for each switch the request asked about, on or off, so a switch is judged by the errors
   where it was on against those where it was off. Outside a request nothing is counted: it can't be told which. */
function flagErrors() {
  const req = trails.getStore();
  for (const [code, on] of Object.entries((req && req.flags) || {})) {
    const c = flagCounts.get(code) || { on: 0, off: 0, errors_on: 0, errors_off: 0 };
    c[on ? "errors_on" : "errors_off"] += 1;
    flagCounts.set(code, c);
  }
}

async function pullFlags() {
  if (!cfg) return;
  try {
    const r = await ask(`${cfg.url}/api/v1/flags`, { headers: { authorization: `Bearer ${cfg.key}` }, signal: AbortSignal.timeout(10_000) });
    if (r.ok) flagValues = (await r.json()).flags || {};
  } catch {}  // (the last answer stands: a switch doesn't flip because Controxity can't be reached)
}

/** What a value looks like, without it: {items: "undefined", lines: [{sku: "string", qty: "number"}]}. Strings say
    only "string" (or "" when empty), numbers "number" (or NaN): no value is kept, and a key that looks like data (an
    id, an email, a token) is kept as [key]. At most 6 deep and 150 parts. */
function shape(value, depth = 0, seen = new WeakSet(), budget = { n: 0 }) {
  if (++budget.n > 150 || depth > 6) return "more";
  switch (typeof value) {
    case "undefined": return "undefined";
    case "string": return value === "" ? '""' : "string";
    case "number": return Number.isNaN(value) ? "NaN" : Number.isFinite(value) ? "number" : "Infinity";
    case "bigint": case "boolean": case "symbol": case "function": return typeof value;
  }
  if (value === null) return "null";
  if (value instanceof Date) return "date";
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return "bytes";
  if (value instanceof Map) return "map";
  if (value instanceof Set) return "set";
  if (seen.has(value)) return "circular";
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      if (!value.length) return [];
      const each = value.slice(0, 5).map((x) => shape(x, depth + 1, seen, budget));
      const leaves = [...new Set(each.filter((x) => typeof x === "string"))];
      if (leaves.length === each.length && leaves.length <= 4) return [leaves.join("|")];  // ([string|null])
      return [each.find((x) => typeof x !== "string") ?? each[0]];
    }
    const out = {}, keys = Object.keys(value);
    for (const k of keys.slice(0, 30)) {
      const name = KEY.test(k) && !DATA.test(k) ? k : "[key]";
      if (name in out) continue;
      let v;
      try { v = value[k]; } catch { v = {}; }  // (a getter that throws: something, of no known shape)
      out[name] = shape(v, depth + 1, seen, budget);
    }
    if (keys.length > 30) out["..."] = "more";
    return out;
  } finally { seen.delete(value); }
}

/** The route as the first step of a request's trail: "route:POST /carts/:id", a pattern, never the path asked for. */
function routeStep(req, pattern) {
  const t = trails.getStore();
  if (!t || !pattern || !cfg?.breadcrumbs || t.routed) return;
  const code = `route:${String(req.method || "").toUpperCase()} ${pattern}`.replace(/[^\w:./ <>{}\[\]-]+/g, "-").slice(0, 100);
  t.unshift({ step: code, at: t.start || Date.now() });
  t.routed = true;
  if (t.length > STEPS) t.splice(1, t.length - STEPS);
}

/** A request's input, as a web framework gives it: its route params, query and body (whichever it has). */
function requestInput(req) {
  if (!req || !cfg?.captureInput) return undefined;
  const out = {};
  for (const k of ["params", "query", "body"]) {
    const v = req[k];
    if (v === undefined || v === null || v === "" || (typeof v === "object" && !Array.isArray(v) && !Object.keys(v).length)) continue;
    out[k] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Relay an error one of your apps sent this server, so phones report with no key or store update. message and stack
    are what the app sent: only the type (the word before the first ":") and the places leave this server. */
function captureClient({ message = "", stack = "", version = "", component = "", where = "", platform = "", crash = false } = {}) {
  if (!cfg) return;
  const name = clientType(message);
  const js = frames(`\n${stack}`, cfg.root, true), list = js.length ? js : nativeFrames(stack);  // (JavaScript, else Kotlin, Java or Flutter)
  add(`c|${component}|${platform}|${version}|${name}|${list[list.length - 1] || ""}`,
    { type: "error", exception: name, frames: list, where, version, component, crash: !!crash, ...(platform ? { platform } : {}),
      ...(cfg.messages && message && !isTest(message) ? { message: mask(String(message).replace(/^\s*[\w$.]+:\s*/, "")) } : {}), ...(isTest(message) ? { test: true } : {}) }, 1);  // (crash: it ended the app; a staged rollout watches these)
}

/** Say how something is: health("database", false, "high") raises a finding, health("database", true) clears it. An
    outside service by its name, with why when it fails: health("google_play", false, "high", "play-403"). */
function health(code, ok, severity = "medium", reason = "") {
  if (cfg && !ok) step(`health:${code} failing${reason ? ` ${reason}` : ""}`);
  if (cfg) add(`h|${code}`, { type: "health", code, ok: !!ok, severity, ...(reason && !ok ? { reason: String(reason).slice(0, 60) } : {}) }, 0);
}

/** Count something that happened. */
function event(name, count = 1) {
  if (cfg) { add(`v|${name}`, { type: "event", name }, count); step(`event:${name}`); }
}

/** Phones (or browsers) on a version, seen by your server with no error: call it when one talks to your API, with the
    version the app says it is, e.g. clientVersion("android", req.headers["x-app-version"]). Counted and sent once a
    minute, so Controxity can tell a fix has reached people, not only that it's in the code.

    A phone app can also say which store build it is: `native` (the store version, e.g. Expo's
    Application.nativeApplicationVersion) and `runtime` (what over-the-air updates must match, e.g. Expo's
    Updates.runtimeVersion). Then Controxity knows by itself when a change needs a new store build, holds over-the-air
    updates until phones have it, and tells you, so a store build is never missed:
      clientVersion("android", req.headers["x-app-version"], { native: req.headers["x-app-native"], runtime: req.headers["x-app-runtime"] }) */
function clientVersion(platform, version, opts = 1) {
  if (!cfg || !platform || !version) return;
  const o = typeof opts === "object" && opts ? opts : { count: opts };
  const native = o.native ? String(o.native).slice(0, 60) : "", runtime = o.runtime ? String(o.runtime).slice(0, 80) : "";
  add(`c|${platform}|${version}|${native}|${runtime}`, { type: "version", platform: String(platform).slice(0, 20), version: String(version).slice(0, 60),
    ...(native ? { native } : {}), ...(runtime ? { runtime } : {}) }, Number(o.count) || 1);
}

/* Web frameworks catch a route's errors themselves and answer with a 500, so nothing is "uncaught": each needs one line. */

function failed(status) { return !status || status >= 500; }

/** Express: app.use(controxity.express()), after your routes. */
function express() {
  return (error, req, res, next) => {
    if (failed(error && (error.status || error.statusCode))) { const pattern = req && req.route && `${req.baseUrl || ""}${req.route.path}`; routeStep(req, pattern);
      captureError(error, { input: requestInput(req), request: requestOf(req, pattern, error && (error.status || error.statusCode)) }); }
    next(error);
  };
}

/** NestJS: controxity.nest(app), after NestFactory.create. Your error responses stay as they are. */
function nest(app) {
  const { BaseExceptionFilter } = require("@nestjs/core");
  class Filter extends BaseExceptionFilter {
    catch(error, host) {
      if (failed(error && typeof error.getStatus === "function" ? error.getStatus() : 500)) {
        let req;
        try { req = host.switchToHttp().getRequest(); } catch {}
        const pattern = req && (req.route?.path || req.routeOptions?.url);
        routeStep(req, pattern);
        captureError(error, { input: requestInput(req), request: requestOf(req, pattern, typeof error?.getStatus === "function" ? error.getStatus() : 500) });
      }
      super.catch(error, host);
    }
  }
  app.useGlobalFilters(new Filter(app.getHttpAdapter()));
  try { app.use(trail()); } catch {}  // (each request its own steps)
}

/** Fastify: controxity.fastify(app), before your routes. */
function fastify(app) {
  app.addHook("onRequest", (request, reply, done) => trails.run(Object.assign([], { start: Date.now() }), done));  // (each request its own steps)
  app.addHook("onError", async (request, reply, error) => {
    if (failed(error && error.statusCode)) { const pattern = request.routeOptions?.url || request.routerPath; routeStep(request, pattern);
      captureError(error, { input: requestInput(request), request: requestOf(request, pattern, error && error.statusCode) }); }
  });
}

/** Is it connected? Say so plainly, for a developer setting this up: { ok, why }. Run it once, at start or by hand. */
async function check() {
  if (!cfg) return { ok: false, why: "init() hasn't run, or it had no key or url." };
  refused = { key: "", until: 0 };  // (asked on purpose: it really asks, and a key that works again sends again)
  try {
    await post("/api/v1/signals", { version: cfg.version, signals: [] });
    return { ok: true, why: `Connected to ${cfg.url}.` };
  } catch (e) { return { ok: false, why: explain(e) }; }
}

function explain(e) {
  if (e && e.status === 401) return "The key was refused: check it under Where it runs in Controxity (a new key stops the old one). It is tried again in an hour, or when the app restarts.";
  if (e && e.status) return `Controxity answered ${e.status}.`;
  return `Controxity can't be reached at ${cfg.url}: ${(e && e.cause && e.cause.code) || (e && e.message) || "no answer"}.`;
}

/** Where this app's errors and crashes stand in Controxity, and its latest shipped version, so your server can show
    what happened to a problem next to it (open, fixed in which version, ignored, or came back). */
async function problems() {
  if (!cfg) return { version: "", problems: [] };
  const r = await ask(`${cfg.url}/api/v1/problems`, { headers: { authorization: `Bearer ${cfg.key}` }, signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw Object.assign(new Error(`Controxity answered ${r.status}.`), { status: r.status });
  return r.json();
}

/** For your server, when it serves the phones their over-the-air updates and a kind of phone rolls out in stages:
    [{ platform, version, percent, state, previous }]. Give `version` to `percent` of phones (inRollout), the rest
    stay on `previous`. A kind of phone not listed: every phone gets the newest. Ask about once a minute. */
async function rollouts() {
  if (!cfg) return [];
  const r = await ask(`${cfg.url}/api/v1/rollouts`, { headers: { authorization: `Bearer ${cfg.key}` }, signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw Object.assign(new Error(`Controxity answered ${r.status}.`), { status: r.status });
  return (await r.json()).rollouts || [];
}

/** Does this phone get the update? The same phone always lands in the same place (0 to 99) for a version, so a
    phone that got it keeps getting it as the share widens. Pass a rollouts() entry and a steady id of the phone
    (an install id, never a person's name or email). */
function inRollout(rollout, deviceId) {
  if (!rollout) return true;
  const pct = Math.max(0, Math.min(100, Number(rollout.percent)));
  if (pct >= 100) return true;
  if (pct <= 0 || !deviceId) return false;
  const h = crypto.createHash("sha256").update(`${rollout.version}:${deviceId}`).digest();
  return h.readUInt32BE(0) % 100 < pct;
}

/** Is this post really from Controxity? Pass the raw body (a string or Buffer, exactly as it came), the
    X-Controxity-Signature header and the secret shown when updates were turned on. */
function verifyUpdate(body, signature, secret) {
  if (!body || !signature || !secret) return false;
  const want = "sha256=" + crypto.createHmac("sha256", secret).update(body).digest("hex");
  const a = Buffer.from(String(signature)), b = Buffer.from(want);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** The problem in a problems() list that an error is part of: same type and part, and the same place when it has one.
    Pass what you passed to captureClient (an app's crash) or the error itself (your server's). */
function problemFor(list, report = {}) {
  const fromError = report instanceof Error;
  const message = fromError ? "" : String(report.message || "");
  const name = fromError ? (report.name || "Error") : clientType(message);
  const root = cfg ? cfg.root : process.cwd();
  const js = fromError ? frames(report.stack || "", root) : frames(`\n${report.stack || ""}`, root, true);  // (as captureClient reads an app's)
  const list2 = js.length || fromError ? js : nativeFrames(report.stack || "");
  const last = list2[list2.length - 1] || "";
  const component = fromError ? "" : String(report.component || "");
  const same = (list || []).filter((p) => p.exception === name && (!component || !p.component || p.component === component));
  return same.find((p) => last && p.frame === last) || same.slice().sort((a, b) => (b.last || 0) - (a.last || 0))[0] || null;
}

let warned = "";
function warnOnce(e) {  // (once per kind of problem: a developer sees it, and a log isn't flooded)
  const why = explain(e);
  if (why !== warned) { warned = why; warn(why); }
}

/* A refused key (a licence that ended, a key replaced) isn't asked again for an hour: an app doesn't knock on Controxity
   every minute for ever. A new init() (a new key) asks at once. It's that key that waits: an answer to the old key that
   arrives after a new init() (a send still on its way) doesn't stop the new one. */
const REFUSED_WAIT = 3600_000;
let refused = { key: "", until: 0 };
async function ask(url, options) {
  const key = String((options && options.headers && options.headers.authorization) || "").slice(7);
  if (key === refused.key && Date.now() < refused.until) throw Object.assign(new Error("controxity 401"), { status: 401 });  // (no call: still refused)
  const r = await fetch(url, options);
  if (r.status === 401) refused = { key, until: Date.now() + REFUSED_WAIT };
  return r;
}

async function post(where, body) {
  const r = await ask(`${cfg.url}${where}`, { method: "POST", signal: AbortSignal.timeout(10_000),
    headers: { authorization: `Bearer ${cfg.key}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw Object.assign(new Error(`controxity ${r.status}`), { status: r.status });
  return r.json();
}

/* The heartbeat: "this server is alive", once a minute when there's nothing else to send (a send is a sign of life too).
   When they stop, Controxity says the server is down. stopping: it's shutting down on purpose, so that's no outage. */
async function beat(stopping = false) {
  if (!cfg?.heartbeat) return;
  try { await post("/api/v1/heartbeat", { version: cfg.version, every: Math.round(cfg.every / 1000), ...(stopping ? { stopping: true } : {}) }); }
  catch (e) { warnOnce(e); }
}

/* An installed copy says "I'm up on this version" once per version, so its team sees how many copies run each version
   and that a new build can reach Controxity, without waiting for an error. It sends the version and a random id made
   for this install, kept in ~/.controxity: no person, no licence, no machine. A send that fails is tried at the next
   start. Servers don't: their heartbeat says it already. checkIn: false turns it off. */
function installFile() {
  const name = crypto.createHash("sha256").update(String(cfg.key)).digest("hex").slice(0, 16);
  return path.join(os.homedir(), ".controxity", `${name}.json`);
}
async function sayUp() {
  if (!cfg?.sendOnly || !cfg.version) return;
  try {
    const file = installFile();
    let seen = {};
    try { seen = JSON.parse(fs.readFileSync(file, "utf8")) || {}; } catch {}
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(String(seen.install || ""))) seen = { install: crypto.randomBytes(16).toString("hex") };
    if (seen.version === cfg.version) return;  // (said already)
    await post("/api/v1/started", { version: cfg.version, install: seen.install });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ install: seen.install, version: cfg.version }));
  } catch (e) { warnOnce(e); }
}

/** Send what's waiting now. A failed send keeps it for the next try. */
async function flush() {
  if (!cfg) return;
  for (const [code, c] of flagCounts) tally("flag", code, c);  // (each switch's uses and errors since the last send)
  for (const [code, c] of checkCounts) tally("check", code, c);  // (each expectation: held and broken since the last send)
  flagCounts = new Map();
  checkCounts = new Map();
  if (!waiting.size) return beat();
  const batch = waiting;
  waiting = new Map();
  try {
    await post("/api/v1/signals", { version: cfg.version, env: ENV, signals: [...batch.values()] });
    if (cfg?.saved) { fs.rmSync(cfg.saved, { force: true }); cfg.saved = ""; }
  } catch (e) {
    warnOnce(e);
    for (const [k, s] of batch) {
      if (TALLIES[s.type]) tally(s.type, s.name, s);
      else add(k, s, s.count || 0);
    }
  }
}

/** Counts waiting to be sent, added to any already waiting under the same name. */
function tally(type, name, c) {
  const key = `${type === "flag" ? "f" : "k"}|${name}`, have = waiting.get(key);
  if (have) for (const k of TALLIES[type]) have[k] += c[k];
  else if (waiting.size < MAX_WAITING) waiting.set(key, { type, name, ...Object.fromEntries(TALLIES[type].map(k => [k, c[k]])) });
}

/** What a person reported, in their own words. Returns its id, or null when it couldn't be sent. */
async function report({ title = "", what = "", expected = "", steps = "" } = {}) {
  if (!cfg) return null;
  try {
    return (await post("/api/v1/bugs", { title, what, expected, steps, version: cfg.version })).id;
  } catch { return null; }
}

/** Stop, sending what's waiting first (call it when the app shuts down). */
async function shutdown(send = true) {
  if (timer) clearInterval(timer);
  timer = null;
  if (handlers) for (const [name, fn] of Object.entries(handlers)) process.off(name, fn);
  handlers = null;
  if (send) { await flush(); await beat(true); }
  cfg = null;
  waiting = new Map();
  appTrail = [];
  flagValues = {}; flagCounts = new Map(); flagsUsed = false; checkCounts = new Map();
  if (realFetch) { globalThis.fetch = realFetch; realFetch = null; }
  if (watching) { diagnostics.unsubscribe("http.server.request.start", newTrail); watching = false; }
}

/** Next.js (13.4 and newer): errors in routes, server components, server actions and middleware, which Next answers
    itself, so nothing is "uncaught". In instrumentation.ts:
      export async function register() {
        if (process.env.NEXT_RUNTIME === "nodejs") require("controxity").init({ key: process.env.CONTROXITY_KEY, url: process.env.CONTROXITY_URL });
      }
      export const onRequestError = (...args) => require("controxity").nextOnRequestError(...args);
    Only the route's pattern goes (/shop/[id]), never the address with its values. */
function nextOnRequestError(error, request, context) {
  if (!cfg) return;
  try {
    const route = String((context && context.routePath) || "").slice(0, 200);
    const method = String((request && request.method) || "").toUpperCase().slice(0, 10);
    if (route) step(`${method} ${route}`);
    captureError(error, { where: [method, route, context && context.routeType].filter(Boolean).join(" ") });
  } catch {}  // (never hurts the app)
}

module.exports = { init, nextOnRequestError, check, express, nest, fastify, captureError, setUser, mask, expect, flag, step, trail, shape, captureClient, health, codeOf, event, clientVersion, report, problems, problemFor, rollouts, inRollout, verifyUpdate, flush, shutdown };
