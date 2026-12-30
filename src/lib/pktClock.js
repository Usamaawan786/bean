// ── App-wide Pakistan time ────────────────────────────────────────────────
// Imported FIRST in main.jsx, before anything else runs.
//
// Why: the café's POS and kitchen tablets have had their clocks ~13h off (a US
// time zone with the wall clock wound forward to read Pakistan time). Every time
// the app stamped ("placed at", "ready at", ticket times…) or showed was then wrong
// or depended on which device you looked at.
//
// What this does, for the whole app, on every device:
//  1. "Now" comes from the server clock. The gap between this device and the server
//     is measured (HTTP Date header) and applied to Date.now() and new Date().
//  2. Every local-time calculation and display is Pakistan time (UTC+5, no DST),
//     whatever time zone the device is set to: getHours(), "today", date-fns
//     format(), toLocaleString(), Intl.DateTimeFormat, new Date(y, m, d) and
//     date-time strings without a zone are all read as PKT.
//
// Stored timestamps are unchanged in format (toISOString is still UTC), so the
// backend and existing data keep working.

const PKT_OFFSET_MIN = 300; // UTC+5, Pakistan has no daylight saving
const PKT_MS = PKT_OFFSET_MIN * 60 * 1000;
const PKT_ZONE = "Asia/Karachi";
const OFFSET_KEY = "bean_server_clock_offset_ms";
const MIN_CORRECTION_MS = 2000; // ignore jitter; only correct clocks that are really off

(function installPktClock() {
  const g = typeof globalThis !== "undefined" ? globalThis : window;
  if (g.__beanPktClock) return;
  const RealDate = g.Date;
  const P = RealDate.prototype;
  const realNow = RealDate.now.bind(RealDate);
  const getTime = P.getTime;

  // ── 1. Server-corrected "now" ──────────────────────────────────────────
  let offsetMs = 0;
  try {
    const saved = Number(g.localStorage?.getItem(OFFSET_KEY));
    if (Number.isFinite(saved) && Math.abs(saved) >= MIN_CORRECTION_MS) offsetMs = saved;
  } catch (e) { /* storage blocked: start uncorrected, sync below */ }
  const now = () => realNow() + offsetMs;

  // ── helpers ────────────────────────────────────────────────────────────
  const shifted = (d) => {
    const t = getTime.call(d);
    return new RealDate(Number.isNaN(t) ? NaN : t + PKT_MS);
  };
  // y, m, d, h, mi, s, ms read as Pakistan wall-clock time
  const pktFieldsToEpoch = (args) => {
    const n = args.map(Number);
    return RealDate.UTC(n[0], n[1] ?? 0, n[2] ?? 1, n[3] ?? 0, n[4] ?? 0, n[5] ?? 0, n[6] ?? 0) - PKT_MS;
  };
  const DATE_ONLY_ISO = /^\s*[+-]?\d{4,6}(-\d{2}(-\d{2})?)?\s*$/; // spec: read as UTC
  const HAS_ZONE = /(Z|[+-]\d{2}:?\d{2}|\b(?:UTC|GMT|UT)\b[+-]?\d{0,4})\s*(\([^)]*\))?\s*$/i;
  const parseStr = (s) => {
    const t = RealDate.parse(s);
    if (Number.isNaN(t)) return NaN;
    if (DATE_ONLY_ISO.test(s) || HAS_ZONE.test(s) || /\b(?:UTC|GMT)\b/i.test(s)) return t;
    // The browser read it as device-local wall time; re-read that wall time as PKT.
    const deviceTzo = new RealDate(t).getTimezoneOffset.call(new RealDate(t)); // original, minutes
    return t - deviceTzo * 60000 - PKT_MS;
  };

  // keep the device's real offset getter for parseStr before we override it
  const realGetTimezoneOffset = P.getTimezoneOffset;
  const deviceTzoAt = (t) => realGetTimezoneOffset.call(new RealDate(t));
  const parseString = (s) => {
    const t = RealDate.parse(s);
    if (Number.isNaN(t)) return NaN;
    if (DATE_ONLY_ISO.test(s) || HAS_ZONE.test(s) || /\b(?:UTC|GMT)\b/i.test(s)) return t;
    return t - deviceTzoAt(t) * 60000 - PKT_MS;
  };
  void parseStr;

  // ── 2. Date constructor: server "now", PKT for local fields/strings ─────
  function BeanDate(...args) {
    if (!new.target) return new BeanDate().toString(); // Date() called as a function
    let inst;
    if (args.length === 0) inst = new RealDate(now());
    else if (args.length === 1) inst = new RealDate(typeof args[0] === "string" ? parseString(args[0]) : args[0]);
    else inst = new RealDate(pktFieldsToEpoch(args));
    if (new.target !== BeanDate) Object.setPrototypeOf(inst, new.target.prototype);
    return inst;
  }
  BeanDate.prototype = P;
  BeanDate.now = now;
  BeanDate.parse = (s) => parseString(String(s));
  BeanDate.UTC = RealDate.UTC;
  Object.defineProperty(P, "constructor", { value: BeanDate, writable: true, configurable: true });

  // ── local getters / setters → Pakistan time ─────────────────────────────
  const getterPairs = {
    getFullYear: "getUTCFullYear", getMonth: "getUTCMonth", getDate: "getUTCDate",
    getDay: "getUTCDay", getHours: "getUTCHours", getMinutes: "getUTCMinutes",
    getSeconds: "getUTCSeconds", getMilliseconds: "getUTCMilliseconds",
  };
  for (const [local, utc] of Object.entries(getterPairs)) {
    const utcFn = P[utc];
    P[local] = function () { return utcFn.call(shifted(this)); };
  }
  P.getYear = function () { const y = this.getFullYear(); return Number.isNaN(y) ? NaN : y - 1900; };
  P.getTimezoneOffset = function () { return Number.isNaN(getTime.call(this)) ? NaN : -PKT_OFFSET_MIN; };

  const setTime = P.setTime;
  const setterPairs = {
    setFullYear: "setUTCFullYear", setMonth: "setUTCMonth", setDate: "setUTCDate",
    setHours: "setUTCHours", setMinutes: "setUTCMinutes", setSeconds: "setUTCSeconds",
    setMilliseconds: "setUTCMilliseconds",
  };
  for (const [local, utc] of Object.entries(setterPairs)) {
    const utcFn = P[utc];
    P[local] = function (...a) {
      const t = getTime.call(this);
      // spec: setFullYear on an invalid date starts from +0 local time
      const tmp = Number.isNaN(t)
        ? new RealDate(local === "setFullYear" ? 0 : NaN)
        : new RealDate(t + PKT_MS);
      utcFn.apply(tmp, a);
      const nt = getTime.call(tmp);
      return setTime.call(this, Number.isNaN(nt) ? NaN : nt - PKT_MS);
    };
  }

  // ── string output in Pakistan time ──────────────────────────────────────
  const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const p2 = (n) => String(n).padStart(2, "0");
  const datePart = (s) => `${DAYS[s.getUTCDay()]} ${MONTHS[s.getUTCMonth()]} ${p2(s.getUTCDate())} ${String(s.getUTCFullYear()).padStart(4, "0")}`;
  const timePart = (s) => `${p2(s.getUTCHours())}:${p2(s.getUTCMinutes())}:${p2(s.getUTCSeconds())} GMT+0500 (Pakistan Standard Time)`;
  P.toString = function () {
    if (Number.isNaN(getTime.call(this))) return "Invalid Date";
    const s = shifted(this); return `${datePart(s)} ${timePart(s)}`;
  };
  P.toDateString = function () {
    if (Number.isNaN(getTime.call(this))) return "Invalid Date";
    return datePart(shifted(this));
  };
  P.toTimeString = function () {
    if (Number.isNaN(getTime.call(this))) return "Invalid Date";
    return timePart(shifted(this));
  };

  const withZone = (options) => (options && options.timeZone ? options : { ...(options || {}), timeZone: PKT_ZONE });
  for (const name of ["toLocaleString", "toLocaleDateString", "toLocaleTimeString"]) {
    const orig = P[name];
    P[name] = function (locales, options) { return orig.call(this, locales, withZone(options)); };
  }

  // Intl.DateTimeFormat defaults to Pakistan time too (explicit timeZone still wins).
  if (g.Intl && g.Intl.DateTimeFormat) {
    const RealDTF = g.Intl.DateTimeFormat;
    const BeanDTF = function (locales, options) { return new RealDTF(locales, withZone(options)); };
    BeanDTF.prototype = RealDTF.prototype;
    BeanDTF.supportedLocalesOf = RealDTF.supportedLocalesOf.bind(RealDTF);
    g.Intl.DateTimeFormat = BeanDTF;
  }

  g.Date = BeanDate;
  g.__beanPktClock = {
    get offsetMs() { return offsetMs; },
    realNow,
    sync: () => syncWithServer(),
  };

  // ── measure the device↔server clock gap (and keep it fresh) ─────────────
  async function syncWithServer() {
    try {
      const loc = g.location;
      if (!loc || !/^https?:$/.test(loc.protocol) || loc.hostname === "localhost") return;
      const t0 = realNow();
      const r = await fetch(`${loc.origin}/?_clock=${t0}`, { method: "HEAD", cache: "no-store" });
      const t1 = realNow();
      const header = r.headers.get("date");
      const serverMs = header ? RealDate.parse(header) : NaN;
      if (Number.isNaN(serverMs) || t1 - t0 > 10000) return; // no header or too slow to trust
      // The Date header is whole seconds: +500ms is the expected midpoint.
      const measured = serverMs + 500 - (t0 + t1) / 2;
      offsetMs = Math.abs(measured) >= MIN_CORRECTION_MS ? Math.round(measured) : 0;
      try { g.localStorage?.setItem(OFFSET_KEY, String(offsetMs)); } catch (e) { /* ignore */ }
    } catch (e) { /* offline: keep the last known offset */ }
  }
  if (typeof g.fetch === "function") {
    syncWithServer();
    setInterval(syncWithServer, 10 * 60 * 1000);
    g.addEventListener?.("online", syncWithServer);
    g.document?.addEventListener?.("visibilitychange", () => {
      if (g.document.visibilityState === "visible") syncWithServer();
    });
  }
})();
