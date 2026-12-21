// Netlify function: Razorpay order + payment verification.
// SECRETS live only in Netlify > Site configuration > Environment variables:
//   RAZORPAY_KEY_ID      (rzp_test_... now, rzp_live_... after Razorpay approves the account)
//   RAZORPAY_KEY_SECRET  (never put this in index.html or GitHub)
const crypto = require("crypto");

// Trusted prices. KEEP THESE THE SAME as the prices in index.html (PRODUCTS) whenever a price changes.
const PRICES = {
  "georgette-shimmer": 279,
  "cotton": 299,
  "chiffon": 349,
  "jersey": 329,
  "malaysian-georgette": 329,
  "pashmina": 599
};
const FREE_SHIP_MIN = 999, SHIP_FEE = 80;   // same as CONFIG in index.html (no COD fee on online payments)

const json = (code, body) => ({ statusCode: code, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return json(405, { ok: false });
  const route = event.path.replace(/^.*\/api/, "");
  let body = {};
  try { body = JSON.parse(event.body || "{}"); } catch (e) { return json(400, { ok: false }); }

  const KEY_ID = process.env.RAZORPAY_KEY_ID, KEY_SECRET = process.env.RAZORPAY_KEY_SECRET;

  if (route === "/razorpay/order") {
    if (!KEY_ID || !KEY_SECRET) return json(500, { ok: false, error: "Payment keys not set" });
    const o = body.order || {};
    if (!Array.isArray(o.items) || !o.items.length) return json(400, { ok: false });
    let sub = 0;
    for (const it of o.items) {
      const price = PRICES[it.id], qty = Number(it.qty);
      if (!price || !Number.isInteger(qty) || qty < 1 || qty > 100) return json(400, { ok: false });
      sub += price * qty;
    }
    const total = sub + (sub >= FREE_SHIP_MIN ? 0 : SHIP_FEE);
    const res = await fetch("https://api.razorpay.com/v1/orders", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Basic " + Buffer.from(KEY_ID + ":" + KEY_SECRET).toString("base64") },
      body: JSON.stringify({ amount: total * 100, currency: "INR", receipt: String(o.id || "").slice(0, 40),
        notes: {
          order: String(o.id || "").slice(0, 40),
          customer: String(o.name || "").slice(0, 100),
          phone: String(o.phone || "").slice(0, 20),
          items: o.items.map(i => `${String(i.name).slice(0, 40)} (${String(i.opt).slice(0, 40)}) x${Number(i.qty)}`).join("; ").slice(0, 250),
          address: `${o.address || ""}, ${o.city || ""} ${o.pin || ""}`.slice(0, 250)
        } })
    });
    const data = await res.json();
    if (!res.ok || !data.id) return json(502, { ok: false });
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

  // Orders, newsletter and leads are recorded by Netlify Forms (see index.html); these just acknowledge.
  if (route === "/order" || route === "/subscribe" || route === "/lead") return json(200, { ok: true });
  // OTP is not connected yet.
  if (route.startsWith("/otp/")) return json(501, { ok: false, error: "OTP not connected yet" });
  return json(404, { ok: false });
};
