// Veils by Nisa - backend (one file, no packages to install). Runs inside server.js on Hostinger.
// Does: Razorpay payments, MSG91 OTP, order emails (customer + client) via Resend, Delhivery pincode check + shipment creation.
// ALL secrets live only in Netlify > Environment variables (never in index.html or GitHub). The list is in SETUP-GUIDE.md.
const crypto = require("crypto");
let store = null; try { store = require("./store"); } catch (e) {}   // saves orders / leads / subscribers on the Hostinger server
const catalog = require("./catalog");   // products, prices, stock and delivery settings (edited in the /admin page)

const BRAND = "Veils by Nisa";
// Trusted prices + names come from catalog.js (the products you edit in /admin). The customer's browser is never trusted for prices.

const env = k => (process.env[k] || "").trim();
const json = (code, body) => ({ statusCode: code, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }, body: JSON.stringify(body) });
const page = (code, body) => ({ statusCode: code, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" }, body });
const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const R = n => "\u20B9" + Number(n).toLocaleString("en-IN");
const timeout = ms => AbortSignal.timeout(ms);
/* ---------- spam protection (in memory; resets when the server restarts) ---------- */
const hits = new Map();
const tooMany = (key, max, ms) => {
  if (env("RATE_LIMIT_OFF").toLowerCase() === "true") return false;
  const now = Date.now(), a = (hits.get(key) || []).filter(t => now - t < ms);
  if (a.length >= max) { hits.set(key, a); return true; }
  a.push(now); hits.set(key, a);
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.length || now - v[v.length - 1] > 36e5) hits.delete(k);
  return false;
};
const ipOf = event => String(((event.headers || {})["x-forwarded-for"]) || "").split(",")[0].trim();
const TOO_MANY = () => json(429, { ok: false, error: "Too many attempts. Please wait a few minutes, or WhatsApp us to place your order." });
const inflight = new Set();   // order ids being saved right now (stops the browser and Razorpay both saving the same order)
const savedOrder = id => (store ? store.list("orders").find(r => r.id === id) : null);

/* ---------- signed tokens (OTP-verified proof, and the "create shipment" link) ---------- */
const sign = obj => {
  const s = env("APP_SECRET"); if (!s) throw new Error("APP_SECRET missing");
  const p = Buffer.from(JSON.stringify(obj)).toString("base64url");
  return p + "." + crypto.createHmac("sha256", s).update(p).digest("base64url");
};
const unsign = tok => {
  try {
    const s = env("APP_SECRET"); if (!s || typeof tok !== "string") return null;
    const [p, g] = tok.split("."); if (!p || !g) return null;
    const e = Buffer.from(crypto.createHmac("sha256", s).update(p).digest("base64url")), b = Buffer.from(g);
    if (e.length !== b.length || !crypto.timingSafeEqual(e, b)) return null;
    return JSON.parse(Buffer.from(p, "base64url").toString());
  } catch (e) { return null; }
};
const otpRequired = () => env("OTP_REQUIRED").toLowerCase() === "true";
const otpTokenOk = (tok, phone) => { const v = unsign(tok); return !!(v && v.k === "otp" && v.p === phone && v.e > Date.now()); };

/* ---------- helpers ---------- */
function normItems(list) {
  if (!Array.isArray(list) || !list.length || list.length > 30) return null;
  const out = [], prods = catalog.productMap();
  for (const it of list) {
    const pid = it && it.id, p = typeof pid === "string" ? prods[pid] : null, qty = Number(it && it.qty);
    if (!p || !Number.isInteger(qty) || qty < 1 || qty > 100) return null;
    out.push({ id: it.id, name: p.name, price: p.price, qty, opt: String(it.opt || "").slice(0, 60) });
  }
  return out;
}
const calc = (items, pay) => {
  const st = catalog.settings(), sub = items.reduce((a, i) => a + i.price * i.qty, 0), ship = sub >= st.freeShipMin ? 0 : st.shipFee, cod = pay === "COD" ? st.codFee : 0;
  return { sub, ship, cod, total: sub + ship + cod };
};
/* "Sold out" check. Used BEFORE a customer pays. A customer who has already paid is never turned away: the owner gets a note instead. */
const optNumOf = o => { const m = /^(?:Colour|Design) (\d+)/.exec(String(o || "")); return m ? Number(m[1]) : 0; };
function stockProblem(items) {
  const prods = catalog.productMap(), want = {};
  for (const i of items) {
    const p = prods[i.id]; if (!p) return "Sorry, one of the products is no longer available. Please remove it from your cart.";
    const m = /^(?:Colour|Design) (\d+)/.exec(String(i.opt || "")), n = m ? Number(m[1]) : 0;
    if (p.deleted || p.hidden) return `Sorry, ${p.name} is no longer available. Please remove it from your cart.`;
    if (p.soldOut) return `Sorry, ${p.name} is sold out. Please remove it from your cart.`;
    if (n && p.soldOptions.includes(n)) return `Sorry, ${p.name} (${i.opt}) is sold out. Please remove it from your cart.`;
    if (n) want[i.id + "|" + n] = (want[i.id + "|" + n] || 0) + i.qty;
  }
  for (const k of Object.keys(want)) {   // owner counted the pieces: nobody can order more than what is left
    const [id, n] = k.split("|"), left = prods[id].stock && prods[id].stock[Number(n) - 1];
    if (Number.isInteger(left) && want[k] > left) { const p = prods[id]; return `Sorry, only ${left} left of ${p.name} (${p.type} ${n}). Please lower the quantity in your cart.`; }
  }
  return "";
}
function cleanCustomer(o) {
  const c = {
    name: String(o.name || "").trim().slice(0, 80), phone: String(o.phone || "").trim(),
    email: String(o.email || "").trim().toLowerCase().slice(0, 120), address: String(o.address || "").trim().slice(0, 300),
    city: String(o.city || "").trim().slice(0, 60), pin: String(o.pin || "").trim()
  };
  if (c.name.length < 2 || !/^[6-9]\d{9}$/.test(c.phone) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email) ||
      c.address.length < 8 || c.city.length < 2 || !/^\d{6}$/.test(c.pin)) return null;
  return c;
}
const siteOf = event => env("SITE_URL") || ("https://" + ((event.headers && (event.headers["x-forwarded-host"] || event.headers.host)) || "localhost"));
const baseOf = event => siteOf(event).replace(/\/$/, "") + (env("API_PATH") || "/api");
const rzAuth = () => "Basic " + Buffer.from(env("RAZORPAY_KEY_ID") + ":" + env("RAZORPAY_KEY_SECRET")).toString("base64");

/* ---------- Delhivery ---------- */
const dlHost = () => env("DELHIVERY_ENV").toLowerCase() === "live" ? "https://track.delhivery.com" : "https://staging-express.delhivery.com";
async function pinInfo(pin) {
  const tok = env("DELHIVERY_TOKEN"); if (!tok) return { unknown: true };
  try {
    const r = await fetch(`${dlHost()}/c/api/pin-codes/json/?filter_codes=${encodeURIComponent(pin)}`, { headers: { Authorization: "Token " + tok, Accept: "application/json" }, signal: timeout(8000) });
    if (!r.ok) return { unknown: true };
    const d = await r.json();
    const pc = d && d.delivery_codes && d.delivery_codes[0] && d.delivery_codes[0].postal_code;
    if (!pc) return { serviceable: false };
    return { serviceable: true, cod: pc.cod === "Y", prepaid: pc.pre_paid === "Y" };
  } catch (e) { return { unknown: true }; }
}
async function createShipment(d) {
  const tok = env("DELHIVERY_TOKEN"), pickup = env("DELHIVERY_PICKUP_NAME");
  if (!tok || !pickup) return { ok: false, error: "Delhivery is not set up yet (DELHIVERY_TOKEN or DELHIVERY_PICKUP_NAME is missing in Netlify)." };
  const qty = d.it.reduce((a, i) => a + i[2], 0), grams = Math.max(100, qty * (Number(env("ITEM_WEIGHT_GRAMS")) || 100));
  const weight = env("DELHIVERY_WEIGHT_UNIT").toLowerCase() === "kg" ? grams / 1000 : grams;   // default grams; set DELHIVERY_WEIGHT_UNIT=kg if Delhivery One shows the parcel as 150 kg instead of 150 g
  const sh = {
    name: d.n, add: d.ad, pin: d.pin, city: d.c, country: "India", phone: d.ph, order: d.id,
    payment_mode: d.py === "COD" ? "COD" : "Prepaid", cod_amount: d.py === "COD" ? d.tot : 0, total_amount: d.tot,
    products_desc: d.it.map(i => `${i[0]} ${i[1]} x${i[2]}`).join("; ").slice(0, 200), quantity: qty, weight,
    seller_name: BRAND, shipping_mode: "Surface"
  };
  try {
    const r = await fetch(dlHost() + "/api/cmu/create.json", {
      method: "POST", signal: timeout(15000),
      headers: { Authorization: "Token " + tok, Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ format: "json", data: JSON.stringify({ shipments: [sh], pickup_location: { name: pickup } }) }).toString()
    });
    const text = await r.text(); let j = {}; try { j = JSON.parse(text); } catch (e) {}
    const pk = j.packages && j.packages[0];
    if (r.ok && j.success !== false && pk && pk.waybill && String(pk.status || "Success").toLowerCase() !== "fail") return { ok: true, awb: String(pk.waybill) };
    const why = (pk && pk.remarks && [].concat(pk.remarks).join(" ")) || j.rmk || j.error || text.slice(0, 300) || ("HTTP " + r.status);
    return { ok: false, error: String(why) };
  } catch (e) { return { ok: false, error: "Could not reach Delhivery: " + e.message }; }
}

/* ---------- email (Resend) ---------- */
async function sendMail({ to, subject, html, replyTo, attachments }) {
  const key = env("RESEND_API_KEY"), from = env("EMAIL_FROM");
  const list = [].concat(to).filter(Boolean);
  if (!key || !from || !list.length) return false;
  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST", signal: timeout(10000),
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: list, subject, html, ...(replyTo ? { reply_to: replyTo } : {}), ...(attachments && attachments.length ? { attachments } : {}) })
    });
    if (!r.ok) { let t = ""; try { t = (await r.text()).slice(0, 300); } catch (e) {} console.error("Resend refused an email:", r.status, t); }
    return r.ok;
  } catch (e) { console.error("Email could not be sent:", e.message); return false; }
}
const ownerEmails = () => env("OWNER_EMAIL").split(",").map(s => s.trim()).filter(Boolean);
const wrap = inner => `<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:auto;color:#2b1a24;line-height:1.5"><div style="background:#47112f;color:#fbf1ec;padding:18px 22px;font-size:20px;letter-spacing:1px">${BRAND}</div><div style="padding:22px;border:1px solid #ecd9d2;border-top:0">${inner}</div></div>`;
const rowsHtml = items => items.map(i => `<tr><td style="padding:6px 0;border-bottom:1px solid #f0e4df">${esc(i.name)}<br><span style="color:#85606f;font-size:13px">${esc(i.opt)}</span></td><td style="padding:6px 8px;border-bottom:1px solid #f0e4df;text-align:center">x${i.qty}</td><td style="padding:6px 0;border-bottom:1px solid #f0e4df;text-align:right">${R(i.price * i.qty)}</td></tr>`).join("");
const totalsHtml = t => `<table style="width:100%;margin-top:10px;font-size:14px"><tr><td>Subtotal</td><td style="text-align:right">${R(t.sub)}</td></tr><tr><td>Delivery</td><td style="text-align:right">${t.ship ? R(t.ship) : "Free"}</td></tr>${t.cod ? `<tr><td>Cash on delivery charge</td><td style="text-align:right">${R(t.cod)}</td></tr>` : ""}<tr><td style="padding-top:6px"><b>Total</b></td><td style="text-align:right;padding-top:6px"><b>${R(t.total)}</b></td></tr></table>`;

function customerMail(rec) {
  const paid = rec.pay === "Online";
  return wrap(`<p>Hi ${esc(rec.c.name)},</p><p>Thank you for your order with ${BRAND}. We have received it${paid ? " and your payment" : ""}.</p>
  <p><b>Order ${esc(rec.id)}</b></p><table style="width:100%;font-size:14px;border-collapse:collapse">${rowsHtml(rec.items)}</table>${totalsHtml(rec.t)}
  <p style="margin-top:16px"><b>Payment:</b> ${paid ? "Paid online (ref " + esc(rec.payId) + ")" : "Cash on Delivery. Please keep " + R(rec.t.total) + " ready."}</p>
  <p><b>Delivery address:</b><br>${esc(rec.c.name)}, ${esc(rec.c.phone)}<br>${esc(rec.c.address)}, ${esc(rec.c.city)} ${esc(rec.c.pin)}</p>
  <p>Orders are usually delivered within 5\u20138 working days. We will email you the tracking details as soon as your parcel is shipped.</p>
  <p style="font-size:13px;color:#85606f">Questions? Reply to this email or WhatsApp us on +${esc(env("WHATSAPP_NUMBER") || "919819196619")}. Exchanges are only for defective, damaged or incorrect products, with a 360\u00B0 unboxing video shared within 24 hours of delivery.</p>`);
}
const welcomeMail = site => wrap(`<p>Hi,</p><p>Thank you for joining the ${BRAND} list. We will email you about new hijabs, restocks and offers. No spam, only the good stuff.</p>
  <p style="margin:22px 0"><a href="${esc(site)}" style="background:#47112f;color:#fff;padding:12px 22px;border-radius:999px;text-decoration:none">Visit the shop</a></p>
  <p style="font-size:13px;color:#85606f">Questions? Reply to this email or WhatsApp us on +${esc(env("WHATSAPP_NUMBER") || "919819196619")}. If you did not subscribe, or you want to leave the list, just reply with the word "unsubscribe".</p>`);
function ownerMail(rec, link, pinNote) {
  return wrap(`<p><b>New order ${esc(rec.id)}</b> \u2013 ${rec.pay === "Online" ? "PAID ONLINE (ref " + esc(rec.payId) + ")" : "CASH ON DELIVERY (collect " + R(rec.t.total) + ")"}</p>
  <table style="width:100%;font-size:14px;border-collapse:collapse">${rowsHtml(rec.items)}</table>${totalsHtml(rec.t)}
  <p style="margin-top:16px"><b>Customer</b><br>${esc(rec.c.name)}<br>Phone: ${esc(rec.c.phone)}<br>Email: ${esc(rec.c.email)}<br>${esc(rec.c.address)}, ${esc(rec.c.city)} ${esc(rec.c.pin)}</p>
  ${pinNote ? `<p style="color:#a44f6b"><b>${esc(pinNote)}</b></p>` : ""}
  ${link ? `<p style="margin:22px 0"><a href="${link}" style="background:#47112f;color:#fff;padding:12px 22px;border-radius:999px;text-decoration:none">Create Delhivery shipment</a></p><p style="font-size:12px;color:#85606f">Do not forward this email: anyone with the button can create a shipment.</p>` : `<p style="color:#85606f">Delhivery is not connected yet, so create the shipment manually.</p>`}`);
}
const shippedMail = (d, awb) => wrap(`<p>Hi ${esc(d.n)},</p><p>Good news! Your order <b>${esc(d.id)}</b> has been shipped with Delhivery.</p><p><b>Tracking number (AWB):</b> ${esc(awb)}</p>
  <p><a href="https://www.delhivery.com/track-v2/package/${encodeURIComponent(awb)}" style="background:#47112f;color:#fff;padding:12px 22px;border-radius:999px;text-decoration:none">Track your parcel</a></p>
  ${d.py === "COD" ? `<p>Please keep ${R(d.tot)} ready for Cash on Delivery.</p>` : ""}<p style="font-size:13px;color:#85606f">Thank you for shopping with ${BRAND}.</p>`);

/* ---------- OTP (MSG91) ---------- */
const lastSend = {};   // tiny cool-down so one number cannot be spammed (per warm server instance)
async function otpSend(phone) {
  if (!/^[6-9]\d{9}$/.test(phone)) return { ok: false, error: "Enter a valid 10-digit mobile number." };
  if (!env("MSG91_AUTHKEY") || !env("MSG91_TEMPLATE_ID")) return { ok: false, error: "OTP is not configured yet." };
  if (Date.now() - (lastSend[phone] || 0) < 30000) return { ok: false, error: "Please wait 30 seconds before asking for another OTP." };
  lastSend[phone] = Date.now();
  try {
    const r = await fetch(`https://control.msg91.com/api/v5/otp?template_id=${encodeURIComponent(env("MSG91_TEMPLATE_ID"))}&mobile=91${phone}&otp_expiry=10&otp_length=6`,
      { method: "POST", signal: timeout(10000), headers: { authkey: env("MSG91_AUTHKEY"), "Content-Type": "application/json", Accept: "application/json" }, body: "{}" });
    const j = await r.json().catch(() => ({}));
    return j.type === "success" ? { ok: true } : { ok: false, error: "Could not send OTP. Please try again." };
  } catch (e) { return { ok: false, error: "Could not send OTP. Please try again." }; }
}
async function otpVerify(phone, code) {
  if (!/^[6-9]\d{9}$/.test(phone) || !/^\d{4,8}$/.test(String(code || ""))) return { ok: false };
  try {
    const r = await fetch(`https://control.msg91.com/api/v5/otp/verify?mobile=91${phone}&otp=${encodeURIComponent(code)}`,
      { signal: timeout(10000), headers: { authkey: env("MSG91_AUTHKEY"), Accept: "application/json" } });
    const j = await r.json().catch(() => ({}));
    if (j.type !== "success") return { ok: false };
    return { ok: true, token: sign({ k: "otp", p: phone, e: Date.now() + 30 * 60 * 1000 }) };
  } catch (e) { return { ok: false }; }
}

/* ---------- the shipment page the client opens from the email ---------- */
const shell = (title, inner) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><meta name="robots" content="noindex"></head><body style="font-family:Arial,sans-serif;background:#fbf1ec;color:#2b1a24;margin:0;padding:20px"><div style="max-width:560px;margin:auto;background:#fff;border-radius:14px;padding:22px"><h2 style="margin-top:0;color:#47112f">${BRAND}</h2>${inner}</div></body></html>`;
function shipPage(d, tok) {
  return shell("Create shipment", `<h3>Order ${esc(d.id)}</h3><p>${esc(d.n)}, ${esc(d.ph)}<br>${esc(d.ad)}, ${esc(d.c)} ${esc(d.pin)}</p>
  <p>${d.it.map(i => `${esc(i[0])} (${esc(i[1])}) x${i[2]}`).join("<br>")}</p>
  <p><b>${d.py === "COD" ? "Cash on Delivery: collect " + R(d.tot) : "Prepaid: already paid " + R(d.tot)}</b></p>
  <form method="POST" action=""><input type="hidden" name="t" value="${esc(tok)}"><button style="background:#47112f;color:#fff;border:0;border-radius:999px;padding:14px 26px;font-size:16px;cursor:pointer">Create Delhivery shipment</button></form>
  <p style="font-size:13px;color:#85606f">Click only once. The customer will be emailed the tracking number.</p>`);
}

/* ---------- main ---------- */
/* save the order, email both sides. Used by /order (browser) and /razorpay/webhook; safe to call twice for the same order. */
async function finishOrder(event, rec, pinNote) {
  const dup = savedOrder(rec.id);
  if (dup || inflight.has(rec.id)) return { dup: true, emailed: !!(dup && dup.emailed), ownerEmailed: true };
  inflight.add(rec.id);
  try {
    const { c, items, t, pay, payId } = rec;
    const stk = items.map(i => [i.id, optNumOf(i.opt), i.qty]).filter(x => x[1] > 0);
    const shortage = catalog.takeStock(stk);   // pieces go down; at 0 the shop shows SOLD OUT by itself
    if (shortage.length) pinNote = (pinNote ? pinNote + " " : "") + "Stock note: " + shortage.join("; ") + ". Please contact the customer.";
    let link = "";
    if (env("APP_SECRET") && env("DELHIVERY_TOKEN")) {
      const tok = sign({ k: "ship", t: Date.now(), id: rec.id, n: c.name, ph: c.phone, em: c.email, ad: c.address, c: c.city, pin: c.pin, py: pay, tot: t.total, it: items.map(i => [i.name, i.opt, i.qty, i.price]) });
      link = baseOf(event) + "/ship?t=" + encodeURIComponent(tok);
    }
    const [mOwner, mCust] = await Promise.all([
      sendMail({ to: ownerEmails(), subject: `New order ${rec.id} - ${pay === "Online" ? "PAID" : "COD"} - ${R(t.total)}`, html: ownerMail(rec, link, pinNote || ""), replyTo: c.email }),
      sendMail({ to: c.email, subject: `Order ${rec.id} confirmed - ${BRAND}`, html: customerMail(rec), replyTo: ownerEmails()[0] })
    ]);
    if (store) store.add("orders", { id: rec.id, name: c.name, phone: c.phone, email: c.email, address: c.address + ", " + c.city + " " + c.pin,
      items: items.map(i => `${i.name} (${i.opt}) x${i.qty} = ${R(i.price * i.qty)}`).join(" | "), total: t.total, payment: pay === "Online" ? "PAID ONLINE " + payId : "Cash on Delivery", emailed: !!mCust, stk,
      ship: { n: c.name, ph: c.phone, em: c.email, ad: c.address, c: c.city, pin: c.pin, py: pay, tot: t.total, it: items.map(i => [i.name, i.opt, i.qty, i.price]) } });
    return { emailed: !!mCust, ownerEmailed: !!mOwner };
  } finally { inflight.delete(rec.id); }
}

exports.handler = async (event) => {
  const route = event.path.replace(/^.*\/api/, "").replace(/\/+$/, "") || "/";
  const method = event.httpMethod, q = event.queryStringParameters || {};

  // read-only routes
  if (method === "GET") {
    if (route === "/catalog") return json(200, { ok: true, ...catalog.publicView() });
    if (route === "/config") return json(200, { ok: true, otp: otpRequired(), online: env("ONLINE_PAY").toLowerCase() === "true" && !!env("RAZORPAY_KEY_ID") && !!env("RAZORPAY_KEY_SECRET") });
    if (route === "/delhivery/pincode") {
      const pin = String(q.pin || "");
      if (!/^\d{6}$/.test(pin)) return json(400, { ok: false });
      return json(200, { ok: true, ...(await pinInfo(pin)) });
    }
    if (route === "/ship") {
      const d = unsign(q.t);
      if (!d || d.k !== "ship" || Date.now() - d.t > 60 * 864e5) return page(400, shell("Link problem", "<p>This link is invalid or too old.</p>"));
      return page(200, shipPage(d, q.t));
    }
    return json(404, { ok: false });
  }
  if (method !== "POST") return json(405, { ok: false });

  // the shipment button
  if (route === "/ship") {
    let raw = event.body || ""; if (event.isBase64Encoded) raw = Buffer.from(raw, "base64").toString();
    const tok = new URLSearchParams(raw).get("t"), d = unsign(tok);
    if (!d || d.k !== "ship" || Date.now() - d.t > 60 * 864e5) return page(400, shell("Link problem", "<p>This link is invalid or too old.</p>"));
    const r = await createShipment(d);
    if (!r.ok) return page(200, shell("Shipment problem", `<h3>Shipment was NOT created</h3><p style="color:#a44f6b">${esc(r.error)}</p><p>Fix the problem above (or create it manually in Delhivery) and use the email button again.</p>`));
    const mailed = await sendMail({ to: d.em, subject: `Your order ${d.id} has been shipped`, html: shippedMail(d, r.awb), replyTo: ownerEmails()[0] });
    return page(200, shell("Shipment created", `<h3>\u2705 Shipment created</h3><p>Order <b>${esc(d.id)}</b><br>Tracking number (AWB): <b>${esc(r.awb)}</b></p>
      <p><a href="https://www.delhivery.com/track-v2/package/${encodeURIComponent(r.awb)}">Track on Delhivery</a></p>
      <p>${mailed ? "The customer has been emailed the tracking number." : "The tracking email could not be sent. Please send the AWB to the customer."}</p>
      <p style="font-size:13px;color:#85606f">Next: print the label and schedule the pickup in your Delhivery dashboard.</p>`));
  }

  let body = {};
  try { body = JSON.parse(event.body || "{}"); } catch (e) { return json(400, { ok: false }); }
  const KEY_ID = env("RAZORPAY_KEY_ID"), KEY_SECRET = env("RAZORPAY_KEY_SECRET");

  /* OTP */
  if (route === "/otp/send") {
    if (tooMany("otp-ip:" + (ipOf(event) || "all"), ipOf(event) ? 10 : 60, 6e5) || tooMany("otp-ph:" + String(body.phone || ""), 5, 36e5)) return TOO_MANY();
    return json(200, await otpSend(String(body.phone || "")));
  }
  if (route === "/otp/verify") {
    if (tooMany("otpv-ph:" + String(body.phone || ""), 10, 6e5)) return TOO_MANY();
    return json(200, await otpVerify(String(body.phone || ""), body.code));
  }

  /* start an online payment */
  if (route === "/razorpay/order") {
    if (env("ONLINE_PAY").toLowerCase() !== "true") return json(403, { ok: false, error: "Online payment is not switched on yet." });
    if (!KEY_ID || !KEY_SECRET) return json(500, { ok: false, error: "Payment keys not set" });
    const o = body.order || {}, items = normItems(o.items), c = cleanCustomer(o);
    if (!items || !c) return json(400, { ok: false, error: "Please check your details and try again." });
    if (otpRequired() && !otpTokenOk(body.token, c.phone)) return json(403, { ok: false, error: "Please verify your mobile number with OTP first." });
    const sp0 = stockProblem(items); if (sp0) return json(200, { ok: false, error: sp0 });
    if ((ipOf(event) && tooMany("pay-ip:" + ipOf(event), 20, 6e5)) || tooMany("pay-ph:" + c.phone, 8, 36e5)) return TOO_MANY();
    const pi = await pinInfo(c.pin);
    if (pi.serviceable === false || pi.prepaid === false) return json(200, { ok: false, error: "Sorry, we cannot deliver to this pincode yet." });
    const t = calc(items, "Online");
    const res = await fetch("https://api.razorpay.com/v1/orders", {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: rzAuth() },
      body: JSON.stringify({ amount: t.total * 100, currency: "INR", receipt: String(o.id || "").slice(0, 40),
        notes: { order: String(o.id || "").slice(0, 40), customer: c.name.slice(0, 100), phone: c.phone, email: c.email,
          items: items.map(i => `${i.name} (${i.opt}) x${i.qty}`).join("; ").slice(0, 250), address: `${c.address}, ${c.city} ${c.pin}`.slice(0, 250) } })
    });
    let data = {}; try { data = await res.json(); } catch (e) {}
    if (!res.ok || !data.id) {
      const why = String((data.error && (data.error.description || data.error.code)) || ("HTTP " + res.status)).replace(/[^\w .,:'()-]/g, "").slice(0, 120);
      console.error("Razorpay order failed:", res.status, why);
      return json(502, { ok: false, error: "Could not start payment (" + why + "). Please try again or choose Cash on Delivery." });
    }
    if (store) store.add("payments_pending", { rzp: data.id, id: String(o.id), name: c.name, phone: c.phone, email: c.email, total: t.total, rec: { c, items, t } });
    return json(200, { ok: true, key: KEY_ID, order_id: data.id, amount: data.amount });
  }

  if (route === "/razorpay/verify") {
    if (!KEY_SECRET) return json(500, { ok: false });
    const { razorpay_order_id: oid, razorpay_payment_id: pid, razorpay_signature: sig } = body;
    if (!oid || !pid || !sig) return json(400, { ok: false });
    const expected = crypto.createHmac("sha256", KEY_SECRET).update(oid + "|" + pid).digest("hex");
    const a = Buffer.from(expected), b = Buffer.from(String(sig));
    return json(200, { ok: a.length === b.length && crypto.timingSafeEqual(a, b) });
  }

  /* Razorpay tells us directly when a payment is captured, so a paid order is saved even if the customer closed the page */
  if (route === "/razorpay/webhook") {
    const secret = env("RAZORPAY_WEBHOOK_SECRET");
    if (!secret) return json(503, { ok: false, error: "Webhook secret is not set." });
    const rawBody = event.isBase64Encoded ? Buffer.from(event.body || "", "base64").toString() : (event.body || "");
    const sigH = String((event.headers || {})["x-razorpay-signature"] || "");
    const expSig = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
    if (expSig.length !== sigH.length || !crypto.timingSafeEqual(Buffer.from(expSig), Buffer.from(sigH))) return json(400, { ok: false });
    if (body.event !== "payment.captured" && body.event !== "order.paid") return json(200, { ok: true, ignored: true });
    const pe = (((body.payload || {}).payment || {}).entity) || {}, n = pe.notes || {};
    const rzp = String(pe.order_id || ""), payId = String(pe.id || "");
    if (!rzp || !payId) return json(200, { ok: true, ignored: true });
    const pend = store ? store.list("payments_pending").find(r => r.rzp === rzp) : null;
    if (!pend || !pend.rec || pe.amount !== pend.rec.t.total * 100) {
      const seen = store && store.list("orders_unverified").some(r => String(r.payment || "").includes(payId));
      if (!seen) {
        const d = { order: String(n.order || (pend && pend.id) || ""), name: n.customer, phone: n.phone, email: n.email, address: n.address, items: n.items, total: "Rs " + (Number(pe.amount) / 100),
          payment: "PAID ONLINE " + payId, verified: pend ? "WEBHOOK: amount does not match" : "WEBHOOK: no matching order found" };
        if (store) store.add("orders_unverified", d);
        await sendMail({ to: ownerEmails(), subject: `PAID ONLINE, please check order ${d.order}`, html: wrap(`<p><b>A payment was received but the order could not be matched. Please check Razorpay and the customer details.</b></p><table style="font-size:14px">${Object.entries(d).map(([k, v]) => `<tr><td style="padding:3px 10px 3px 0;color:#85606f">${esc(k)}</td><td>${esc(v)}</td></tr>`).join("")}</table>`) });
      }
      return json(200, { ok: true });
    }
    await finishOrder(event, { id: pend.id, c: pend.rec.c, items: pend.rec.items, t: pend.rec.t, pay: "Online", payId }, "");
    return json(200, { ok: true });
  }

  /* place the order: verify everything, record it, email both sides */
  if (route === "/order") {
    const o = body.order || {}, items = normItems(o.items), c = cleanCustomer(o), pay = o.payment === "Online" ? "Online" : "COD";
    if (!items || !c || !/^[A-Za-z0-9-]{4,24}$/.test(String(o.id || ""))) return json(400, { ok: false, error: "Please check your details and try again." });
    if (otpRequired() && !otpTokenOk(body.token, c.phone)) return json(403, { ok: false, error: "Please verify your mobile number with OTP first." });
    if (pay === "Online" && env("ONLINE_PAY").toLowerCase() !== "true") return json(400, { ok: false, error: "Online payment is not switched on yet. Please choose Cash on Delivery." });
    const t = calc(items, pay); let payId = "", pinNote = "";
    const sp = stockProblem(items);
    if (sp && pay === "COD") return json(200, { ok: false, error: sp });
    if (pay === "COD" && ((ipOf(event) && tooMany("cod-ip:" + ipOf(event), 15, 6e5)) || tooMany("cod-ph:" + c.phone, 6, 36e5))) return TOO_MANY();
    let orderId = o.id;
    const clash = savedOrder(o.id);
    if (clash && clash.phone !== c.phone) {   // a different customer already has this order number: never drop an order silently
      if (pay === "COD") return json(409, { ok: false, error: "Something went wrong. Please tap Place order again." });
      orderId = o.id + "-" + crypto.randomBytes(2).toString("hex");
    }
    const pi = await pinInfo(c.pin);
    if (pay === "COD") {
      if (pi.serviceable === false) return json(200, { ok: false, error: "Sorry, we cannot deliver to this pincode yet." });
      if (pi.cod === false) return json(200, { ok: false, error: "Cash on Delivery is not available for this pincode. Please pay online." });
    } else {
      const p = body.payment || {};
      if (!KEY_SECRET || !p.razorpay_order_id || !p.razorpay_payment_id || !p.razorpay_signature) return json(400, { ok: false, error: "Payment could not be confirmed." });
      const exp = Buffer.from(crypto.createHmac("sha256", KEY_SECRET).update(p.razorpay_order_id + "|" + p.razorpay_payment_id).digest("hex")), got = Buffer.from(String(p.razorpay_signature));
      if (exp.length !== got.length || !crypto.timingSafeEqual(exp, got)) return json(400, { ok: false, error: "Payment could not be confirmed." });
      try {   // the paid amount and order id must match this cart
        const rr = await fetch("https://api.razorpay.com/v1/orders/" + encodeURIComponent(p.razorpay_order_id), { headers: { Authorization: rzAuth() }, signal: timeout(10000) });
        const rd = await rr.json();
        if (!rr.ok || rd.amount !== t.total * 100 || String(rd.receipt) !== String(o.id)) return json(400, { ok: false, error: "Payment amount does not match this order." });
      } catch (e) { return json(502, { ok: false, error: "Could not confirm the payment. Please WhatsApp us with order " + o.id + "." }); }
      payId = p.razorpay_payment_id;
      if (pi.serviceable === false) pinNote = "Delhivery says this pincode is NOT serviceable. The customer has already paid, so please check this order.";
      if (sp) pinNote = (pinNote ? pinNote + " " : "") + "Stock note: " + sp.replace(/^Sorry, /, "").replace(/ Please remove it from your cart\./, "") + " The customer had already paid, so please contact them.";
    }
    if (pay === "COD") { const sp2 = stockProblem(items); if (sp2) return json(200, { ok: false, error: sp2 }); }   // last look, right before the pieces are taken
    const rec = { id: orderId, c, items, t, pay, payId };
    const f = await finishOrder(event, rec, pinNote);
    return json(200, { ok: true, id: rec.id, emailed: !!f.emailed, ownerEmailed: !!f.ownerEmailed });
  }

  /* newsletter, leaving-visitor leads, and the "unverified order" backup */
  if (["/subscribe", "/lead", "/form"].includes(route) && tooMany("misc:" + route + ":" + (ipOf(event) || "all"), ipOf(event) ? 20 : 60, 6e5)) return TOO_MANY();
  if (route === "/subscribe") {
    const email = String(body.email || "").trim().toLowerCase().slice(0, 120);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(400, { ok: false });
    const isNew = !(store && store.list("subscribers").some(x => x.email === email));   // welcome mail goes once per address, so nobody can be spammed
    if (store) store.add("subscribers", { email });
    if (isNew) await sendMail({ to: email, subject: `Welcome to ${BRAND}`, replyTo: ownerEmails()[0], html: welcomeMail(siteOf(event)) });
    return json(200, { ok: true });
  }
  if (route === "/lead") {
    const phone = String(body.phone || "").trim();
    if (!/^[6-9]\d{9}$/.test(phone)) return json(400, { ok: false });
    if (store) store.add("leads", { phone, cart: Array.isArray(body.cart) ? JSON.stringify(body.cart).slice(0, 500) : String(body.cart || "").slice(0, 500) });
    return json(200, { ok: true });
  }
  if (route === "/form") {   // browser backup: only used when /order itself failed
    if (body.form !== "orders") return json(400, { ok: false });
    const d = {}; for (const [k, v] of Object.entries(body.data || {})) d[String(k).slice(0, 30)] = String(v).slice(0, 600);
    if (store) store.add("orders_unverified", d);
    await sendMail({ to: ownerEmails(), subject: `ORDER (unverified, please check) ${d.order || ""}`,
      html: wrap(`<p><b>An order was received but could not be fully checked by the server.</b></p><table style="font-size:14px">${Object.entries(d).map(([k, v]) => `<tr><td style="padding:3px 10px 3px 0;color:#85606f">${esc(k)}</td><td>${esc(v)}</td></tr>`).join("")}</table>`) });
    return json(200, { ok: true });
  }
  return json(404, { ok: false });
};

/* used by /admin: a fresh signed "Create Delhivery shipment" link for a saved order (null if Delhivery is not set up or the order is old) */
exports.sendMail = sendMail;
exports.ownerEmails = ownerEmails;
exports.shipLink = (event, order) => {
  if (!order || !order.ship || !env("APP_SECRET") || !env("DELHIVERY_TOKEN")) return null;
  const tok = sign({ k: "ship", t: Date.now(), id: order.id, ...order.ship });
  return baseOf(event) + "/ship?t=" + encodeURIComponent(tok);
};
