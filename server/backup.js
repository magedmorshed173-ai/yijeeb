"use strict";
/* ============================================================
   نسخ احتياطي متسق لقواعد يجيب (P0-4)
   - VACUUM INTO ينتج نسخة SQLite متماسكة من قاعدة WAL بلا إيقاف الخادم.
   - تحقق من سلامة النسخة (PRAGMA integrity_check) قبل اعتمادها.
   - تدوير النسخ حسب BACKUP_KEEP (الافتراضي 7) لكل قاعدة.
   التشغيل اليدوي:
     DATA_DIR=/data BACKUP_DIR=/data/backups node backup.js
   ============================================================ */
const fs = require("fs");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");

const DBS = ["yijeeb.db", "agents.db"];

function quoteIdent(p) {
  return p.replace(/'/g, "''");
}

function backupDatabase(src, dest) {
  if (!fs.existsSync(src)) return { ok: false, error: "source missing", src };
  const db = new DatabaseSync(src, { readOnly: true });
  try {
    db.exec(`VACUUM INTO '${quoteIdent(dest)}'`);
  } finally {
    try { db.close(); } catch { /* أُغلق */ }
  }
  // تحقق مستقل: النسخة تفتح وسليمة
  const check = new DatabaseSync(dest, { readOnly: true });
  try {
    const r = check.prepare("PRAGMA integrity_check").get();
    if (!r || r.integrity_check !== "ok") {
      try { fs.unlinkSync(dest); } catch { /* */ }
      return { ok: false, error: "integrity check failed: " + (r && r.integrity_check), src, dest };
    }
  } finally {
    try { check.close(); } catch { /* أُغلق */ }
  }
  return { ok: true, src, dest, bytes: fs.statSync(dest).size };
}

function rotate(backupDir, base, keep) {
  // الملفات: <base>.<timestamp>.bak — نحتفظ بأحدث `keep`
  const files = fs.readdirSync(backupDir)
    .filter((f) => f.startsWith(base + ".") && f.endsWith(".bak"))
    .map((f) => ({ f, m: fs.statSync(path.join(backupDir, f)).mtimeMs }))
    .sort((a, b) => b.m - a.m);
  for (const old of files.slice(Math.max(1, keep))) {
    try { fs.unlinkSync(path.join(backupDir, old.f)); } catch { /* */ }
  }
}

function backupAll({ dataDir, backupDir, keep = 7, stamp = Date.now() }) {
  if (!dataDir || !backupDir) throw new Error("dataDir and backupDir are required");
  fs.mkdirSync(backupDir, { recursive: true });
  const results = [];
  for (const name of DBS) {
    const src = path.join(dataDir, name);
    if (!fs.existsSync(src)) continue;
    const base = name.replace(/\.db$/, "");
    const dest = path.join(backupDir, `${base}.${stamp}.bak`);
    const r = backupDatabase(src, dest);
    if (r.ok) rotate(backupDir, base, keep);
    results.push(r);
  }
  const ok = results.length > 0 && results.every((r) => r.ok);
  return { ok, at: new Date(stamp).toISOString(), backupDir, results };
}

module.exports = { backupAll, backupDatabase, DBS };

if (require.main === module) {
  try {
    const out = backupAll({
      dataDir: process.env.DATA_DIR || path.join(__dirname, "..", "data"),
      backupDir: process.env.BACKUP_DIR || path.join(process.env.DATA_DIR || path.join(__dirname, "..", "data"), "backups"),
      keep: Number(process.env.BACKUP_KEEP) || 7,
    });
    console.log(JSON.stringify(out, null, 2));
    process.exit(out.ok ? 0 : 1);
  } catch (e) {
    console.error("[backup] failed:", e.message);
    process.exit(1);
  }
}
