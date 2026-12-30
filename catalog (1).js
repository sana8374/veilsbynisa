// Veils by Nisa - product catalog, settings and photo uploads (no packages needed).
// The shop's products live in ONE file on the server (catalog.json, in the same safe folder as the orders).
// If that file does not exist yet, the built-in products below are used, so the shop always works.
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const store = require("./store.js");

const DIR = store.dir;
const FILE = path.join(DIR, "catalog.json"), HIST = path.join(DIR, "catalog-history"), UP = path.join(DIR, "uploads");
for (const d of [HIST, UP]) { try { fs.mkdirSync(d, { recursive: true }); } catch (e) {} }

/* The products the shop starts with (same as the first version of the site). */
const DEFAULT_PRODUCTS = [
 {
  "id": "georgette-shimmer",
  "name": "Premium Georgette Shimmer Hijab",
  "price": 279,
  "mrp": 0,
  "col": "#cf9aa9",
  "type": "Colour",
  "count": 12,
  "names": [
   "Dusty Rose",
   "Dark Slate Grey",
   "Blush Lilac",
   "Soft Muted Olive Green",
   "Caramel",
   "Muted Rose-Purple",
   "Deep Eggplant Purple",
   "Warm Taupe",
   "Dark Brown",
   "Rosewood",
   "Muted Lavender",
   "Slate Blue"
  ],
  "d": "Lightweight Premium Georgette with a subtle shimmer and an elegant drape, perfect for adding a refined touch to your look.",
  "main": "images/georgette-shimmer/main.jpg",
  "sheets": [
   "images/georgette-shimmer/colours.jpg"
  ]
 },
 {
  "id": "cotton",
  "name": "Cotton Hijab",
  "price": 299,
  "mrp": 0,
  "col": "#6f7040",
  "type": "Colour",
  "count": 12,
  "names": [
   "Camel",
   "Dark Chocolate Brown",
   "Light Beige",
   "Dusty Mauve",
   "Ivory",
   "Black",
   "Olive Beige",
   "Light Beige",
   "Coffee Brown",
   "White",
   "Chocolate Brown",
   "Charcoal Grey"
  ],
  "d": "A smooth, breathable fabric offering everyday comfort and effortless styling.",
  "main": "images/cotton/main.jpg",
  "sheets": [
   "images/cotton/colours-1.jpg",
   "images/cotton/colours-2.jpg"
  ]
 },
 {
  "id": "chiffon",
  "name": "Premium Chiffon Hijab",
  "price": 349,
  "mrp": 0,
  "col": "#efe0cc",
  "type": "Design",
  "count": 12,
  "d": "Lightweight Premium Chiffon featuring elegant digital prints, a soft finish and a beautifully flowing drape.",
  "main": "images/chiffon/main.jpg",
  "sheets": [
   "images/chiffon/designs-1.jpg",
   "images/chiffon/designs-2.jpg"
  ]
 },
 {
  "id": "jersey",
  "name": "Premium Classic Jersey Hijab",
  "price": 329,
  "mrp": 0,
  "col": "#8e5d78",
  "type": "Colour",
  "count": 12,
  "names": [
   "Dusty Rose",
   "Camel",
   "Taupe",
   "Mulberry",
   "Chestnut",
   "Oatmeal",
   "Burgundy",
   "Dark Chocolate",
   "Espresso",
   "Burnt Orange",
   "Moss Green",
   "Auburn"
  ],
  "d": "Soft, stretchable and comfortable. Our Premium Classic Jersey hijabs offer a secure fit and effortless styling for everyday wear.",
  "main": "images/jersey/main.jpg",
  "sheets": [
   "images/jersey/colours-1.jpg",
   "images/jersey/colours-2.jpg"
  ]
 },
 {
  "id": "malaysian-georgette",
  "name": "Malaysian Georgette Hijab",
  "price": 329,
  "mrp": 0,
  "col": "#cf9aa9",
  "type": "Colour",
  "count": 18,
  "names": [
   "Taupe",
   "Khaki",
   "Mocha",
   "Tan",
   "Caramel",
   "Brown",
   "Blush Pink",
   "Peach Nude",
   "Fuchsia",
   "Wine",
   "Deep Purple",
   "Dark Plum",
   "Baby Pink",
   "Soft Pink",
   "Blush Pink",
   "Orchid Purple",
   "Dusty Rose",
   "Berry Red"
  ],
  "d": "Lightweight and flowy, our Malaysian Georgette Hijabs offer a soft texture and a graceful drape for effortless everyday styling.",
  "main": "images/malaysian-georgette/main.jpg",
  "sheets": [
   "images/malaysian-georgette/colours.jpg"
  ]
 },
 {
  "id": "pashmina",
  "name": "Pashmina Hijab",
  "price": 599,
  "mrp": 0,
  "col": "#8e5d78",
  "type": "Design",
  "count": 12,
  "d": "Soft, lightweight and beautifully draped. Our Pashmina Hijabs offer everyday comfort with a timeless, elegant finish.",
  "main": "images/pashmina/main.jpg",
  "sheets": [
   "images/pashmina/designs-1.jpg",
   "images/pashmina/designs-2.jpg",
   "images/pashmina/designs-3.jpg"
  ]
 }
];
const DEFAULT_SETTINGS = { freeShipMin: 999, shipFee: 80, codFee: 80, ticker: "" };

const IMG_REPO = /^images\/[a-z0-9-]{2,40}\/[A-Za-z0-9._-]{1,60}\.(jpg|jpeg|png|webp)$/;
const IMG_UP = /^uploads\/[a-f0-9]{24}\.(jpg|png|webp)$/;
const UP_NAME = /^[a-f0-9]{24}\.(jpg|png|webp)$/;
const COL = /^#[0-9a-fA-F]{6}$/;
const MAX_PRODUCTS = 60, MAX_SHEETS = 12, MAX_UPLOAD = 6 * 1024 * 1024;

const clean = (s, max) => String(s == null ? "" : s).replace(/[\u0000-\u001f\u007f<>"`\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const int = (v, lo, hi) => { const n = Number(v); return Number.isInteger(n) && n >= lo && n <= hi ? n : null; };
const slug = s => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);

function withDefaults(p) {
  return { id: p.id, name: p.name, price: p.price, mrp: p.mrp || 0, col: p.col || "#cf9aa9", type: p.type === "Design" ? "Design" : "Colour",
    count: p.count || 1, names: Array.isArray(p.names) ? p.names : [], d: p.d || "", main: p.main || "", sheets: Array.isArray(p.sheets) ? p.sheets : [],
    soldOut: !!p.soldOut, hidden: !!p.hidden, deleted: !!p.deleted, soldOptions: Array.isArray(p.soldOptions) ? p.soldOptions : [] };
}
/* ---------- stock numbers (kept in their own file, so an order never clashes with an admin save) ---------- */
const STOCK_FILE = path.join(DIR, "stock.json");
function readStock() { try { const j = JSON.parse(fs.readFileSync(STOCK_FILE, "utf8")); return j && typeof j === "object" ? j : {}; } catch (e) { return {}; } }
function writeStock(m) { const tmp = STOCK_FILE + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(m)); fs.renameSync(tmp, STOCK_FILE); }
const stockArr = (p, m) => { const a = m[p.id], out = []; for (let i = 0; i < p.count; i++) { const v = a && a[i]; out.push(Number.isInteger(v) && v >= 0 ? v : null); } return out; };
/* what the shop should treat as sold out: the owner's switches PLUS every colour whose stock is 0 */
function effective(p, m) {
  const stock = stockArr(p, m), sold = new Set(p.soldOptions);
  stock.forEach((v, i) => { if (v === 0) sold.add(i + 1); });
  const allSold = p.count > 0 && sold.size >= p.count;
  return { ...p, stock, autoSold: stock.some(v => v === 0), allSold, soldOptions: [...sold].sort((a, b) => a - b), soldOut: !!p.soldOut || allSold };
}
const builtIn = () => ({ version: 0, updated: null, settings: { ...DEFAULT_SETTINGS }, products: DEFAULT_PRODUCTS.map(withDefaults) });

/* ---------- reading (cached, re-read when the file changes) ---------- */
let cache = { key: "", data: null };
function read() {
  let st; try { st = fs.statSync(FILE); } catch (e) { return builtIn(); }
  const key = st.mtimeMs + ":" + st.size;
  if (cache.key === key && cache.data) return cache.data;
  try {
    const j = JSON.parse(fs.readFileSync(FILE, "utf8"));
    const v = validate(j, null, true);
    if (v.ok) { cache = { key, data: v.catalog }; return v.catalog; }
    console.error("catalog.json is not valid, using the last good copy:", v.error);
  } catch (e) { console.error("catalog.json could not be read:", e.message); }
  const last = history()[0];
  if (last) { try { const h = JSON.parse(fs.readFileSync(path.join(HIST, last.file), "utf8")); const v = validate(h.data, null, true); if (v.ok) return v.catalog; } catch (e) {} }
  return builtIn();
}
exports.get = read;
exports.settings = () => read().settings;
exports.productMap = () => { const m = Object.create(null), sm = readStock(); for (const p of read().products) m[p.id] = effective(p, sm); return m; };
/* for the admin page: the saved products (owner's own switches) plus the stock numbers */
exports.getAdmin = () => { const c = read(), sm = readStock(); return { ...c, products: c.products.map(p => { const e = effective(p, sm); return { ...p, stock: e.stock, autoSold: e.autoSold, allSold: e.allSold }; }) }; };
exports.publicView = () => {
  const c = read(), sm = readStock();
  return { version: c.version, settings: c.settings, products: c.products.filter(p => !p.hidden && !p.deleted).map(p => effective(p, sm)).map(p => ({ left: p.stock, id: p.id, name: p.name, price: p.price, mrp: p.mrp, col: p.col, type: p.type, count: p.count, names: p.names, d: p.d, main: p.main, sheets: p.sheets, soldOut: p.soldOut, soldOptions: p.soldOptions })) };
};

/* ---------- checking what the admin page sends ---------- */
function validate(input, existing, trusted) {
  if (!input || typeof input !== "object") return { ok: false, error: "Nothing to save." };
  const s = input.settings || {};
  const settings = {
    freeShipMin: int(s.freeShipMin, 0, 100000), shipFee: int(s.shipFee, 0, 2000), codFee: int(s.codFee, 0, 2000), ticker: clean(s.ticker, 200)
  };
  if (settings.freeShipMin === null) return { ok: false, error: "Free delivery amount must be a whole number (for example 999)." };
  if (settings.shipFee === null) return { ok: false, error: "Delivery charge must be a whole number (for example 80)." };
  if (settings.codFee === null) return { ok: false, error: "Cash on delivery charge must be a whole number (for example 80)." };
  if (!Array.isArray(input.products) || input.products.length > MAX_PRODUCTS) return { ok: false, error: "Too many products (limit " + MAX_PRODUCTS + ")." };
  const oldIds = new Set(((existing && existing.products) || []).map(p => p.id)), seen = new Set(), out = [], stockSets = {};
  for (const raw of input.products) {
    if (!raw || typeof raw !== "object") return { ok: false, error: "A product is not valid." };
    const name = clean(raw.name, 80);
    if (name.length < 2) return { ok: false, error: "Every product needs a name (at least 2 letters)." };
    let id = typeof raw.id === "string" ? raw.id : "";
    if (!id) { id = slug(name) || "product"; let n = 2, base = id; while (seen.has(id) || oldIds.has(id)) id = base + "-" + n++; }
    if (!/^[a-z0-9-]{2,40}$/.test(id)) return { ok: false, error: "A product has a bad id." };
    if (seen.has(id)) return { ok: false, error: "Two products have the same id: " + id };
    seen.add(id);
    const price = int(raw.price, 1, 100000);
    if (price === null) return { ok: false, error: `Price of "${name}" must be a whole number of rupees (for example 299).` };
    const mrp = raw.mrp === "" || raw.mrp == null || Number(raw.mrp) === 0 ? 0 : int(raw.mrp, 1, 200000);
    if (mrp === null) return { ok: false, error: `Original price of "${name}" must be a whole number, or empty.` };
    if (mrp && mrp <= price) return { ok: false, error: `Original price of "${name}" must be higher than its price (or leave it empty).` };
    const type = raw.type === "Design" ? "Design" : "Colour";
    const count = int(raw.count, 1, 60);
    if (count === null) return { ok: false, error: `Number of ${type.toLowerCase()}s for "${name}" must be between 1 and 60.` };
    const names = type === "Colour" ? (Array.isArray(raw.names) ? raw.names : []).slice(0, count).map(n => clean(n, 40)) : [];
    const col = COL.test(String(raw.col || "")) ? String(raw.col).toLowerCase() : "#cf9aa9";
    const d = clean(raw.d, 700);
    const main = raw.main ? String(raw.main) : "";
    if (main && !(IMG_REPO.test(main) || IMG_UP.test(main))) return { ok: false, error: `The main photo of "${name}" is not valid.` };
    const sheets = Array.isArray(raw.sheets) ? raw.sheets.map(String) : [];
    if (sheets.length > MAX_SHEETS) return { ok: false, error: `"${name}" has too many extra photos (limit ${MAX_SHEETS}).` };
    for (const f of [main, ...sheets].filter(Boolean)) {
      if (!(IMG_REPO.test(f) || IMG_UP.test(f))) return { ok: false, error: `A photo of "${name}" is not valid.` };
      if (!trusted && IMG_UP.test(f) && !fs.existsSync(path.join(UP, f.slice(8)))) return { ok: false, error: `A photo of "${name}" was not uploaded properly. Please upload it again.` };
    }
    const soldOptions = [...new Set((Array.isArray(raw.soldOptions) ? raw.soldOptions : []).map(Number).filter(n => Number.isInteger(n) && n >= 1 && n <= count))].sort((a, b) => a - b);
    if (raw.stock !== undefined && raw.stock !== null) {
      if (!Array.isArray(raw.stock) || raw.stock.length > 60) return { ok: false, error: `Stock numbers of "${name}" are not valid.` };
      const arr = [];
      for (let i = 0; i < count; i++) {
        const v = raw.stock[i];
        if (v === "" || v === null || v === undefined) { arr.push(null); continue; }
        const n = int(v, 0, 100000);
        if (n === null) return { ok: false, error: `Stock of "${name}" (${type.toLowerCase()} ${i + 1}) must be a whole number like 6, or empty for no limit.` };
        arr.push(n);
      }
      stockSets[id] = arr;
    }
    out.push({ id, name, price, mrp, col, type, count, names, d, main, sheets, soldOut: !!raw.soldOut, hidden: !!raw.hidden, deleted: !!raw.deleted, soldOptions });
  }
  return { ok: true, stockSets, catalog: { version: Number(input.version) || 0, updated: input.updated || null, settings, products: out } };
}
exports.validate = validate;

/* ---------- saving (safe: writes a new file, keeps the old one in history) ---------- */
function history() {
  try {
    return fs.readdirSync(HIST).filter(f => /^catalog-\d{13}-\d+\.json$/.test(f)).sort().reverse().map(f => {
      let meta = {}; try { const h = JSON.parse(fs.readFileSync(path.join(HIST, f), "utf8")); meta = { at: h.at, summary: h.summary, version: h.version }; } catch (e) {}
      return { file: f, ...meta };
    });
  } catch (e) { return []; }
}
exports.history = history;

function describe(oldC, newC) {
  const out = [], op = Object.fromEntries(oldC.products.map(p => [p.id, p])), np = Object.fromEntries(newC.products.map(p => [p.id, p]));
  for (const p of newC.products) {
    const o = op[p.id];
    if (!o) { out.push(`Added "${p.name}"`); continue; }
    if (p.deleted && !o.deleted) { out.push(`Removed "${p.name}"`); continue; }
    if (!p.deleted && o.deleted) out.push(`Brought back "${p.name}"`);
    if (o.price !== p.price) out.push(`${p.name}: price ₹${o.price} → ₹${p.price}`);
    if (o.mrp !== p.mrp) out.push(`${p.name}: original price ${o.mrp || "none"} → ${p.mrp || "none"}`);
    if (o.soldOut !== p.soldOut) out.push(`${p.name}: ${p.soldOut ? "marked SOLD OUT" : "back in stock"}`);
    if (o.hidden !== p.hidden) out.push(`${p.name}: ${p.hidden ? "hidden from the shop" : "shown in the shop"}`);
    if (o.name !== p.name) out.push(`Renamed "${o.name}" → "${p.name}"`);
    if (JSON.stringify(o.soldOptions) !== JSON.stringify(p.soldOptions)) out.push(`${p.name}: sold-out ${p.type.toLowerCase()}s changed`);
    if (o.main !== p.main || JSON.stringify(o.sheets) !== JSON.stringify(p.sheets)) out.push(`${p.name}: photos changed`);
    if (o.d !== p.d || o.count !== p.count || o.type !== p.type || JSON.stringify(o.names) !== JSON.stringify(p.names) || o.col !== p.col) out.push(`${p.name}: details changed`);
  }
  if (oldC.products.map(p => p.id).join() !== newC.products.filter(p => op[p.id]).map(p => p.id).join() && !out.length) out.push("Product order changed");
  const os = oldC.settings, ns = newC.settings;
  if (os.freeShipMin !== ns.freeShipMin) out.push(`Free delivery from ₹${os.freeShipMin} → ₹${ns.freeShipMin}`);
  if (os.shipFee !== ns.shipFee) out.push(`Delivery charge ₹${os.shipFee} → ₹${ns.shipFee}`);
  if (os.codFee !== ns.codFee) out.push(`Cash on delivery charge ₹${os.codFee} → ₹${ns.codFee}`);
  if (os.ticker !== ns.ticker) out.push("Top banner text changed");
  return out.length ? out.join("; ").slice(0, 400) : "Saved (no visible change)";
}

function writeAtomic(c, summary) {
  const cur = read(), next = { ...c, version: cur.version + 1, updated: new Date().toISOString() };
  const tmp = FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(next, null, 1));
  // keep a copy of what was live before (this is what "Undo" brings back)
  try {
    fs.writeFileSync(path.join(HIST, `catalog-${String(Date.now()).padStart(13, "0")}-${cur.version}.json`), JSON.stringify({ at: new Date().toISOString(), version: cur.version, summary: summary || "", data: cur }));
    const all = history(); for (const h of all.slice(40)) { try { fs.unlinkSync(path.join(HIST, h.file)); } catch (e) {} }
  } catch (e) { console.error("history copy failed:", e.message); }
  fs.renameSync(tmp, FILE);
  cache = { key: "", data: null };
  return next;
}

let saving = false;
exports.save = (input, baseVersion) => {
  if (saving) return { ok: false, error: "Another save is in progress. Please try again." };
  saving = true;
  try {
    const cur = read();
    if (Number(baseVersion) !== cur.version) return { ok: false, conflict: true, error: "The shop was changed on another phone or computer. The page will reload so you do not overwrite it." };
    const v = validate(input, cur, false); if (!v.ok) return v;
    let summary = describe(cur, v.catalog);
    const sm = readStock(), changedStock = [];
    for (const [id, arr] of Object.entries(v.stockSets || {})) {
      const p = v.catalog.products.find(x => x.id === id); if (!p) continue;
      if (JSON.stringify(stockArr(p, sm)) !== JSON.stringify(arr)) { changedStock.push(p.name); sm[id] = arr; }
    }
    if (changedStock.length) summary = (summary === "Saved (no visible change)" ? "" : summary + "; ") + changedStock.map(n => `${n}: stock numbers updated`).join("; ");
    const saved = writeAtomic(v.catalog, summary);
    if (changedStock.length) writeStock(sm);
    return { ok: true, catalog: saved, summary };
  } catch (e) { console.error("catalog save failed:", e); return { ok: false, error: "Could not save. Please try again." }; }
  finally { saving = false; }
};
exports.restore = (file, baseVersion) => {
  if (!/^catalog-\d{13}-\d+\.json$/.test(String(file))) return { ok: false, error: "Unknown version." };
  let h; try { h = JSON.parse(fs.readFileSync(path.join(HIST, file), "utf8")); } catch (e) { return { ok: false, error: "That version is no longer available." }; }
  const v = validate(h.data, null, true); if (!v.ok) return { ok: false, error: "That version is damaged." };
  if (saving) return { ok: false, error: "Another save is in progress. Please try again." };
  saving = true;
  try {
    const cur = read();
    if (Number(baseVersion) !== cur.version) return { ok: false, conflict: true, error: "The shop was changed on another phone or computer. The page will reload." };
    const saved = writeAtomic(v.catalog, "Went back to the version saved " + (h.at || "earlier"));
    return { ok: true, catalog: saved };
  } catch (e) { return { ok: false, error: "Could not restore. Please try again." }; }
  finally { saving = false; }
};

/* ---------- stock goes down when an order is placed, and back up if it is cancelled ---------- */
/* lines: [[productId, optionNumber, quantity], ...] ; options without a stock number are not counted */
exports.takeStock = lines => {
  const m = readStock(), pm = Object.create(null), short = []; let changed = false;
  for (const p of read().products) pm[p.id] = p;
  for (const [id, n, qty] of lines || []) {
    const p = pm[id]; if (!p || !Number.isInteger(n) || n < 1 || n > p.count || !(qty > 0)) continue;
    const a = stockArr(p, m), cur = a[n - 1]; if (cur === null) continue;
    if (qty > cur) short.push(`${p.name} (${p.type.toLowerCase()} ${n}): the customer bought ${qty} but only ${cur} were in stock`);
    a[n - 1] = Math.max(0, cur - qty); m[id] = a; changed = true;
  }
  if (changed) { try { writeStock(m); } catch (e) { console.error("stock write failed:", e.message); } }
  return short;
};
exports.giveStock = lines => {
  const m = readStock(), pm = Object.create(null); let changed = false;
  for (const p of read().products) pm[p.id] = p;
  for (const [id, n, qty] of lines || []) {
    const p = pm[id]; if (!p || !Number.isInteger(n) || n < 1 || n > p.count || !(qty > 0)) continue;
    const a = stockArr(p, m); if (a[n - 1] === null) continue;
    a[n - 1] = Math.min(100000, a[n - 1] + qty); m[id] = a; changed = true;
  }
  if (changed) { try { writeStock(m); } catch (e) { console.error("stock write failed:", e.message); } }
  return changed;
};

/* ---------- photo uploads ---------- */
exports.MAX_UPLOAD = MAX_UPLOAD;
exports.saveUpload = buf => {
  if (!Buffer.isBuffer(buf) || buf.length < 100) return { ok: false, error: "That file is empty." };
  if (buf.length > MAX_UPLOAD) return { ok: false, error: "That photo is too big (limit 6 MB)." };
  let ext = "";
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) ext = "jpg";
  else if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) ext = "png";
  else if (buf.slice(0, 4).toString("latin1") === "RIFF" && buf.slice(8, 12).toString("latin1") === "WEBP") ext = "webp";
  else return { ok: false, error: "Please use a JPG, PNG or WEBP photo." };
  const name = crypto.randomBytes(12).toString("hex") + "." + ext;
  try { fs.writeFileSync(path.join(UP, name), buf); } catch (e) { return { ok: false, error: "Could not save the photo on the server." }; }
  return { ok: true, path: "uploads/" + name };
};
exports.uploadFile = name => UP_NAME.test(String(name)) ? path.join(UP, name) : null;
exports.dir = DIR;
