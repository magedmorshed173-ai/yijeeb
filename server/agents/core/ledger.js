"use strict";
/* سجل التدقيق (Audit Ledger) — سلسلة هاش تشفيرية + نقاط ارتكاز موقّعة HMAC.
   كل حدث (سياسة/موافقة/تنفيذ/تحقق) يُكتب هنا بلا استثناء، ويُخزَّن في
   agents.db (node:sqlite) فيبقى عبر إعادة التشغيل — تحسين إنتاجي عن
   نسخة wakil التي كانت داخل الذاكرة. أي عبث لاحق يُكشف بإعادة حساب السلسلة.
   (نفس عقود wakil core/ledger.py مع تخزين دائم) */
const crypto = require("crypto");
const { utcnow } = require("./models");

class AuditLedger {
  constructor(store, anchorKey = null) {
    this.store = store;
    this.ANCHOR_EVERY = 10;
    // مفتاح ارتكاز: من البيئة إن وُجد، وإلا يولَّد مرة ويُحفظ في agents.db
    let key = anchorKey || process.env.AGENTS_ANCHOR_KEY || null;
    if (key) key = Buffer.from(String(key), "hex");
    if (!key || key.length === 0) {
      const saved = store.getMeta("ledger_anchor_key");
      if (saved) key = Buffer.from(saved, "hex");
      else {
        key = crypto.randomBytes(32);
        store.setMeta("ledger_anchor_key", key.toString("hex"));
      }
    }
    this._anchorKey = key;
    // رأس السلسلة يُقرأ من آخر حدث فعلي في القاعدة — تستمر السلسلة عبر إعادة
    // الإقلاع بلا كسر (كان يبدأ من GENESIS ثانيةً فيكسر الفحص — أصلحه الاختبار)
    const head = store.ledgerHead();
    this._prevHash = head ? head.hash : "GENESIS";
  }

  _computeHash(seq, kind, actor, ts, payload, prev) {
    const blob = JSON.stringify({ seq, kind, actor, ts, payload });
    return crypto.createHash("sha256").update(prev + "|" + blob, "utf8").digest("hex");
  }

  append(kind, actor, payload = {}) {
    const seq = this.store.nextLedgerSeq();
    const ts = utcnow();
    const prev = this._prevHash;
    const evHash = this._computeHash(seq, kind, actor, ts, payload, prev);
    this.store.insertLedgerEvent(seq, kind, actor, ts, payload, prev, evHash);
    this._prevHash = evHash;
    if (seq % this.ANCHOR_EVERY === 0) this._sealAnchor(seq, evHash);
    return { seq, kind, actor, ts, payload, prev_hash: prev, hash: evHash };
  }

  _sealAnchor(seq, chainHash) {
    const sig = crypto.createHmac("sha256", this._anchorKey)
      .update(seq + ":" + chainHash, "utf8").digest("hex");
    this.store.insertLedgerAnchor(seq, chainHash, sig);
  }

  verifyIntegrity() {
    const problems = [];
    let prev = "GENESIS";
    for (const ev of this.store.allLedgerEvents()) {
      const recomputed = this._computeHash(ev.seq, ev.kind, ev.actor, ev.ts, ev.payload, prev);
      if (recomputed !== ev.hash) problems.push("حدث #" + ev.seq + ": الهاش لا يطابق المحتوى (احتمال عبث)");
      // prev_hash للحدث الأول يجب أن يساوي GENESIS بالضبط — يكشف عبث ارتكاز البداية
      if (ev.prev_hash !== prev) problems.push("حدث #" + ev.seq + ": انقطاع في السلسلة");
      prev = ev.hash;
    }
    for (const anchor of this.store.allLedgerAnchors()) {
      const expect = crypto.createHmac("sha256", this._anchorKey)
        .update(anchor.seq + ":" + anchor.chain_hash, "utf8").digest("hex");
      if (expect !== anchor.signature) problems.push("نقطة ارتكاز #" + anchor.seq + ": التوقيع غير صالح");
    }
    return { ok: problems.length === 0, problems, events: this.store.ledgerCount() };
  }

  tail(limit = 12) {
    return this.store.ledgerTail(limit);
  }

  // عرض سجل التدقيق الخاص بمستخدم بعينه فقط — لا يكشف نشاط الآخرين
  tailForUser(actor, limit = 12) {
    return this.store.ledgerTailByActor(String(actor), limit);
  }
}

module.exports = { AuditLedger };
