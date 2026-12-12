"use strict";
/* ============================================================
   اختبارات Double Ratchet (WS-3.4 / H-06) — مواصفات Signal
   تغطي: إنشاء الجلسة، التدرج الثنائي، خارج الترتيب، المفاتيح
   المتخطاة، حدود التخطي، عبث النص/الترويسة/AAD، تكرار المفاتيح،
   تسلسل الحالة، الخيوط المتوازية (تعدد الأجهزة)، تنظيف الخيوط.
   ============================================================ */
const { test, describe } = require("node:test");
const assert = require("node:assert/strict");

// shim localStorage (Map-backed) قبل تحميل الوحدة — الوحدة تخزن الحالة محليًا فقط
const store = new Map();
if (typeof globalThis.localStorage === "undefined" || !globalThis.localStorage) {
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    key: (i) => [...store.keys()][i] ?? null,
    get length() { return store.size; },
  };
}

const R = require("../../app/ratchet.js");

const AAD = "conv-1";
async function mkPair() {
  // هويتان واقعيتان (كما في app: publicKey خام، privateKey pkcs8)
  const kp = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const pub = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey))));
  const priv = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.exportKey("pkcs8", kp.privateKey))));
  return { publicKey: pub, privateKey: priv };
}
async function sharedBits(privB64, pubB64) {
  return btoa(String.fromCharCode(...new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: await crypto.subtle.importKey("raw", Uint8Array.from(atob(pubB64), (c) => c.charCodeAt(0)), { name: "ECDH", namedCurve: "P-256" }, false, []) },
      await crypto.subtle.importKey("pkcs8", Uint8Array.from(atob(privB64), (c) => c.charCodeAt(0)), { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]),
      256
    )
  )));
}
const idA = "device-a", idB = "device-b";

describe("Double Ratchet — إنشاء الجلسة والتدفق الأساسي", () => {
  test("الرسالة الأولى من المُبادئ تفك لدى المستجيب", async () => {
    const A = await mkPair(), B = await mkPair();
    const sk = await sharedBits(A.privateKey, B.publicKey);
    const alice = await R.initInitiator(sk, B.publicKey);
    const bob = await R.initResponder(sk, B);
    const wire = await R.ratchetEncrypt(alice, idA, "مرحبا", AAD);
    assert.equal(wire.rh.n, 0);
    const pt = await R.ratchetDecrypt(bob, idA, wire.rh, wire.ct, wire.iv, AAD);
    assert.equal(pt, "مرحبا");
    assert.ok(bob.CKs, "المستجيب يملك سلسلة إرسال بعد أول رسالة");
    assert.ok(alice.CKr === null, "المُبادئ بلا سلسلة استلام قبل الرد");
  });

  test("رد المستجيب يخطو الرتشة (DH) والمُبادئ يفك", async () => {
    const A = await mkPair(), B = await mkPair();
    const sk = await sharedBits(A.privateKey, B.publicKey);
    const alice = await R.initInitiator(sk, B.publicKey);
    const bob = await R.initResponder(sk, B);
    const rkInit = bob.RK; // قبل أي رسالة = المفتاح المشترك الخام
    const m1 = await R.ratchetEncrypt(alice, idA, "أولى", AAD);
    await R.ratchetDecrypt(bob, idA, m1.rh, m1.ct, m1.iv, AAD); // ← خطوة DH تنشئ سلاسل المستجيب
    assert.notEqual(bob.RK, rkInit, "أول رسالة تجدد مفتاح الجذر لدى المستجيب");
    assert.ok(bob.CKs, "المستجيب صار قادرًا على الرد");
    const m2 = await R.ratchetEncrypt(bob, idB, "رد", AAD);
    const rkBeforeAlice = alice.RK;
    const pt = await R.ratchetDecrypt(alice, idA, m2.rh, m2.ct, m2.iv, AAD); // ← خطوة DH لدى المُبادئ
    assert.equal(pt, "رد");
    assert.notEqual(alice.RK, rkBeforeAlice, "رد المستجيب يجدد مفتاح الجذر لدى المُبادئ");
  });

  test("عشر جولات متبادلة — كل فك صحيح والعدّادات مطابقة للمواصفات", async () => {
    const A = await mkPair(), B = await mkPair();
    const sk = await sharedBits(A.privateKey, B.publicKey);
    const alice = await R.initInitiator(sk, B.publicKey);
    const bob = await R.initResponder(sk, B);
    for (let i = 0; i < 10; i++) {
      const ma = await R.ratchetEncrypt(alice, idA, `أ→ب ${i}`, AAD);
      assert.equal(await R.ratchetDecrypt(bob, idA, ma.rh, ma.ct, ma.iv, AAD), `أ→ب ${i}`);
      const mb = await R.ratchetEncrypt(bob, idB, `ب→أ ${i}`, AAD);
      assert.equal(await R.ratchetDecrypt(alice, idA, mb.rh, mb.ct, mb.iv, AAD), `ب→أ ${i}`);
    }
    // خطوة الرتشة كل جولة تبادل (مواصفات Signal الطبيعية): آخر ما فعله المستجيب
    // هو الإرسال (Ns=1) بعد الاستلام، وآخر ما فعله المُبادئ هو الاستلام (Ns=0)
    assert.equal(bob.Nr, 1);
    assert.equal(bob.Ns, 1);
    assert.equal(alice.Nr, 1);
    assert.equal(alice.Ns, 0);
    // وتدوير مفتاح الرتشة حدث فعلًا (ليس مفتاح الهوية الأولي)
    assert.notEqual(bob.DHs.pub, B.publicKey, "مفتاح رتشة المستجيب تدوّر بعد أول رسالة");
  });

  test("الرسائل خارج الترتيب تُفك جميعها", async () => {
    const A = await mkPair(), B = await mkPair();
    const sk = await sharedBits(A.privateKey, B.publicKey);
    const alice = await R.initInitiator(sk, B.publicKey);
    const bob = await R.initResponder(sk, B);
    const wires = [];
    for (let i = 0; i < 5; i++) wires.push(await R.ratchetEncrypt(alice, idA, `msg-${i}`, AAD));
    for (const i of [3, 0, 4, 1, 2]) {
      const w = wires[i];
      assert.equal(await R.ratchetDecrypt(bob, idA, w.rh, w.ct, w.iv, AAD), `msg-${i}`);
    }
    // لا بقايا مفاتيح متخطاة بعد اكتمال الاستلام
    assert.equal(Object.keys(bob.MKSKIPPED).length, 0);
  });

  test("رسالة متأخرة بعد تقدم السلسلة تُفك من المخزن المتخطى", async () => {
    const A = await mkPair(), B = await mkPair();
    const sk = await sharedBits(A.privateKey, B.publicKey);
    const alice = await R.initInitiator(sk, B.publicKey);
    const bob = await R.initResponder(sk, B);
    const w0 = await R.ratchetEncrypt(alice, idA, "0", AAD);
    const w1 = await R.ratchetEncrypt(alice, idA, "1", AAD);
    const w2 = await R.ratchetEncrypt(alice, idA, "2", AAD);
    assert.equal(await R.ratchetDecrypt(bob, idA, w2.rh, w2.ct, w2.iv, AAD), "2");
    assert.equal(await R.ratchetDecrypt(bob, idA, w0.rh, w0.ct, w0.iv, AAD), "0");
    assert.equal(await R.ratchetDecrypt(bob, idA, w1.rh, w1.ct, w1.iv, AAD), "1");
  });

  test("فقدان طويل ثم التقاط — سقف التخطي يُطبق", async () => {
    const A = await mkPair(), B = await mkPair();
    const sk = await sharedBits(A.privateKey, B.publicKey);
    const alice = await R.initInitiator(sk, B.publicKey);
    const bob = await R.initResponder(sk, B);
    // رسالة بعيدة جدًا (n = MAX_SKIP + 10) — يجب الرفض
    const wires = [];
    for (let i = 0; i <= R.MAX_SKIP + 10; i++) wires.push(await R.ratchetEncrypt(alice, idA, `x${i}`, AAD));
    await assert.rejects(
      () => R.ratchetDecrypt(bob, idA, wires[R.MAX_SKIP + 10].rh, wires[R.MAX_SKIP + 10].ct, wires[R.MAX_SKIP + 10].iv, AAD),
      /too many skipped/
    );
    // الرسائل القريبة ما زالت تعمل
    assert.equal(await R.ratchetDecrypt(bob, idA, wires[0].rh, wires[0].ct, wires[0].iv, AAD), "x0");
  });

  test("سقف المتجر الكلي للمفاتيح المتخطاة يُطبق (تنظيف الأقدم)", async () => {
    const A = await mkPair(), B = await mkPair();
    const sk = await sharedBits(A.privateKey, B.publicKey);
    const alice = await R.initInitiator(sk, B.publicKey);
    const bob = await R.initResponder(sk, B);
    const total = R.MAX_SKIPPED_TOTAL + 600;
    const wires = [];
    for (let i = 0; i < total; i++) wires.push(await R.ratchetEncrypt(alice, idA, `s${i}`, AAD));
    // استلام بقفزات داخل حد التخطي للسلسلة الواحدة → المخزون الكلي يتجاوز السقف فيُنظّف
    for (const idx of [0, 1500, 3000, 4500]) {
      const w = wires[idx];
      await R.ratchetDecrypt(bob, idA, w.rh, w.ct, w.iv, AAD);
    }
    let count = 0;
    for (const k of Object.keys(bob.MKSKIPPED)) count += Object.keys(bob.MKSKIPPED[k]).length;
    assert.ok(count <= R.MAX_SKIPPED_TOTAL, `المتجر داخل السقف: ${count}`);
    // مفتاح متخطى محفوظ يظل صالحًا للفك المتأخر
    assert.equal(await R.ratchetDecrypt(bob, idA, wires[2200].rh, wires[2200].ct, wires[2200].iv, AAD), "s2200");
  });

  test("عبث بالنص المعتم → فشل الفك ولا تتقدم حالة الاستلام", async () => {
    const A = await mkPair(), B = await mkPair();
    const sk = await sharedBits(A.privateKey, B.publicKey);
    const alice = await R.initInitiator(sk, B.publicKey);
    const bob = await R.initResponder(sk, B);
    const w = await R.ratchetEncrypt(alice, idA, "سر", AAD);
    const tampered = { ...w, ct: w.ct.slice(0, -4) + "AAAA" };
    await assert.rejects(() => R.ratchetDecrypt(bob, idA, tampered.rh, tampered.ct, tampered.iv, AAD));
    assert.equal(bob.Nr, 0, "الحالة لم تتقدم عند الفشل");
    // الرسالة الأصلية ما زالت تفك بنفس رقم n
    assert.equal(await R.ratchetDecrypt(bob, idA, w.rh, w.ct, w.iv, AAD), "سر");
  });

  test("عبث بالترويسة (n) → فشل أو مفتاح خاطئ (لا نص صريح)", async () => {
    const A = await mkPair(), B = await mkPair();
    const sk = await sharedBits(A.privateKey, B.publicKey);
    const alice = await R.initInitiator(sk, B.publicKey);
    const bob = await R.initResponder(sk, B);
    const w = await R.ratchetEncrypt(alice, idA, "سر", AAD);
    await assert.rejects(() => R.ratchetDecrypt(bob, idA, { ...w.rh, n: 7 }, w.ct, w.iv, AAD));
    await assert.rejects(() => R.ratchetDecrypt(bob, idA, { ...w.rh, dh: "AAAA" + w.rh.dh.slice(4) }, w.ct, w.iv, AAD));
  });

  test("عبث بـ AAD (معرّف محادثة مختلف) → فشل", async () => {
    const A = await mkPair(), B = await mkPair();
    const sk = await sharedBits(A.privateKey, B.publicKey);
    const alice = await R.initInitiator(sk, B.publicKey);
    const bob = await R.initResponder(sk, B);
    const w = await R.ratchetEncrypt(alice, idA, "سر", "conv-1");
    await assert.rejects(() => R.ratchetDecrypt(bob, idA, w.rh, w.ct, w.iv, "conv-2"));
  });

  test("تسلسل الحالة (persist) ثم متابعة الفك تعمل", async () => {
    const A = await mkPair(), B = await mkPair();
    const sk = await sharedBits(A.privateKey, B.publicKey);
    const alice = await R.initInitiator(sk, B.publicKey);
    const bob = await R.initResponder(sk, B);
    const w1 = await R.ratchetEncrypt(alice, idA, "أولى", AAD);
    await R.ratchetDecrypt(bob, idA, w1.rh, w1.ct, w1.iv, AAD);
    // حفظ واستعادة (كما يفعل app.js عبر localStorage)
    R.saveState("conv-1", idA, alice);
    R.saveState("conv-1", idB, bob);
    const alice2 = R.loadState("conv-1", idA);
    const bob2 = R.loadState("conv-1", idB);
    assert.ok(alice2 && bob2);
    const w2 = await R.ratchetEncrypt(alice2, idA, "متابعة", AAD);
    assert.equal(await R.ratchetDecrypt(bob2, idA, w2.rh, w2.ct, w2.iv, AAD), "متابعة");
  });

  test("مفاتيح رسالة مختلفة لكل إرسال (سرية أمامية فعليًا في السلسلة)", async () => {
    const A = await mkPair(), B = await mkPair();
    const sk = await sharedBits(A.privateKey, B.publicKey);
    const alice = await R.initInitiator(sk, B.publicKey);
    const w1 = await R.ratchetEncrypt(alice, idA, "نفس النص", AAD);
    const w2 = await R.ratchetEncrypt(alice, idA, "نفس النص", AAD);
    assert.notEqual(w1.ct, w2.ct, "نفس النص → نصان معتمان مختلفان");
    assert.notEqual(w1.iv, w2.iv);
  });

  test("خيوط متوازية من جهازين للمُبادئ نفسها (تعدد أجهزة) تعمل دون تضارب", async () => {
    const A = await mkPair(), B = await mkPair();
    const sk = await sharedBits(A.privateKey, B.publicKey);
    // جهازان للمستخدم B يعالجان خيطين مستقلين من A
    const bobDev1 = await R.initResponder(sk, B);
    const bobDev2 = await R.initResponder(sk, B);
    const threadA1 = await R.initInitiator(sk, B.publicKey); // جهاز A الأول
    const threadA2 = await R.initInitiator(sk, B.publicKey); // جهاز A الثاني
    const t1 = await R.ratchetEncrypt(threadA1, "dev-a1", "من جهاز 1", AAD);
    const t2 = await R.ratchetEncrypt(threadA2, "dev-a2", "من جهاز 2", AAD);
    assert.equal(await R.ratchetDecrypt(bobDev1, "dev-a1", t1.rh, t1.ct, t1.iv, AAD), "من جهاز 1");
    assert.equal(await R.ratchetDecrypt(bobDev2, "dev-a2", t2.rh, t2.ct, t2.iv, AAD), "من جهاز 2");
    // رد جهاز B داخل خيط الجهاز الأول فقط — لا يفسد الخيط الثاني
    const rb = await R.ratchetEncrypt(bobDev1, "dev-b", "رد داخل الخيط 1", AAD);
    assert.equal(await R.ratchetDecrypt(threadA1, "dev-a1", rb.rh, rb.ct, rb.iv, AAD), "رد داخل الخيط 1");
    // خيط الجهاز الثاني ما زال يرسل ويفك بشكل مستقل
    const t3 = await R.ratchetEncrypt(threadA2, "dev-a2", "من جهاز 2 مجددًا", AAD);
    assert.equal(await R.ratchetDecrypt(bobDev2, "dev-a2", t3.rh, t3.ct, t3.iv, AAD), "من جهاز 2 مجددًا");
  });

  test("تدفق حقيقي كامل: خيط مُبادئ + خيط مستجيب يتراسلان عبر نفس SK كما في app.js", async () => {
    const A = await mkPair(), B = await mkPair();
    const skA = await sharedBits(A.privateKey, B.publicKey); // يحدثه جهاز A
    const skB = await sharedBits(B.privateKey, A.publicKey); // يحدثه جهاز B
    assert.equal(skA, skB, "المفتاح المشترك متطابق لدى الطرفين");
    const aliceThread = await R.initInitiator(skA, B.publicKey);
    const bobThread = await R.initInitiator(skB, A.publicKey); // خيط B الخاص
    // A يرسل في خيطه → B يعالجه بصفة مستجيب داخل خيط A
    const bobAsResponder = await R.initResponder(skB, B);
    const m1 = await R.ratchetEncrypt(aliceThread, "ta", "أهلًا", AAD);
    assert.equal(await R.ratchetDecrypt(bobAsResponder, "ta", m1.rh, m1.ct, m1.iv, AAD), "أهلًا");
    // B يرد داخل خيط A (وليس خيطه) → A يفك
    const r1 = await R.ratchetEncrypt(bobAsResponder, "ta", "وعليكم", AAD);
    assert.equal(await R.ratchetDecrypt(aliceThread, "ta", r1.rh, r1.ct, r1.iv, AAD), "وعليكم");
    // ورسالة B في خيطه الخاص تصل A كمستجيب
    const aliceAsResponder = await R.initResponder(skA, A);
    const m2 = await R.ratchetEncrypt(bobThread, "tb", "من خيط ب", AAD);
    assert.equal(await R.ratchetDecrypt(aliceAsResponder, "tb", m2.rh, m2.ct, m2.iv, AAD), "من خيط ب");
  });

  test("التحقق من عدم تسريب مفاتيح حساسة في مخزن مؤقت عام", async () => {
    const A = await mkPair(), B = await mkPair();
    const sk = await sharedBits(A.privateKey, B.publicKey);
    const alice = await R.initInitiator(sk, B.publicKey);
    const w = await R.ratchetEncrypt(alice, idA, "نص", AAD);
    // المخزن المحلي يخزن حالة الخيط فقط — لا نصًا معتمًا عالميًا
    for (const [k, v] of store) {
      assert.ok(typeof k === "string" && typeof v === "string");
      assert.ok(!v.includes(w.ct) || k.startsWith("yijeeb-dr:"), "لا تسريب خارج مخازن الخيوط");
    }
  });
});

describe("Double Ratchet — تنظيف الخيوط والمخازن", () => {
  test("trimThreads يحذف الخيوط غير المطلوبة فوق السقف ويبقي المطلوب", async () => {
    const conv = "conv-trim";
    store.clear();
    for (let i = 0; i < R.MAX_THREADS_PER_CONV + 4; i++) {
      const st = { v: 1, RK: "r", DHs: { pub: `d${i}`, priv: "p" }, DHr: null, CKs: null, CKr: null, Ns: 0, Nr: 0, PN: 0, MKSKIPPED: {}, used: 1000 + i };
      R.saveState(conv, `t${i}`, st);
    }
    R.trimThreads(conv, ["t2", "t3"]);
    const left = R.listThreads(conv);
    assert.ok(left.includes("t2") && left.includes("t3"), "المطلوب إبقاؤه بقي");
    assert.ok(left.length <= R.MAX_THREADS_PER_CONV + 2, `العدد داخل السقف + المحلي: ${left.length}`);
  });

  test("loadState يرفض حالة تالفة أو بإصدار مختلف", async () => {
    store.set("yijeeb-dr:conv-bad:t9", "not-json{{");
    assert.equal(R.loadState("conv-bad", "t9"), null);
    store.set("yijeeb-dr:conv-bad:t9", JSON.stringify({ v: 99 }));
    assert.equal(R.loadState("conv-bad", "t9"), null);
    store.delete("yijeeb-dr:conv-bad:t9");
  });
});
