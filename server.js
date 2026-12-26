// Veils by Nisa - web server for Hostinger (Node.js Web App). No packages needed.
// Serves the website, the /api backend, and a password-protected /admin page that lists orders.
const http = require("http"), fs = require("fs"), path = require("path"), crypto = require("crypto");
const { handler } = require("./api.js");
const store = require("./store.js");

const ROOT = __dirname, PORT = process.env.PORT || 3000;
const MIME = { ".html": "text/html; charset=utf-8", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8", ".xml": "application/xml" };
const ROOT_FILES = new Set(["/index.html", "/logo.png", "/robots.txt", "/sitemap.xml", "/favicon.ico", "/favicon.png"]);
const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function sendFile(res, file) {
  const ext = path.extname(file).toLowerCase();
  fs.readFile(file, (err, data) => {
    if (err || !MIME[ext]) { res.writeHead(404, { "Content-Type": "text/plain" }); return res.end("Not found"); }
    res.writeHead(200, { "Content-Type": MIME[ext], "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=86400", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "strict-origin-when-cross-origin" });
    res.end(data);
  });
}
function serveStatic(res, pathname) {
  if (pathname === "/") pathname = "/index.html";
  if (ROOT_FILES.has(pathname)) return sendFile(res, path.join(ROOT, pathname));
  if (pathname.startsWith("/images/")) {
    const f = path.normalize(path.join(ROOT, pathname));
    if (f.startsWith(path.join(ROOT, "images") + path.sep)) return sendFile(res, f);
  }
  res.writeHead(404, { "Content-Type": "text/plain" }); res.end("Not found");
}
function readBody(req, limit = 200000) {
  return new Promise((resolve, reject) => {
    let n = 0; const chunks = [];
    req.on("data", c => { n += c.length; if (n > limit) { reject(new Error("too large")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks).toString()));
    req.on("error", reject);
  });
}

/* ----- admin page: /admin (login: user "admin", password = ADMIN_PASSWORD) ----- */
function adminOk(req) {
  const pw = (process.env.ADMIN_PASSWORD || "").trim(); if (!pw) return false;
  const m = /^Basic (.+)$/.exec(req.headers.authorization || ""); if (!m) return false;
  const given = Buffer.from(m[1], "base64").toString(); const want = "admin:" + pw;
  const a = Buffer.from(given), b = Buffer.from(want);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const csvCell = v => { let s = String(v == null ? "" : v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };   // a leading ' stops Excel running typed-in formulas
const fails = new Map();   // wrong admin passwords, per visitor
const whoIs = req => String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || "all";
const locked = req => { if ((process.env.RATE_LIMIT_OFF || "").toLowerCase() === "true") return false; const now = Date.now(), a = (fails.get(whoIs(req)) || []).filter(t => now - t < 9e5); fails.set(whoIs(req), a); return a.length >= 15; };
const failed = req => { const a = fails.get(whoIs(req)) || []; a.push(Date.now()); fails.set(whoIs(req), a); };
function adminPage() {
  const sect = (title, kind, cols) => {
    const rows = store.list(kind);
    return `<h2>${title} (${rows.length}) <a style="font-size:13px" href="/admin/export?kind=${kind}">Download CSV</a></h2><div style="overflow-x:auto"><table><tr>${cols.map(c => `<th>${esc(c)}</th>`).join("")}</tr>${rows.slice(0, 300).map(r => `<tr>${cols.map(c => `<td>${esc(r[c])}</td>`).join("")}</tr>`).join("") || `<tr><td colspan="${cols.length}">Nothing yet</td></tr>`}</table></div>`;
  };
  const have = new Set(store.list("orders").map(r => r.id));
  const started = store.list("payments_pending").filter(r => !have.has(r.id)).slice(0, 100);
  const startedHtml = `<h2>Online payments started, no order saved yet (${started.length}) <a style="font-size:13px" href="/admin/export?kind=payments_pending">Download CSV</a></h2><p style="font-size:13px;max-width:760px">Usually these are customers who opened the payment window and cancelled. If the payment shows <b>Captured</b> in Razorpay, the order will appear above within a minute, or send it using the details below.</p><div style="overflow-x:auto"><table><tr>${["at", "id", "name", "phone", "email", "total", "rzp"].map(c => `<th>${c}</th>`).join("")}</tr>${started.map(r => `<tr>${["at", "id", "name", "phone", "email", "total", "rzp"].map(c => `<td>${esc(r[c])}</td>`).join("")}</tr>`).join("") || `<tr><td colspan="7">Nothing</td></tr>`}</table></div>`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Orders</title><style>body{font-family:Arial,sans-serif;background:#fbf1ec;color:#2b1a24;margin:0;padding:16px}table{border-collapse:collapse;background:#fff;font-size:13px}th,td{border:1px solid #ecd9d2;padding:6px 8px;text-align:left;vertical-align:top}th{background:#47112f;color:#fff}h1,h2{color:#47112f}</style></head><body><h1>Veils by Nisa – orders</h1>
  ${sect("Orders", "orders", ["at", "id", "name", "phone", "email", "address", "items", "total", "payment"])}
  ${sect("Orders needing a check (server could not verify)", "orders_unverified", ["at", "order", "name", "phone", "email", "address", "items", "total", "payment", "verified"])}
  ${startedHtml}
  ${sect("Subscribers", "subscribers", ["at", "email"])}${sect("Leads (popup numbers)", "leads", ["at", "phone", "cart"])}</body></html>`;
}

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost"); let pathname;
    try { pathname = decodeURIComponent(url.pathname); } catch (e) { res.writeHead(400, { "Content-Type": "text/plain" }); return res.end("Bad request"); }
    if (pathname === "/api" || pathname.startsWith("/api/")) {
      const body = req.method === "POST" ? await readBody(req) : "";
      const out = await handler({ httpMethod: req.method, path: pathname, queryStringParameters: Object.fromEntries(url.searchParams), headers: req.headers, body, isBase64Encoded: false });
      res.writeHead(out.statusCode || 200, out.headers || {}); return res.end(out.body || "");
    }
    if (pathname === "/admin" || pathname === "/admin/export") {
      if (locked(req)) { res.writeHead(429, { "Content-Type": "text/plain" }); return res.end("Too many wrong passwords. Please try again in 15 minutes."); }
      if (!adminOk(req)) { if (req.headers.authorization) failed(req); res.writeHead(401, { "WWW-Authenticate": 'Basic realm="Veils by Nisa admin"', "Content-Type": "text/plain" }); return res.end(process.env.ADMIN_PASSWORD ? "Login required" : "Admin is off: set ADMIN_PASSWORD in the hosting environment variables."); }
      if (pathname === "/admin") { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }); return res.end(adminPage()); }
      const kind = url.searchParams.get("kind"); if (!store.kinds.includes(kind)) { res.writeHead(400); return res.end("bad kind"); }
      const rows = store.list(kind), cols = [...new Set(rows.flatMap(r => Object.keys(r)))];
      res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${kind}.csv"` });
      return res.end([cols.map(csvCell).join(",")].concat(rows.map(r => cols.map(c => csvCell(r[c])).join(","))).join("\n"));
    }
    if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405); return res.end(); }
    serveStatic(res, pathname);
  } catch (e) { console.error(e); res.writeHead(500, { "Content-Type": "text/plain" }); res.end("Server error"); }
}).listen(PORT, () => console.log("Veils by Nisa running on port " + PORT));
