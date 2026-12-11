"use strict";
/* اختبار النسخ الاحتياطي (P0-4): VACUUM INTO + integrity_check + تدوير */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");
const { backupAll } = require("../backup");

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "yijeeb-backup-test-"));
const DATA = path.join(TMP, "data");
const DEST = path.join(TMP, "backups");
fs.mkdirSync(DATA, { recursive: true });

function makeDb(name, table, rows) {
  const db = new DatabaseSync(path.join(DATA, name));
  db.exec(`CREATE TABLE ${table} (id INTEGER PRIMARY KEY, value TEXT)`);
  for (const [id, value] of rows) db.prepare(`INSERT INTO ${table} (id, value) VALUES (?, ?)`).run(id, value);
  db.close();
}

test.before(() => {
  makeDb("yijeeb.db", "users", [[1, "alice"], [2, "bob"]]);
  makeDb("agents.db", "kb", [[1, "note"]]);
});

test("نسخة متماسكة لكل قاعدة", () => {
  const out = backupAll({ dataDir: DATA, backupDir: DEST, keep: 2, stamp: 1000 });
  assert.equal(out.ok, true);
  assert.equal(out.results.length, 2);
  for (const r of out.results) {
    assert.equal(r.ok, true);
    assert.ok(fs.existsSync(r.dest));
    assert.ok(r.bytes > 0);
    const db = new DatabaseSync(r.dest, { readOnly: true });
    const check = db.prepare("PRAGMA integrity_check").get();
    assert.equal(check.integrity_check, "ok");
    db.close();
  }
  // محتوى النسخة مطابق
  const copy = new DatabaseSync(path.join(DEST, "yijeeb.1000.bak"), { readOnly: true });
  assert.equal(copy.prepare("SELECT COUNT(*) AS c FROM users").get().c, 2);
  copy.close();
});

test("التدوير يحتفظ بـ keep لكل قاعدة", () => {
  backupAll({ dataDir: DATA, backupDir: DEST, keep: 1, stamp: 2000 });
  const files = fs.readdirSync(DEST).filter((f) => f.endsWith(".bak"));
  assert.equal(files.length, 2); // قاعدتان × نسخة واحدة
  assert.ok(!fs.existsSync(path.join(DEST, "yijeeb.1000.bak")));
});

test("قاعدة مفقودة لا تُفشل الباقي", () => {
  const out = backupAll({ dataDir: path.join(TMP, "empty"), backupDir: path.join(TMP, "b2"), keep: 1, stamp: 1 });
  assert.equal(out.ok, false);
  assert.equal(out.results.length, 0);
});

test.after(() => {
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* */ }
});
