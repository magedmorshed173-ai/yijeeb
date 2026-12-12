"use strict";
/* ============================================================
   اختبارات إطار الوكلاء الخادمي — node:test (صفر اعتماديات)
   التشغيل: npm test  (أو: node --test server/agents/tests/)
   تغطي: البوابة الحتمية، بوابة الموافقة من العقد، ملكية القرار،
   المهلة، سجل التدقيق وارتكازاته وكشف العبث (على بيئات معزولة)،
   عزل المالك، الأدلة الأربعة، التوجيه، استمرارية الحالة عبر
   إعادة الإقلاع، والقيود الأمنية (E2EE: لا محتوى رسائل).
   ============================================================ */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");

const { build_runtime } = require("../index");
const { AssistantRequest } = require("../core/models");
const { IndependentVerifier } = require("../verification/verifier");
const { _detect_lang, parseWhen } = require("../execution/tools");

/* ---------------- بيئة اختبار معزولة ---------------- */
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "yijeeb-agents-test-"));
const YIJB_DB = path.join(TMP, "yijeeb.db");

function seedYijeeb() {
  const db = new DatabaseSync(YIJB_DB);
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, public_key TEXT, created_at INTEGER);
    CREATE TABLE conversations (id INTEGER PRIMARY KEY, type TEXT, created_at INTEGER);
    CREATE TABLE conversation_members (conversation_id INTEGER, user_id INTEGER, role TEXT, joined_at INTEGER, last_read_id INTEGER DEFAULT 0);
    CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id INTEGER, sender_id INTEGER, type TEXT, ciphertext TEXT, iv TEXT, ephemeral_ttl INTEGER DEFAULT 0, time INTEGER, key_version INTEGER DEFAULT 1);
  `);
  db.prepare("INSERT INTO users (id, username, public_key, created_at) VALUES (?, ?, ?, ?)").run(11, "alice", "pk_a", Date.now() - 2000);
  db.prepare("INSERT INTO users (id, username, public_key, created_at) VALUES (?, ?, ?, ?)").run(22, "bob", "pk_b", Date.now() - 1000);
  db.prepare("INSERT INTO users (id, username, public_key, created_at) VALUES (?, ?, ?, ?)").run(33, "carol", "pk_c", Date.now());
  db.prepare("INSERT INTO conversations (id, type, created_at) VALUES (?, ?, ?)").run(1, "dm", Date.now());
  db.prepare("INSERT INTO conversation_members VALUES (?, ?, ?, ?, 0)").run(1, 11, "member", Date.now());
  db.prepare("INSERT INTO conversation_members VALUES (?, ?, ?, ?, 0)").run(1, 22, "member", Date.now());
  const ins = db.prepare("INSERT INTO messages (conversation_id, sender_id, type, ciphertext, iv, time) VALUES (?, ?, ?, ?, ?, ?)");
  for (let i = 0; i < 5; i++) ins.run(1, i % 2 ? 22 : 11, "text", "c" + i, "iv" + i, Date.now() - (5 - i) * 60000);
  db.close();
}
seedYijeeb();

// مقابس وهمية لالتقاط البث المباشر
function makeFakeIo() {
  const emitted = [];
  const sockets = new Map();
  sockets.set("s1", { user: { id: 11 }, emit: (ev, pl) => emitted.push({ uid: 11, ev, pl }) });
  sockets.set("s2", { user: { id: 22 }, emit: (ev, pl) => emitted.push({ uid: 22, ev, pl }) });
  return { io: { sockets: { sockets } }, emitted };
}
const fakeIoMain = makeFakeIo();
const pushes = [];
const fakePush = { ready: true, sendToUser: (uid, payload) => pushes.push({ uid, payload }) };

const rt = build_runtime({ dataDir: TMP, io: fakeIoMain.io, pushModule: fakePush, yijeebDbPath: YIJB_DB });
const { orchestrator, engine, router, registry, ledger, store } = rt;
const A = (uid, msg) => orchestrator.handle(AssistantRequest({ user_id: uid, message: msg, mode: "execute" }));

test.after(() => { rt.stop(); try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ويندوز */ } });

/* ============ 1) البنية والتوجيه ============ */
test("البنية: 22 وكيلًا و24 أداة وحدث إقلاع في السجل", () => {
  assert.equal(Object.keys(orchestrator.agents).length, 22);
  assert.equal(registry.names().length, 24);
  assert.ok(ledger.tail(1)[0].kind === "system.boot");
});

test("التوجيه الحتمي بالأولويات", () => {
  assert.deepEqual(router.route("سياسة export.data"), ["policy", "verifier"]);
  assert.deepEqual(router.route("سجل التدقيق"), ["audit", "verifier"]);
  assert.deepEqual(router.route("احفظ أنني أفضل العربية"), ["memory"]);
  assert.deepEqual(router.route("ذكّرني بالاجتماع بعد ساعة"), ["reminder", "notification"]);
  assert.deepEqual(router.route("ترجم: مرحبا"), ["translation"]);
  assert.deepEqual(router.route("استورد بياناتي"), ["import_agent", "data"]);
  assert.deepEqual(router.route("صدّر الذاكرة"), ["export", "data", "report"]);
  assert.deepEqual(router.route("لوحة المعلومات"), ["dashboard", "data"]);
  assert.deepEqual(router.route("أنشئ مهمة: مراجعة التصميم"), ["task"]);
  assert.deepEqual(router.route("مهامي"), ["task"]);
  assert.deepEqual(router.route("خطط لإطلاق المنتج"), ["planning"]);
  // حواجز عدم الابتلاع: التذكير/التصدير/المستند أولوية على المهام/التخطيط
  assert.deepEqual(router.route("ذكّرني بمهمة الاجتماع"), ["reminder", "notification"]);
  assert.deepEqual(router.route("صدّر المهام"), ["export", "data", "report"]);
  assert.deepEqual(router.route("أنشئ مستند خطة العمل: نص"), ["document", "research"]);
  // إصلاحات v3.0 لحواجز الابتلاع
  assert.deepEqual(router.route("احفظ ملف: ملاحظات الاجتماع"), ["document", "research"]); // لا تُبتلع للذاكرة
  assert.deepEqual(router.route("أرسل تقرير المبيعات لأحمد"), ["communication"]); // لا يُبتلع للتقارير
  // الجدولة قبل المهام: «جدول مهمة» جدولة لا إنشاء فوري
  assert.deepEqual(router.route("جدول مهمة: مراجعة الأرشيف بعد ساعة"), ["scheduling"]);
  assert.deepEqual(router.route("جدولاتي"), ["scheduling"]);
  assert.deepEqual(router.route("مرحبا"), []); // إرشاد
});

test("بطاقة الإرشاد عند عدم مطابقة وكيل", () => {
  const r = A(11, "مرحبا");
  assert.equal(r.agent, "guidance");
  assert.ok(r.reply.includes("وكيل يجيب"));
});

/* ============ 2) بوابة السياسات ============ */
test("بوابة السياسات: أداة غير معروفة → رفض فوري", () => {
  const d = engine.guard.decide("no.such.tool", engine.users("11"));
  assert.equal(d.allowed, false);
  assert.ok(d.reasons[0].includes("أداة غير معروفة"));
});

test("بوابة العقد الحتمية: export.data لا ينفذ بلا موافقة حتى لو اقترحه الوكيل", () => {
  const r = A(11, "صدّر الذاكرة");
  assert.equal(r.pending_approvals.length, 1);
  const appr = r.pending_approvals[0];
  assert.equal(appr.action.tool, "export.data");
  // محاولة تنفيذ مباشر بلا approval_id → رفض
  const rec = engine.execute({ tool: "export.data", args: { kind: "memory" } }, "11");
  assert.equal(rec.status, "rejected");
  assert.ok(rec.tool_result.error.includes("موافقة"));
});

/* ============ 3) دورة الموافقة الكاملة (تصدير) ============ */
test("تصدير: موافقة → تنفيذ → تحقق مستقل بالبصمة → ملف موجود", () => {
  registry.get("memory.manage").execute({ op: "remember", content: "أفضل العمل صباحًا" }, "11");
  const r = A(11, "صدّر الذاكرة");
  const appr = r.pending_approvals[0];
  const d = engine.decideApproval({ approval_id: appr.approval_id, decision: "approved", decided_by: "11" });
  assert.equal(d.ok, true);
  const rec = orchestrator.executeApproved(appr.approval_id, "11");
  assert.equal(rec.status, "verified");
  assert.ok(fs.existsSync(rec.tool_result.data.export.path));
  const body = JSON.parse(fs.readFileSync(rec.tool_result.data.export.path, "utf8"));
  assert.equal(body.kind, "memory");
  assert.equal(body.count, rec.tool_result.data.export.count);
});

test("ملكية القرار: bob لا يعتمد طلب alice", () => {
  const r = A(11, "صدّر المعرفة");
  const appr = r.pending_approvals[0];
  const d = engine.decideApproval({ approval_id: appr.approval_id, decision: "approved", decided_by: "22" });
  assert.equal(d.ok, false);
  assert.ok(d.reason.includes("صاحب الطلب"));
});

test("مهلة الموافقة: منتهية → انتهاء تلقائي بلا تنفيذ", () => {
  const r = A(11, "صدّر التذكيرات");
  const appr = r.pending_approvals[0];
  store.db.prepare("UPDATE approvals SET expires_at = ? WHERE id = ?").run(new Date(Date.now() - 1000).toISOString(), appr.approval_id);
  const d = engine.decideApproval({ approval_id: appr.approval_id, decision: "approved", decided_by: "11" });
  assert.equal(d.ok, false);
  assert.ok(d.reason.includes("مهلة"));
});

test("الرفض الصريح: قرار مرفوض → لا تنفيذ", () => {
  const r = A(11, "صدّر الإشعارات");
  const appr = r.pending_approvals[0];
  engine.decideApproval({ approval_id: appr.approval_id, decision: "rejected", decided_by: "11" });
  const rec = orchestrator.executeApproved(appr.approval_id, "11");
  assert.equal(rec.status, "rejected");
  assert.ok(rec.tool_result.error.includes("مرفوض"));
});

/* ============ 4) الاستيراد (موافقة + تحقق مخطط + قراءة عكسية) ============ */
test("استيراد: بلا موافقة مرفوض / بموافقة يُدرج ويُقرأ عكسًا", () => {
  const rec0 = engine.execute({ tool: "import.data", args: { kind: "kb", items: [{ key: "أ", value: "ب" }] } }, "11");
  assert.equal(rec0.status, "rejected");
  const r = A(11, `استورد إلى المعرفة:
\`\`\`json
[{"key": "موعد الفريق", "value": "كل أحد 10 صباحًا"}, {"key": "بصمة", "value": "الإصدار v1"}]
\`\`\``);
  const appr = r.pending_approvals[0];
  engine.decideApproval({ approval_id: appr.approval_id, decision: "approved", decided_by: "11" });
  const rec = orchestrator.executeApproved(appr.approval_id, "11");
  assert.equal(rec.status, "verified");
  assert.equal(rec.tool_result.data.import.inserted, 2);
  const s = registry.get("kb.search").execute({ q: "موعد الفريق", advanced: true }, "11");
  assert.equal(s.data.results.length, 1);
  // إصلاح العيب الثالث: الاستشهاد بالمصدر kb["source"]
  assert.equal(s.data.results[0].citation, "import");
});

/* ============ 5) قاعدة المعرفة والبحث المتقدم ============ */
test("بحث متقدم: كل نتيجة تستشهد بمصدرها kb[\"source\"]", () => {
  registry.get("kb.write").execute({ key: "خطة الإطلاق", value: "النسخة التجريبية نهاية الشهر", source: "اجتماع الفريق" }, "22");
  const r = A(22, "ابحث متقدمًا عن خطة الإطلاق");
  assert.equal(r.executions.length, 1);
  assert.equal(r.executions[0].status, "verified");
  const results = r.executions[0].tool_result.data.results;
  assert.ok(results.length >= 1);
  for (const row of results) assert.equal(row.citation, row.source);
});

/* ============ 6) الترجمة وكشف اللغة (inline — إصلاح العيب الأول) ============ */
test("كشف اللغة قواعدي محلي", () => {
  assert.equal(_detect_lang("مرحبا كيف حالك"), "ar");
  assert.equal(_detect_lang("Hello there"), "en");
});
test("ترجمة: عبارة كاملة ثم كلمة-كلمة", () => {
  const t = registry.get("translate.run");
  const p = t.execute({ text: "صباح الخير" });
  assert.equal(p.data.mode, "phrase");
  assert.equal(p.data.text, "Good morning");
  const w = t.execute({ text: "كتاب جديد" });
  assert.equal(w.data.mode, "word");
  assert.equal(w.data.text, "book new");
});
test("وكيل الترجمة عبر المنسق", () => {
  const r = A(11, "ترجم: كيف حالك");
  assert.equal(r.agent, "translation");
  assert.ok(r.executions.every((e) => e.status === "verified"));
  const tr = r.executions.find((e) => e.action.tool === "translate.run");
  assert.equal(tr.tool_result.data.text, "How are you?");
});

/* ============ 7) الذاكرة المعزولة ============ */
test("عزل المالك: ذاكرة alice لا يراها bob، والنسيان للمالك فقط", () => {
  registry.get("memory.manage").execute({ op: "remember", content: "سر شخصي لأليس" }, "11");
  const bobView = registry.get("memory.manage").execute({ op: "recall" }, "22");
  assert.equal(bobView.data.memories.filter((m) => m.content.includes("أليس")).length, 0);
  const mine = registry.get("memory.manage").execute({ op: "recall" }, "11");
  assert.ok(mine.data.memories.some((m) => m.content.includes("أليس")));
  const memId = mine.data.memories.find((m) => m.content.includes("أليس")).id;
  assert.equal(registry.get("memory.manage").execute({ op: "forget", memory_id: memId }, "22").success, false);
  assert.equal(registry.get("memory.manage").execute({ op: "forget", memory_id: memId }, "11").success, true);
});

/* ============ 8) التذكيرات والمجدول ============ */
test("تذكير: إنشاء بالعربية → استحقاق → إشعار + دفع + بث للمالك فقط", () => {
  pushes.length = 0;
  const at = parseWhen("بعد 5 دقائق");
  assert.ok(at > Date.now());
  // الأداة ترفض الأزمنة الماضية بالتصميم — نُنشئ تذكيرًا مستقبليًا صالحًا ثم
  // نُرجّع زمن الاستحقاق في القاعدة (محاكاة مرور الوقت) لتشغيل مسار المجدول
  const c = registry.get("reminder.manage").execute({ op: "create", text: "اجتماع المراجعة", at_ms: Date.now() + 60_000 }, "11");
  assert.equal(c.success, true);
  store.db.prepare("UPDATE reminders SET remind_at = ? WHERE id = ?").run(Date.now() - 1000, c.data.id);
  rt.sweep();
  const row = store.getReminder(c.data.id, "11");
  assert.equal(row.status, "fired");
  assert.ok(store.listNotifications("11", false, 50).some((n) => n.text.includes("اجتماع المراجعة")));
  assert.ok(pushes.some((p) => p.uid === 11));
  const fired = store.listReminders("22", false, 50);
  assert.equal(fired.filter((r) => r.text.includes("اجتماع المراجعة")).length, 0); // لا تسريب
});

/* ============ 9) الإشعارات: العزل والاشتراك المشترك ============ */
test("إشعار: لنفسه مباشر / لمستخدم آخر يتطلب اشتراك محادثة", () => {
  const self = registry.get("notification.manage").execute({ op: "send", text: "تقريرك جاهز" }, "11");
  assert.equal(self.success, true);
  const shared = registry.get("notification.manage").execute({ op: "send", to_user_id: "22", text: "راجع المستند" }, "11");
  assert.equal(shared.success, true); // alice وbob يشتركان المحادثة 1
  const stranger = registry.get("notification.manage").execute({ op: "send", to_user_id: "33", text: "مرحبا" }, "11");
  assert.equal(stranger.success, false); // carol بلا اشتراك
  assert.ok(stranger.error.includes("اشتراك محادثة"));
});

/* ============ 10) مسودة التواصل: بوابة مزدوجة ============ */
test("مسودة: عضوية مطلوبة + بث agent:draft للمالك فقط + لا إرسال خادمي", () => {
  fakeIoMain.emitted.length = 0;
  const r = A(11, "مسودة للمحادثة 1: مرحبا بوب، المستند جاهز");
  assert.equal(r.pending_approvals.length, 1);
  const appr = r.pending_approvals[0];
  engine.decideApproval({ approval_id: appr.approval_id, decision: "approved", decided_by: "11" });
  const rec = orchestrator.executeApproved(appr.approval_id, "11");
  assert.equal(rec.status, "verified");
  assert.ok(rec.tool_result.data.draft.delivered_to === "11");
  assert.ok(store.getDraft(rec.tool_result.data.draft.id, "11"));
  // البث المباشر: agent:draft لأليس فقط — bob لم ير شيئًا
  const drafts = fakeIoMain.emitted.filter((e) => e.ev === "agent:draft");
  assert.ok(drafts.length >= 1);
  assert.ok(drafts.every((e) => e.uid === 11));
  // لا إرسال خادمي للمحتوى — المسودة فقط، الإرسال من العميل عبر E2EE
  assert.ok(!rec.tool_result.data.sent);
  // محاولة carol (بلا عضوية) → تنفيذها سيرفضها فحص الأداة
  const r3 = A(33, "مسودة للمحادثة 1: تسريب؟");
  assert.equal(r3.pending_approvals.length, 1);
  engine.decideApproval({ approval_id: r3.pending_approvals[0].approval_id, decision: "approved", decided_by: "33" });
  const rec3 = orchestrator.executeApproved(r3.pending_approvals[0].approval_id, "33");
  assert.equal(rec3.status, "failed"); // فشل رشيق في الأداة (فحص العضوية) — لا تنفيذ
});

/* ============ 11) المستندات ودليل document_identity (إصلاح العيب الخامس) ============ */
test("مستند: إنشاء → بصمة تُطابق عند إعادة القراءة (دليل مستقل)", () => {
  const d = registry.get("doc.create").execute({ title: "خطة العمل", content: "السطر الأول\nالسطر الثاني" }, "11");
  assert.equal(d.success, true);
  const ev = registry.get("doc.create").probe({ args: {} }, null, d);
  const idEv = ev.find((e) => e.kind === "document_identity");
  assert.equal(idEv.payload.match, true);
});
test("عبث المستند → دليل الهوية يفشل → المدقق يرفض", () => {
  const d = registry.get("doc.create").execute({ title: "قابل للعبث", content: "محتوى أصيل" }, "11");
  fs.writeFileSync(d.data.document.path, "محتوى مزيف", "utf8");
  const ev = registry.get("doc.create").probe({ args: {} }, null, d);
  const idEv = ev.find((e) => e.kind === "document_identity");
  assert.equal(idEv.payload.match, false);
  const verdict = new IndependentVerifier().verify({ tool: "doc.create", args: {} }, d, ev, registry.get("doc.create").contract);
  assert.equal(verdict.valid, false);
});

/* ============ 12) البيانات الآمنة (قائمة بيضاء + readonly) ============ */
test("data.query: المسموح يعمل بلا أعمدة حساسة / غير المسموح يُرفض", () => {
  const q = registry.get("data.query");
  const ok = q.execute({ dataset: "overview" }, "11");
  assert.equal(ok.success, true);
  assert.ok(!JSON.stringify(ok.data).match(/ciphertext|iv|wrapped|secret/i));
  const bad = q.execute({ dataset: "messages_raw" }, "11");
  assert.equal(bad.success, false);
  assert.ok(bad.error.includes("غير مسموحة"));
  // إصلاح خصوصية: نطاق المستخدم نفسه — لا أعداد عالمية ولا أسماء مستخدمين
  assert.equal(ok.data.rows[0].conversations, 1);
  assert.equal(ok.data.rows[0].messages, 5);
  const users = q.execute({ dataset: "users_recent" }, "11");
  assert.equal(users.success, false); // أُزيلت مجموعة أسماء المستخدمين
  const daily = q.execute({ dataset: "messages_daily" }, "11");
  assert.ok(Array.isArray(daily.data.rows) && daily.data.rows.length >= 1);
});
test("analytics.summary: عدود وساعة ذروة لنطاق المستخدم فقط", () => {
  const r = registry.get("analytics.summary").execute({}, "11");
  assert.equal(r.data.summary.available, true);
  assert.equal(r.data.summary.messages_total, 5);
  assert.equal(r.data.summary.conversations, 1);
  assert.equal(r.data.summary.users, undefined); // لا عدّ مستخدمين عالمي
  const r33 = registry.get("analytics.summary").execute({}, "33");
  assert.equal(r33.data.summary.conversations, 0);
  assert.equal(r33.data.summary.messages_total, 0);
});

/* ============ 13) سجل التدقيق: سلامة السلسلة والارتكازات (الرئيسي) ============ */
test("سجل التدقيق الرئيسي: السلسلة سليمة وارتكازات موقعة", () => {
  for (let i = 0; i < 5; i++) ledger.append("test.event", "tester", { i });
  const v = ledger.verifyIntegrity();
  assert.equal(v.ok, true);
  assert.ok(v.events >= 20);
  assert.ok(store.allLedgerAnchors().length >= 1); // ارتكاز كل 10 أحداث
});

/* ============ 14) استمرارية الحالة عبر إعادة الإقلاع (بيئة معزولة) ============ */
test("استمرارية: الموافقة المعلقة والسجل يعيشان عبر إعادة الإقلاع", () => {
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), "yijeeb-agents-persist-"));
  const r2 = build_runtime({ dataDir: dir2, io: null, pushModule: null, yijeebDbPath: YIJB_DB });
  const resp = r2.orchestrator.handle(AssistantRequest({ user_id: "11", message: "صدّر المعرفة", mode: "execute" }));
  const apprId = resp.pending_approvals[0].approval_id;
  const head1 = r2.store.ledgerHead().seq;
  r2.stop();
  const r3 = build_runtime({ dataDir: dir2, io: null, pushModule: null, yijeebDbPath: YIJB_DB });
  const head2 = r3.store.ledgerHead().seq;
  assert.equal(head2, head1 + 1); // حدث إقلاع واحد فقط — السلسلة واصلة بلا كسر
  const appr = r3.engine.getApproval(apprId);
  assert.equal(appr.status, "pending"); // الموافقة عاشت عبر الإقلاع
  assert.equal(r3.engine.decideApproval({ approval_id: apprId, decision: "approved", decided_by: "11" }).ok, true);
  const rec = r3.orchestrator.executeApproved(apprId, "11");
  assert.equal(rec.status, "verified");
  assert.equal(r3.ledger.verifyIntegrity().ok, true);
  r3.stop();
  fs.rmSync(dir2, { recursive: true, force: true });
});

/* ============ 15) كشف العبث (بيئة معزولة — يفسد سجلها فقط) ============ */
test("كشف العبث: تعديل حدث في القاعدة يكسر الفحص فورًا", () => {
  const dir3 = fs.mkdtempSync(path.join(os.tmpdir(), "yijeeb-agents-tamper-"));
  const r4 = build_runtime({ dataDir: dir3, io: null, pushModule: null, yijeebDbPath: YIJB_DB });
  for (let i = 0; i < 25; i++) r4.ledger.append("test.event", "tester", { i });
  assert.equal(r4.ledger.verifyIntegrity().ok, true);
  assert.ok(r4.store.allLedgerAnchors().length >= 2); // ارتكازات عند 10 و20
  r4.store.db.prepare("UPDATE ledger_events SET payload_json = '{\"x\":1}' WHERE seq = 2").run();
  const v2 = r4.ledger.verifyIntegrity();
  assert.equal(v2.ok, false);
  assert.ok(v2.problems.some((p) => p.includes("#2")));
  r4.stop();
  fs.rmSync(dir3, { recursive: true, force: true });
});

/* ============ 16) الوكلاء التقريرية والشرح ============ */
test("تقرير التدقيق عبر الوكيل: سلامة ظاهرة للعميل", () => {
  const r = A(11, "سجل التدقيق");
  assert.equal(r.agent, "audit");
  const e = r.executions[0];
  assert.equal(e.status, "verified");
  assert.equal(e.tool_result.data.integrity.ok, true);
});
test("policy.explain: عقد الأداة بلا تنفيذ", () => {
  const r = A(11, "سياسة export.data");
  assert.equal(r.agent, "policy");
  const e = r.executions[0];
  assert.equal(e.status, "verified");
  assert.equal(e.tool_result.data.requires_approval, true);
});
test("verify.history: استرجاع حكم المدقق لسجل تنفيذ", () => {
  const r1 = A(11, "إحصائيات");
  const job = r1.executions[0].job_id;
  const r2 = A(11, "نتائج التحقق " + job);
  assert.equal(r2.agent, "verifier");
  const rec = r2.executions[0].tool_result.data.record;
  assert.equal(rec.job_id, job);
  assert.equal(rec.status, "verified");
});
test("integration.health: خدمات موثوقة بلا مكالمات خارجية", () => {
  const r = A(11, "حالة التكاملات");
  const services = r.executions[0].tool_result.data.services;
  assert.ok(services.outbound_apis.includes("مُعطَّل"));
  assert.ok(services.agents_db.includes("متصل"));
});
test("dashboard.snapshot: مؤشرات المستخدم + سلامة السجل", () => {
  const r = A(11, "لوحة المعلومات");
  const snap = r.executions[0].tool_result.data.snapshot;
  assert.ok(snap.kb_entries >= 1);
  assert.ok(snap.ledger_head_seq >= 1);
});

/* ============ 17) الأرشفة والاسترجاع ============ */
test("أرشفة عنصر معرفة → يزول من المصدر → الاسترجاع يعيده", () => {
  const w = registry.get("kb.write").execute({ key: "عنصر أرشفة", value: "محتوى يُؤرشف", source: "اختبار" }, "22");
  const arc = registry.get("archive.manage").execute({ op: "archive", ref_kind: "kb", ref_id: w.data.id, reason: "اختبار" }, "22");
  assert.equal(arc.success, true);
  assert.equal(registry.get("kb.search").execute({ q: "عنصر أرشفة" }, "22").data.results.length, 0);
  const restored = registry.get("archive.manage").execute({ op: "restore", archive_id: arc.data.archives[0].id }, "22");
  assert.equal(restored.success, true);
  assert.equal(registry.get("kb.search").execute({ q: "عنصر أرشفة" }, "22").data.results.length, 1);
});

/* ============ 18) تحمل الأعطال ============ */
test("استثناء الأداة → فشل رشيق منظّم لا يُسقط الإطار", () => {
  const rec = engine.execute({ tool: "reminder.manage", args: { op: "create", text: "بلا وقت", at_ms: -5 } }, "11");
  // الفشل الرشيق (نجاح=false من الأداة) = failed وفق عقود wakil؛ والرفض rejected حصرًا لبوابات السياسات/الموافقة
  assert.equal(rec.status, "failed");
  assert.ok(rec.tool_result.error.includes("وقت التذكير غير صالح"));
});

/* ============ 19) المهام والتخطيط ============ */
test("task.create: بوابة العقد تفرض الموافقة حتى لو أسقطها الوكيل", () => {
  const r = A(11, "أنشئ مهمة: مراجعة تصميم صفحة الهبوط — المسؤول: سارة — الموعد: الخميس");
  assert.equal(r.agent, "task");
  assert.equal(r.pending_approvals.length, 1);
  const appr = r.pending_approvals[0];
  assert.equal(appr.action.tool, "task.create");
  assert.equal(appr.action.args.title, "مراجعة تصميم صفحة الهبوط");
  assert.equal(appr.action.args.assignee, "سارة");
  // تنفيذ مباشر بلا موافقة → رفض حتمي (الوكيل لا يستطيع تجاوز العقد)
  const rec = engine.execute({ tool: "task.create", args: { title: "تجاوز" } }, "11");
  assert.equal(rec.status, "rejected");
  assert.ok(rec.tool_result.error.includes("موافقة"));
});

test("task: موافقة → تنفيذ → تحقق مستقل بقراءة عكسية → مهمة مفتوحة في المخزن", () => {
  const r = A(11, "أنشئ مهمة: اختبار التدفق الكامل");
  const appr = r.pending_approvals[0];
  assert.ok(engine.decideApproval({ approval_id: appr.approval_id, decision: "approved", decided_by: "22" }).ok === false); // صاحب الطلب فقط
  const d = engine.decideApproval({ approval_id: appr.approval_id, decision: "approved", decided_by: "11" });
  assert.equal(d.ok, true);
  const rec = orchestrator.executeApproved(appr.approval_id, "11");
  assert.equal(rec.status, "verified");
  const taskId = rec.tool_result.data.task_id;
  const row = store.getTask(taskId, "11");
  assert.ok(row && row.title === "اختبار التدفق الكامل" && row.status === "open");
  taskIdForTitleTest = taskId;
});
let taskIdForTitleTest = "";

test("task.list: عرض معزول بالمالك — مستخدم آخر لا يرى شيئًا", () => {
  const r = A(11, "مهامي");
  assert.equal(r.agent, "task");
  assert.equal(r.executions.length, 1);
  assert.equal(r.executions[0].status, "verified");
  assert.ok(r.executions[0].tool_result.data.tasks.length >= 1); // الأولى معلقة الموافقة عمدًا (إثبات البوابة)
  const r22 = A(22, "مهامي");
  assert.equal(r22.executions[0].tool_result.data.tasks.length, 0);
});

test("task.update: تحديث بالمطابقة العنوانية + موافقة + قراءة عكسية", () => {
  const r = A(11, "أنجز المهمة: اختبار التدفق الكامل");
  assert.equal(r.pending_approvals.length, 1);
  assert.equal(r.pending_approvals[0].action.tool, "task.update");
  assert.equal(r.pending_approvals[0].action.args.task_id, taskIdForTitleTest);
  const d = engine.decideApproval({ approval_id: r.pending_approvals[0].approval_id, decision: "approved", decided_by: "11" });
  assert.equal(d.ok, true);
  const rec = orchestrator.executeApproved(r.pending_approvals[0].approval_id, "11");
  assert.equal(rec.status, "verified");
  assert.equal(rec.tool_result.data.status, "done");
  // تنفيذ بلا موافقة → رفض حتمي من المحرك
  const noAppr = engine.execute({ tool: "task.update", args: { task_id: taskIdForTitleTest, status: "open" } }, "11");
  assert.equal(noAppr.status, "rejected");
  // حالة غير صالحة → فشل رشيق من الأداة نفسها
  const bad = registry.get("task.update").execute({ task_id: taskIdForTitleTest, status: "deleted" }, "11");
  assert.equal(bad.success, false);
  assert.ok(bad.error.includes("حالة غير صالحة"));
});

test("planning: خطة تقريرية بلا أي إجراء مقترح", () => {
  const r = A(11, "خطط لإطلاق الإصدار القادم من يجيب");
  assert.equal(r.agent, "planning");
  assert.equal(r.proposed_actions.length, 0);
  assert.equal(r.pending_approvals.length, 0);
  assert.equal(r.executions.length, 0);
  assert.ok(r.reply.includes("خطة مقترحة"));
  assert.ok(r.reply.includes("التهيئة"));
});

/* ============ 20) إصلاحات المراجعة v3.0 — الملكية والخصوصية وسلامة التحقق ============ */
test("v3: kb.write يُتحقق منه الآن بالقراءة العكسية (كان يُعلن فشلًا دائمًا)", () => {
  const rec = engine.execute({ tool: "kb.write", args: { key: "مفتاح v3", value: "قيمة v3" } }, "11");
  assert.equal(rec.status, "verified");
  assert.ok(rec.verified.checks.some((c) => c.includes("إعادة قراءة")));
});

test("v3: audit.query لا يكشف نشاط المستخدمين الآخرين", () => {
  const r33 = A(33, "أنشئ مهمة: سر كارول");
  assert.equal(r33.pending_approvals.length, 1);
  const ev = A(11, "سجل التدقيق").executions[0].tool_result.data.events;
  assert.ok(Array.isArray(ev));
  assert.ok(ev.every((e) => e.actor === "11"));
  assert.ok(!JSON.stringify(ev).includes("سر كارول"));
});

test("v3: verify.history مقيد بمالك سجل التنفيذ", () => {
  const r11 = A(11, "إحصائيات");
  const job = r11.executions[0].job_id;
  const r22 = A(22, "نتائج التحقق " + job);
  assert.equal(r22.executions[0].status, "failed");
  const mine = A(11, "نتائج التحقق " + job);
  assert.equal(mine.executions[0].status, "verified");
});

test("v3: إشعار متبادل يُتحقق منه من مخزن المستلم", () => {
  const rec = engine.execute({ tool: "notification.manage", args: { op: "send", to_user_id: "22", text: "مراجعة المستند" } }, "11");
  assert.equal(rec.status, "verified");
  assert.ok(rec.verified.checks.some((c) => c.includes("المستلم")));
});

test("v3: استيراد متكرر يُتحقق منه بمعرفات كل استيراد", () => {
  const imp = (key) => {
    const r = A(11, 'استورد إلى المعرفة: ```json\n[{"key":"' + key + '","value":"v"}]\n```');
    assert.equal(r.pending_approvals.length, 1);
    const appr = r.pending_approvals[0];
    assert.ok(engine.decideApproval({ approval_id: appr.approval_id, decision: "approved", decided_by: "11" }).ok);
    return orchestrator.executeApproved(appr.approval_id, "11");
  };
  assert.equal(imp("مفتاح1").status, "verified");
  assert.equal(imp("مفتاح2").status, "verified");
});

test("v3: أرشفة مستند تحفظ محتواه الفعلي وتستعيده", () => {
  const d = registry.get("doc.create").execute({ title: "خطة v3", content: "سطر أول\nسطر ثانٍ مهم" }, "11");
  const arc = registry.get("archive.manage").execute({ op: "archive", ref_kind: "doc", ref_id: d.data.document.id }, "11");
  assert.equal(arc.success, true);
  const arcRow = store.listArchives("11", 5)[0];
  assert.ok(arcRow.content.includes("سطر ثانٍ مهم"));
  const restored = registry.get("archive.manage").execute({ op: "restore", archive_id: arc.data.archives[0].id }, "11");
  assert.equal(restored.success, true);
  const docs = store.listDocs("11", 5);
  const doc = store.getDoc(docs[0].id, "11");
  assert.ok(fs.readFileSync(doc.path, "utf8").includes("سطر ثانٍ مهم"));
});

test("v3: ترجمة إلى لغة النص نفسه لا تنتج لغة خاطئة", () => {
  const r = registry.get("translate.run").execute({ text: "Hello there", to: "en" });
  assert.equal(r.success, true);
  assert.equal(r.data.mode, "same");
  assert.equal(r.data.text, "Hello there");
});

test("v3: حد الموافقات المعلقة يمنع إغراق المخزن", () => {
  for (let i = 0; i < 20; i++) A(11, "صدّر الذاكرة");
  assert.equal(store.countPendingApprovals("11"), 20);
  const r = A(11, "صدّر الذاكرة");
  assert.equal(r.pending_approvals.length, 0);
  assert.ok(r.reply.includes("حد الموافقات"));
});

test("v3: تنظيف الموافقات المنتهية يحدث في المسح", () => {
  const r = A(22, "صدّر الذاكرة");
  const id = r.pending_approvals[0].approval_id;
  store.updateApprovalStatus(id, "executed");
  store.db.prepare("UPDATE approvals SET created_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(id);
  const n = store.cleanupApprovals(new Date().toISOString());
  assert.ok(n >= 1);
});

test("v3: حد معدل agent:run يحمي الخادم من الإغراق", () => {
  const handlers = {};
  const emitted = [];
  const fake = { user: { id: 11 }, emit: (ev, pl) => emitted.push({ ev, pl }), on: (ev, fn) => { handlers[ev] = fn; } };
  rt.attach(fake);
  for (let i = 0; i < 25; i++) handlers["agent:run"]({ text: "مرحبا" });
  const rl = emitted.find((x) => x.ev === "agent:reply" && String(x.pl && x.pl.reply).includes("كثير من طلبات"));
  assert.ok(rl);
});

/* ============ 21) وكيل الجدولة (P1-4) ============ */
test("scheduling: بوابة العقد تفرض الموافقة على الجدولة", () => {
  const r = A(22, "جدول مهمة: مراجعة بوابة الجدولة بعد دقيقتين");
  assert.equal(r.agent, "scheduling");
  assert.equal(r.pending_approvals.length, 1);
  const appr = r.pending_approvals[0];
  assert.equal(appr.action.tool, "schedule.manage");
  assert.ok(appr.action.args.at_ms > Date.now());
  // تنفيذ مباشر بلا موافقة → رفض حتمي
  const rec = engine.execute({ tool: "schedule.manage", args: appr.action.args }, "22");
  assert.equal(rec.status, "rejected");
  assert.ok(rec.tool_result.error.includes("موافقة"));
});

test("scheduling: موافقة → تخزين دائم → استحقاق → تنفيذ عبر المحرك (مهمة تُنشأ فعلًا)", () => {
  const r = A(22, "جدول مهمة: تدفق الجدولة الكامل بعد دقيقتين");
  const appr = r.pending_approvals[0];
  assert.ok(engine.decideApproval({ approval_id: appr.approval_id, decision: "approved", decided_by: "33" }).ok === false);
  assert.equal(engine.decideApproval({ approval_id: appr.approval_id, decision: "approved", decided_by: "22" }).ok, true);
  const rec = orchestrator.executeApproved(appr.approval_id, "22");
  assert.equal(rec.status, "verified"); // قراءة عكسية من المخزن
  const schedId = rec.tool_result.data.schedules[0].id;
  const stored = store.getSchedule(schedId, "22");
  assert.ok(stored && stored.status === "pending");
  assert.ok(JSON.parse(stored.action_json).tool === "task.create");
  // محاكاة مرور الوقت ثم المسح
  store.db.prepare("UPDATE schedules SET run_at = ? WHERE id = ?").run(Date.now() - 1000, schedId);
  rt.sweep();
  const row = store.getSchedule(schedId, "22");
  assert.ok(["executed", "verified"].includes(row.status));
  const tasks = store.listTasks("22", null, 200);
  assert.ok(tasks.some((t) => t.title === "تدفق الجدولة الكامل"));
});

test("scheduling: الإجراءات غير المسموحة تُرفض من الأداة", () => {
  const r = A(22, "جدول مهمة: تدفق القائمة البيضاء للجدولة بعد دقيقتين");
  const appr = r.pending_approvals[0];
  engine.decideApproval({ approval_id: appr.approval_id, decision: "approved", decided_by: "22" });
  // نستبدل الإجراء الداخلي بأداة خارج القائمة البيضاء قبل التنفيذ — بوابة الأداة ترفض
  const action = { ...appr.action, args: { ...appr.action.args, action: { tool: "audit.query", args: {} } } };
  const rec = engine.execute(action, "22", appr.approval_id);
  assert.equal(rec.status, "failed");
  assert.ok(rec.tool_result.error.includes("غير مسموح للجدولة"));
});

test("scheduling: العرض والإلغاء معزولان بالمالك", () => {
  const r = A(22, "جدول إشعار: مراجعة الجدولة بعد 10 دقائق");
  const appr = r.pending_approvals[0];
  engine.decideApproval({ approval_id: appr.approval_id, decision: "approved", decided_by: "22" });
  const rec = orchestrator.executeApproved(appr.approval_id, "22");
  const schedId = rec.tool_result.data.schedules[0].id;
  // مستخدم آخر لا يلغي جدولة غيره
  assert.equal(registry.get("schedule.manage").execute({ op: "cancel", schedule_id: schedId }, "11").success, false);
  // المالك يلغي
  assert.equal(registry.get("schedule.manage").execute({ op: "cancel", schedule_id: schedId }, "22").success, true);
  const row = store.getSchedule(schedId, "22");
  assert.equal(row.status, "cancelled");
});
