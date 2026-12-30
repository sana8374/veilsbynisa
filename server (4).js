// Veils by Nisa - web server for Hostinger (Node.js Web App). No packages needed.
// Serves the website, the /api backend, the photos uploaded from /admin, and the password-protected /admin area (products, photos, stock, orders).
const http = require("http"), fs = require("fs"), path = require("path"), crypto = require("crypto");
const { handler } = require("./api.js");
const store = require("./store.js");
const catalog = require("./catalog.js");
const admin = require("./admin.js");

const ROOT = __dirname, PORT = process.env.PORT || 3000;
const MIME = { ".html": "text/html; charset=utf-8", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8", ".xml": "application/xml" };
const ROOT_FILES = new Set(["/index.html", "/logo.png", "/robots.txt", "/sitemap.xml", "/favicon.ico", "/favicon.png"]);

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
  if (pathname.startsWith("/uploads/")) {   // photos uploaded from /admin (stored outside the website folder, so redeploys never delete them)
    const f = catalog.uploadFile(pathname.slice(9));
    if (f) return fs.readFile(f, (err, data) => {
      if (err) { res.writeHead(404, { "Content-Type": "text/plain" }); return res.end("Not found"); }
      res.writeHead(200, { "Content-Type": MIME[path.extname(f)], "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" }); res.end(data);
    });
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

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost"); let pathname;
    try { pathname = decodeURIComponent(url.pathname); } catch (e) { res.writeHead(400, { "Content-Type": "text/plain" }); return res.end("Bad request"); }
    if (pathname === "/api" || pathname.startsWith("/api/")) {
      const body = req.method === "POST" ? await readBody(req) : "";
      const out = await handler({ httpMethod: req.method, path: pathname, queryStringParameters: Object.fromEntries(url.searchParams), headers: req.headers, body, isBase64Encoded: false });
      res.writeHead(out.statusCode || 200, out.headers || {}); return res.end(out.body || "");
    }
    if (await admin.handle(req, res, url, pathname)) return;
    if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405); return res.end(); }
    serveStatic(res, pathname);
  } catch (e) { console.error(e); res.writeHead(500, { "Content-Type": "text/plain" }); res.end("Server error"); }
}).listen(PORT, () => console.log("Veils by Nisa running on port " + PORT));
admin.startBackups();   // daily backup email to the owner
