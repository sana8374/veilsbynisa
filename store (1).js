// Saves orders, leads and subscribers as simple text files on the Hostinger server.
// Files live OUTSIDE the website folder (in your hosting home folder) so a redeploy does not delete them.
const fs = require("fs"), path = require("path"), os = require("os");
const KINDS = ["orders", "orders_unverified", "payments_pending", "leads", "subscribers"];
let dir = process.env.DATA_DIR || path.join(os.homedir(), "veils-data");
try { fs.mkdirSync(dir, { recursive: true }); fs.accessSync(dir, fs.constants.W_OK); }
catch (e) { dir = path.join(__dirname, "data"); try { fs.mkdirSync(dir, { recursive: true }); } catch (e2) {} }
exports.dir = dir;
exports.kinds = KINDS;
exports.add = (kind, obj) => {
  if (!KINDS.includes(kind)) return false;
  try { fs.appendFileSync(path.join(dir, kind + ".jsonl"), JSON.stringify({ at: new Date().toISOString(), ...obj }) + "\n"); return true; }
  catch (e) { console.error("store failed:", e.message); return false; }
};
exports.list = kind => {
  if (!KINDS.includes(kind)) return [];
  try { return fs.readFileSync(path.join(dir, kind + ".jsonl"), "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l)).reverse(); }
  catch (e) { return []; }
};
