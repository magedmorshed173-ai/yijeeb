"use strict";
/* ============================================================
   بناء بيئة التشغيل الكاملة — نقطة التجميع النهائية لإطار الوكلاء الخادمي — يجيب
   (مقابل wakil core/runtime.py build_runtime مع تكيفات يجيب:
   تخزين دائم، اتصال readonly لقاعدة يجيب، ربط Socket.IO، مجدول تذكيرات)
   ------------------------------------------------------------
   الاستخدام في server.js:
     const { build_runtime } = require("./agents");
     const agents = build_runtime({ dataDir: DATA_DIR, io, pushModule: push, yijeebDbPath: dbPath });
     // داخل io.on("connection", socket => { agents.attach(socket); ... })
   ============================================================ */
const { DatabaseSync } = require("node:sqlite");
const { AgentStore } = require("./execution/store");
const { MemoryEngine } = require("./core/memory");
const { AuditLedger } = require("./core/ledger");
const { IndependentVerifier } = require("./verification/verifier");
const { ToolRegistry } = require("./execution/tools");
const { PolicyGuard } = require("./core/policy");
const { ExecutionEngine } = require("./core/engine");
const { AgentRouter } = require("./core/router");
const { Orchestrator } = require("./core/orchestrator");
const { UserIdentity, ALL_PERMISSIONS, AssistantRequest } = require("./core/models");
const { buildAgents } = require("./agents/registry");
const { AGENTS_CATALOG } = require("./catalog");

const HELP_TEXT = [
  "✦ وكيل يجيب الخادمي — أقدر أساعدك في:",
  "• بحث وتقارير: «ابحث عن …» · «تقرير بحثي عن …» · «تقرير إداري»",
  "• معرفة وذاكرة: «احفظ أن …» · «ماذا تتذكر عني؟» · «ابحث متقدمًا عن …»",
  "• تذكيرات وإشعارات: «ذكّرني بالاجتماع بعد ساعة» · «نبهني: …»",
  "• ترجمة محلية: «ترجم: صباح الخير»",
  "• مستندات وأرشيف: «أنشئ مستند خطة العمل: …» · «أرشف …»",
  "• بيانات ولوحات: «إحصائيات» · «لوحة معلومات» · «سجل التدقيق»",
  "• تصدير/استيراد (بموافقتك): «صدّر الذاكرة» · استيراد JSON",
  "• مسودة رسالة: «مسودة للمحادثة 3: نص» — تُرسل بعد موافقتك وتشفيرك",
  "• مهام وخطط: «أنشئ مهمة: …» · «مهامي» · «أنجز المهمة: …» · «خطط لـ …»",
  "• جدولة: «جدول مهمة: … بعد ساعة» · «جدولاتي» · «ألغِ الجدولة sched_…»",
  "الخصوصية: نص رسائلك المشفرة لا يراه الخادم أبدًا — كل ما سبق يعمل على بياناتك الخاصة أو بيانات وصفية فقط.",
].join("\n");

// مفاتيح لا تصل العميل أبدًا (مسارات خادمية داخلية) — تنظيف قبل أي بث Socket.IO
const SENSITIVE_CLIENT_KEYS = new Set(["path", "exports_dir"]);
function scrubForClient(value) {
  if (Array.isArray(value)) return value.map(scrubForClient);
  if (!value || typeof value !== "object") return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (SENSITIVE_CLIENT_KEYS.has(k)) continue;
    out[k] = scrubForClient(v);
  }
  return out;
}

function build_runtime({ dataDir, io = null, pushModule = null, yijeebDbPath = null, anchorKey = null }) {
  const store = new AgentStore(dataDir);
  const memory = new MemoryEngine(store);
  const ledger = new AuditLedger(store, anchorKey);
  const verifier = new IndependentVerifier();

  // اتصال readonly حصريًا على قاعدة يجيب — لا كتابة ولا محتوى مشفر في أي ناتج
  let yijeeb = { db: null };
  if (yijeebDbPath) {
    try { yijeeb.db = new DatabaseSync(yijeebDbPath, { readOnly: true }); }
    catch { yijeeb.db = null; }
  }

  const ctx = { store, memory, ledger, verifier, push: pushModule, io, yijeeb, emitToUser: null, registry: null, engine: null, guard: null };
  const registry = new ToolRegistry(ctx);
  const guard = new PolicyGuard(registry);
  ctx.registry = registry;
  ctx.guard = guard;

  // هوية المستخدم: كل مستخدم يجيب مصادق يملك مجموعة الصلاحيات كاملة —
  // الحماية الفعلية من العقود (موافقات التصدير/الاستيراد/المسودات) ومن فلاتر المالك في SQL.
  const usersCache = new Map();
  const users = (userId) => {
    const id = String(userId);
    if (!usersCache.has(id)) {
      usersCache.set(id, UserIdentity({ id, name: "مستخدم " + id, permissions: ALL_PERMISSIONS }));
    }
    return usersCache.get(id);
  };

  const engine = new ExecutionEngine({ registry, guard, verifier, ledger, store, users });
  ctx.engine = engine;

  // بث مباشر لمقابس مستخدم بعينه (المسودات/التذكيرات) — بلا تسريب لغيره
  ctx.emitToUser = (userId, event, payload) => {
    if (!io) return;
    for (const [, s] of io.sockets.sockets) {
      if (s.user && String(s.user.id) === String(userId)) s.emit(event, payload);
    }
  };

  const agents = buildAgents();
  const router = new AgentRouter(agents);
  const orchestrator = new Orchestrator({ agents, engine, router, store, memory, helpText: HELP_TEXT });

  ledger.append("system.boot", "system", {
    framework: "yijeeb-agents", agents: Object.keys(agents).length,
    tools: registry.names().length, catalog_implemented: AGENTS_CATALOG.filter((a) => a.kind === "implemented").length,
  });

  /* ---------------- واجهة Socket.IO (لكل مقبس مصادق) ---------------- */
  function attach(socket) {
    const uid = String(socket.user.id);

    // حد معدل لأحداث الوكلاء — بدونها إغراق الخادم بأوامر متزامنة (كتابة/موافقات/سجل)
    function checkAgentRate() {
      const now = Date.now();
      if (!socket._agentWindow || now - socket._agentWindow > 10000) {
        socket._agentWindow = now;
        socket._agentCount = 0;
      }
      socket._agentCount++;
      return socket._agentCount <= 20;
    }
    function rateLimited() {
      socket.emit("agent:reply", { reply: "⚠ كثير من طلبات الوكلاء في وقت قصير — انتظر بضع ثوانٍ ثم أعد المحاولة.", agent: "system" });
    }

    socket.on("agent:run", (payload) => {
      if (!checkAgentRate()) return rateLimited();
      const text = payload && typeof payload.text === "string" ? payload.text.trim().slice(0, 2000) : "";
      if (!text) return;
      try {
        const resp = orchestrator.handle(AssistantRequest({ user_id: uid, message: text, mode: "execute" }));
        socket.emit("agent:reply", scrubForClient(resp));
      } catch (e) {
        socket.emit("agent:reply", { reply: "⚠ خطأ غير متوقع في الإطار: " + (e && e.message), agent: "system" });
      }
    });

    socket.on("agent:approvals", () => {
      socket.emit("agent:approvals", engine.listApprovals(uid, false));
    });

    socket.on("agent:decide", (payload) => {
      if (!checkAgentRate()) return rateLimited();
      const approvalId = payload && String(payload.approval_id || "");
      const decision = payload && payload.decision;
      if (!approvalId || (decision !== "approved" && decision !== "rejected")) return;
      try {
        const d = engine.decideApproval({ approval_id: approvalId, decision, decided_by: uid });
        if (!d.ok) return socket.emit("agent:decision", { ok: false, approval_id: approvalId, reason: d.reason });
        if (decision === "rejected") return socket.emit("agent:decision", { ok: true, approval_id: approvalId, status: "rejected" });
        const rec = orchestrator.executeApproved(approvalId, uid);
        socket.emit("agent:execution", {
          approval_id: approvalId, job_id: rec.job_id, tool: rec.action.tool, status: rec.status,
          data: scrubForClient(rec.tool_result ? rec.tool_result.data : {}), error: rec.tool_result ? rec.tool_result.error : null,
          checks: rec.verified ? rec.verified.checks : [], reasons: rec.verified ? rec.verified.reasons : [],
        });
      } catch (e) {
        // استثناء في التنفيذ لا يُسقط العملية — يُعاد للمستخدم خطأ واضح
        socket.emit("agent:decision", { ok: false, approval_id: approvalId, reason: "خطأ داخلي أثناء التنفيذ: " + (e && e.message) });
      }
    });
  }

  /* ---------------- مجدول التذكيرات + انتهاء الموافقات ---------------- */
  let timer = null;
  function sweep() {
    try {
      // موافقات تجاوزت مهلتها (5 دقائق) → انتهت تلقائيًا
      store.expireStaleApprovals();
      // تنظيف الموافقات المنتهية/المنفذة بعد 24 ساعة — منع نمو الجدول بلا حدود
      store.cleanupApprovals(new Date(Date.now() - 24 * 3600 * 1000).toISOString());
      // تذكيرات مستحقة → إشعار داخلي + دفع ويب + بث للمالك فقط
      const nowMs = Date.now();
      for (const r of store.dueReminders(nowMs)) {
        store.markReminderFired(r.id);
        store.insertNotification({
          id: "notif_" + r.id.replace("rem_", ""), to_user_id: r.user_id,
          text: "⏰ تذكير: " + r.text, due_at: "", sender_id: "reminder", created_at: new Date().toISOString(),
        });
        if (pushModule && pushModule.ready) {
          try {
            const p = pushModule.sendToUser(Number(r.user_id), { title: "يجيب — تذكير", body: r.text, data: { source: "agent-reminder", reminderId: r.id } });
            if (p && p.catch) p.catch(() => { /* الدفع اختياري */ });
          } catch { /* الدفع اختياري */ }
        }
        ctx.emitToUser(r.user_id, "agent:reminder:fired", { reminder_id: r.id, text: r.text });
      }
      // جدولة مستحقة (P1-4) → تنفيذ عبر المحرك نفسه بالموافقة المحفوظة
      for (const job of store.dueSchedules(nowMs)) {
        try {
          const payload = JSON.parse(job.action_json);
          const rec = engine.execute(
            { tool: payload.tool, args: payload.args, summary: payload.summary },
            job.owner_id,
            job.approval_id || "sched_" + job.id,
          );
          store.markScheduleExecuted(job.id, rec.status === "rejected" ? "failed" : rec.status);
          try { ledger.append("schedule.executed", job.owner_id, { schedule_id: job.id, tool: payload.tool, status: rec.status }); } catch { /* */ }
          ctx.emitToUser(job.owner_id, "agent:schedule:fired", { schedule_id: job.id, tool: payload.tool, status: rec.status });
        } catch (e) {
          try {
            store.markScheduleExecuted(job.id, "error");
            ledger.append("schedule.error", "system", { schedule_id: job.id, error: String(e && e.message).slice(0, 200) });
          } catch { /* */ }
        }
      }
    } catch (e) {
      // فشل دورة مسح لا يُسقط الخادم — يُسجل في سجل التدقيق
      try { ledger.append("sweep.error", "system", { error: String(e && e.message).slice(0, 200) }); } catch { /* تجاهل */ }
    }
  }
  function startSweep(intervalMs = 20_000) {
    if (timer) return;
    timer = setInterval(sweep, intervalMs);
    if (timer.unref) timer.unref();
  }
  function stop() {
    if (timer) { clearInterval(timer); timer = null; }
    store.close();
    try { if (yijeeb && yijeeb.db) yijeeb.db.close(); } catch { /* أُغلق سابقًا */ }
  }

  startSweep();

  return { orchestrator, engine, router, registry, ledger, store, memory, attach, sweep, stop, emitToUser: ctx.emitToUser, catalog: AGENTS_CATALOG };
}

module.exports = { build_runtime, HELP_TEXT };
