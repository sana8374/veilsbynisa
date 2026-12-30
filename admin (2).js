// Veils by Nisa - the /admin area (login: user "admin", password = ADMIN_PASSWORD). No packages needed.
// Products, photos, stock, prices, delivery settings, orders, and "undo". The page itself is admin.html.
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const store = require("./store.js");
const catalog = require("./catalog.js");
const api = require("./api.js");

const STATUSES = ["New", "Confirmed", "Packed", "Shipped", "Delivered", "Cancelled"];
const STATUS_FILE = path.join(store.dir, "order-status.json");

/* ----- one CSV of orders (or any list), same as the Download button ----- */
function csvOf(kind) {
  const st = readStatus();
  const rows = store.list(kind).map(r => { const { ship, stk, ...x } = r; if (kind === "orders") { x.status = (st[r.id] && st[r.id].status) || "New"; x.note = (st[r.id] && st[r.id].note) || ""; } return x; });
  const cols = [...new Set(rows.flatMap(r => Object.keys(r)))];
  return [cols.map(csvCell).join(",")].concat(rows.map(r => cols.map(c => csvCell(r[c])).join(","))).join("\n");
}

/* ----- backup: the owner gets an email every day with all orders, products and stock numbers attached ----- */
const BACKUP_FILE = path.join(store.dir, "backup-state.json");
const b64 = s => Buffer.from(s, "utf8").toString("base64");
const readIf = f => { try { return fs.readFileSync(f, "utf8"); } catch (e) { return ""; } };
async function sendBackup() {
  const to = api.ownerEmails(); if (!to.length) return { ok: false, error: "No owner email is set (OWNER_EMAIL in Hostinger)." };
  const orders = store.list("orders").length, when = new Date().toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
  const files = [["orders.csv", csvOf("orders")], ["products.json", readIf(path.join(store.dir, "catalog.json")) || "{}"], ["stock.json", readIf(path.join(store.dir, "stock.json")) || "{}"], ["subscribers.csv", csvOf("subscribers")]];
  const ok = await api.sendMail({ to, subject: `Daily backup - Veils by Nisa - ${when} (${orders} orders)`,
    html: `<div style="font-family:Arial,sans-serif;color:#2b1a24;line-height:1.5"><h3>Your daily backup</h3><p>${orders} orders so far. Attached: <b>orders.csv</b> (open in Excel), <b>products.json</b> and <b>stock.json</b> (your products, prices and stock numbers), <b>subscribers.csv</b>.</p><p>Keep this email. If anything is ever lost, send it to your developer.</p><p style="font-size:12px;color:#85606f">Product photos are not attached. Keep the originals on your phone.</p></div>`,
    attachments: files.map(([filename, text]) => ({ filename, content: b64(String(text).trim() ? text : "(nothing here yet)\n") })) });
  if (ok) { try { fs.writeFileSync(BACKUP_FILE, JSON.stringify({ last: Date.now() })); } catch (e) {} }
  return ok ? { ok: true } : { ok: false, error: "The backup email could not be sent. Check the email settings in Hostinger." };
}
function startBackups() {
  if (String(process.env.BACKUP_AUTO || "").toLowerCase() === "false") return;
  const tick = async () => {
    try { let last = 0; try { last = JSON.parse(readIf(BACKUP_FILE)).last || 0; } catch (e) {} if (Date.now() - last >= 23 * 3600e3) await sendBackup(); }
    catch (e) { console.error("backup failed:", e.message); }
  };
  setTimeout(tick, Number(process.env.BACKUP_FIRST_MS) || 3 * 60e3).unref(); setInterval(tick, 3600e3).unref();
}
exports.startBackups = startBackups;

/* ----- login (Basic auth) with a lock after too many wrong passwords ----- */
function adminOk(req) {
  const pw = (process.env.ADMIN_PASSWORD || "").trim(); if (!pw) return false;
  const m = /^Basic (.+)$/.exec(req.headers.authorization || ""); if (!m) return false;
  const given = Buffer.from(m[1], "base64").toString(); const want = "admin:" + pw;
  const a = Buffer.from(given), b = Buffer.from(want);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const fails = new Map();
const whoIs = req => String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || "all";
const locked = req => { if ((process.env.RATE_LIMIT_OFF || "").toLowerCase() === "true") return false; const now = Date.now(), a = (fails.get(whoIs(req)) || []).filter(t => now - t < 9e5); fails.set(whoIs(req), a); return a.length >= 15; };
const failed = req => { const a = fails.get(whoIs(req)) || []; a.push(Date.now()); fails.set(whoIs(req), a); };

/* ----- helpers ----- */
const SEC = { "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY" };
const send = (res, code, obj) => { res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...SEC }); res.end(JSON.stringify(obj)); };
const csvCell = v => { let s = String(v == null ? "" : v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };   // a leading ' stops Excel running typed-in formulas
function readRaw(req, limit) {
  return new Promise((resolve, reject) => {
    let n = 0, over = false; const chunks = [];
    req.on("data", c => { n += c.length; if (over) { if (n > limit * 8) req.destroy(); return; } if (n > limit) { over = true; chunks.length = 0; } else chunks.push(c); });   // too big: stop keeping it, answer politely at the end
    req.on("end", () => over ? reject(new Error("too large")) : resolve(Buffer.concat(chunks)));
    req.on("error", reject); req.on("close", () => { if (!req.complete) reject(new Error("closed")); });
  });
}
/* a change request must come from our own admin page (stops other websites from sending changes with the client's saved login) */
function sameSite(req) {
  if (req.headers["x-admin-request"] !== "1") return false;
  const sfs = req.headers["sec-fetch-site"]; if (sfs && sfs !== "same-origin" && sfs !== "none") return false;
  const o = req.headers.origin;
  if (o) { try { if (new URL(o).host !== String(req.headers.host || "")) return false; } catch (e) { return false; } }
  return true;
}
const readStatus = () => { try { return JSON.parse(fs.readFileSync(STATUS_FILE, "utf8")) || {}; } catch (e) { return {}; } };
const writeStatus = o => { const tmp = STATUS_FILE + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(o)); fs.renameSync(tmp, STATUS_FILE); };
const clean = (s, max) => String(s == null ? "" : s).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

function orderRows() {
  const st = readStatus();
  return store.list("orders").slice(0, 500).map(o => { const { ship, stk, ...rest } = o; return { ...rest, canShip: !!ship, status: (st[o.id] && st[o.id].status) || "New", note: (st[o.id] && st[o.id].note) || "" }; });
}
function lists() {
  const have = new Set(store.list("orders").map(r => r.id));
  const pick = (rows, cols) => rows.slice(0, 300).map(r => Object.fromEntries(cols.map(c => [c, r[c] == null ? "" : String(r[c])])));
  return {
    check: pick(store.list("orders_unverified"), ["at", "order", "name", "phone", "email", "address", "items", "total", "payment", "verified"]),
    started: pick(store.list("payments_pending").filter(r => !have.has(r.id)), ["at", "id", "name", "phone", "email", "total", "rzp"]),
    subscribers: pick(store.list("subscribers"), ["at", "email"]),
    leads: pick(store.list("leads"), ["at", "phone", "cart"])
  };
}

/* ----- the router: returns true when the request was for /admin ----- */
async function handle(req, res, url, pathname) {
  if (!(pathname === "/admin" || pathname === "/admin/" || pathname === "/admin/export" || pathname.startsWith("/admin/api/"))) return false;
  if (locked(req)) { res.writeHead(429, { "Content-Type": "text/plain" }); res.end("Too many wrong passwords. Please try again in 15 minutes."); return true; }
  if (!adminOk(req)) {
    if (req.headers.authorization) failed(req);
    res.writeHead(401, { "WWW-Authenticate": 'Basic realm="Veils by Nisa admin"', "Content-Type": "text/plain", ...SEC });
    res.end(process.env.ADMIN_PASSWORD ? "Login required" : "Admin is off: set ADMIN_PASSWORD in the hosting environment variables."); return true;
  }
  const method = req.method;

  if (pathname === "/admin" || pathname === "/admin/") {
    if (method !== "GET" && method !== "HEAD") { res.writeHead(405); res.end(); return true; }
    let html; try { html = fs.readFileSync(path.join(__dirname, "admin.html")); } catch (e) { res.writeHead(500, { "Content-Type": "text/plain" }); res.end("admin.html is missing. Upload it to GitHub next to index.html."); return true; }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", ...SEC,
      "Content-Security-Policy": "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" });
    res.end(html); return true;
  }

  if (pathname === "/admin/export") {
    const kind = url.searchParams.get("kind"); if (!store.kinds.includes(kind)) { res.writeHead(400); res.end("bad kind"); return true; }
    res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${kind}.csv"`, "Cache-Control": "no-store", ...SEC });
    res.end(csvOf(kind)); return true;
  }

  /* ---- JSON API ---- */
  const route = pathname.slice("/admin/api".length);
  try {
    if (method === "GET") {
      if (route === "/catalog") { const c = catalog.getAdmin(); return send(res, 200, { ok: true, catalog: c, statuses: STATUSES }), true; }
      if (route === "/history") return send(res, 200, { ok: true, history: catalog.history().slice(0, 30) }), true;
      if (route === "/orders") return send(res, 200, { ok: true, orders: orderRows(), statuses: STATUSES }), true;
      if (route === "/lists") return send(res, 200, { ok: true, ...lists() }), true;
      if (route === "/shiplink") {
        const o = store.list("orders").find(r => r.id === url.searchParams.get("id"));
        const link = api.shipLink({ headers: req.headers }, o);
        return send(res, 200, link ? { ok: true, url: link } : { ok: false, error: o ? (o.ship ? "Delhivery is not set up yet." : "This is an older order. Use the button in its email instead.") : "Order not found." }), true;
      }
      return send(res, 404, { ok: false }), true;
    }
    if (method !== "POST") return send(res, 405, { ok: false }), true;
    if (!sameSite(req)) return send(res, 403, { ok: false, error: "Please use the admin page itself (reload it and try again)." }), true;

    if (route === "/upload") {
      let buf; try { buf = await readRaw(req, catalog.MAX_UPLOAD + 1024); } catch (e) { return send(res, 413, { ok: false, error: "That photo is too big (limit 6 MB)." }), true; }
      const r = catalog.saveUpload(buf); return send(res, r.ok ? 200 : 400, r), true;
    }
    let body = {}; try { body = JSON.parse((await readRaw(req, 400000)).toString() || "{}"); } catch (e) { return send(res, 400, { ok: false, error: "Could not read that request." }), true; }
    if (route === "/catalog") {
      const r = catalog.save({ settings: body.settings, products: body.products }, body.baseVersion);
      return send(res, r.ok ? 200 : r.conflict ? 409 : 400, r.ok ? { ok: true, catalog: catalog.getAdmin(), summary: r.summary } : { ok: false, conflict: !!r.conflict, error: r.error }), true;
    }
    if (route === "/restore") {
      const r = catalog.restore(body.file, body.baseVersion);
      return send(res, r.ok ? 200 : r.conflict ? 409 : 400, r.ok ? { ok: true, catalog: catalog.getAdmin() } : { ok: false, conflict: !!r.conflict, error: r.error }), true;
    }
    if (route === "/backup-now") { const r = await sendBackup(); return send(res, r.ok ? 200 : 500, r), true; }
    if (route === "/order-status") {
      const id = String(body.id || ""), status = String(body.status || "");
      if (!STATUSES.includes(status) || !store.list("orders").some(o => o.id === id)) return send(res, 400, { ok: false, error: "Unknown order or status." }), true;
      const st = readStatus(), prev = st[id] || {}, ord = store.list("orders").find(o => o.id === id);
      let restocked = !!prev.restocked, stockMsg = "";
      if (ord && Array.isArray(ord.stk) && ord.stk.length) {   // cancelled orders give their pieces back (once)
        const was = prev.status === "Cancelled", now = status === "Cancelled";
        if (now && !was && !restocked) { if (catalog.giveStock(ord.stk)) { restocked = true; stockMsg = "Stock was added back."; } }
        else if (!now && was && restocked) { catalog.takeStock(ord.stk); restocked = false; stockMsg = "Stock was taken out again."; }
      }
      st[id] = { status, note: clean(body.note, 200), at: new Date().toISOString(), restocked }; writeStatus(st);
      return send(res, 200, { ok: true, stockMsg }), true;
    }
    return send(res, 404, { ok: false }), true;
  } catch (e) { console.error("admin error:", e); return send(res, 500, { ok: false, error: "Server error. Please try again." }), true; }
}
exports.handle = handle;
