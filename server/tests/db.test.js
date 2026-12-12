"use strict";
/* اختبار الترقيم المؤشري (P0-5) على قاعدة معزولة */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "yijeeb-db-test-"));
process.env.DATA_DIR = TMP;
const { db, stmts, getHistory } = require("../db");

test.before(() => {
  db.exec("BEGIN");
  try {
    const u = stmts.insertUser.run("pager", "hash", "pk", "ar", Date.now());
    const uid = u.lastInsertRowid;
    const c = stmts.insertConv.run("dm", null, uid, Date.now());
    const cid = c.lastInsertRowid;
    stmts.addMember.run(cid, uid, "owner", Date.now());
    for (let i = 1; i <= 5; i++) {
      stmts.insertMessage.run(cid, uid, "text", "c" + i, "iv" + i, 0, 1000 + i, 1, null);
    }
    db.exec("COMMIT");
  } catch (e) { db.exec("ROLLBACK"); throw e; }
});

test("الصفحة الأولى: أحدث رسالتين + hasMore", () => {
  const p1 = getHistory(1, 2);
  assert.deepEqual(p1.messages.map((m) => m.id), [4, 5]);
  assert.equal(p1.hasMore, true);
});

test("الصفحة الثانية: ما قبل المعرّف 4", () => {
  const p2 = getHistory(1, 2, 4);
  assert.deepEqual(p2.messages.map((m) => m.id), [2, 3]);
  assert.equal(p2.hasMore, true);
});

test("الصفحة الأخيرة: بلا المزيد", () => {
  const p3 = getHistory(1, 2, 2);
  assert.deepEqual(p3.messages.map((m) => m.id), [1]);
  assert.equal(p3.hasMore, false);
});

test("حد غير صالح لا يُرجع شيئًا", () => {
  const p = getHistory(1, 2, 0);
  assert.equal(p.messages.length, 0);
  assert.equal(p.hasMore, false);
});

test.after(() => {
  try { db.close(); } catch { /* */ }
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* */ }
});
