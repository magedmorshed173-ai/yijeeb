"use strict";
/* المنسق (Orchestrator) — واجهة الدخول الوحيدة للمنظومة.
   يستقبل طلبًا، يوجهه للوكيل الأنسب، ثم يدير دورة الحياة الكاملة:
   سياسات → (موافقة إن لزم) → تنفيذ → تحقق مستقل → سجل تدقيق → ردّ منظم.
   (نفس عقود wakil core/orchestrator.py مع بطاقة إرشاد بلا وكيل محادثة) */
const { AgentRuntime, AssistantResponse, AssistantMode } = require("./models");

class Orchestrator {
  constructor({ agents, engine, router, store, memory, helpText }) {
    this.agents = agents;
    this.engine = engine;
    this.router = router;
    this.store = store;
    this.memory = memory;
    this.helpText = helpText;
  }

  handle(request) {
    const user = this.engine.users(request.user_id);
    if (!user) return AssistantResponse({ reply: "مستخدم غير معروف.", agent: "system" });

    const chain = this.router.route(request.message);
    const agent = chain.map((n) => this.agents[n]).find(Boolean);
    if (!agent) {
      // لا وكيل مطابق — بطاقة إرشاد تعرض القدرات (دور وكيل المحادثة في wakil)
      return AssistantResponse({ reply: this.helpText, agent: "guidance" });
    }

    const rt = AgentRuntime({
      engine: this.engine, guard: this.engine.guard, verifier: this.engine.verifier,
      ledger: this.engine.ledger, store: this.store, memory: this.memory, router: this.router,
    });

    const out = agent.run(
      { request, get message() { return request.message; } },
      user, rt,
    );

    const response = AssistantResponse({
      reply: out.reply_text, agent: out.agent,
      proposed_actions: [...out.proposed_actions],
    });

    if (request.mode !== AssistantMode.EXECUTE) return response;

    // وضع التنفيذ: تنفيذ فوري أو طلب موافقة أو رفض حتمي
    // حد الإجراءات المقترحة في الطلب الواحد — وكيل شارد لا يستطيع إغراق المخزن
    const actions = out.proposed_actions.slice(0, 5);
    const summaryParts = [];
    if (out.proposed_actions.length > actions.length) {
      summaryParts.push("⚠ اقتُصر الطلب على 5 إجراءات — أعد صياغة الباقي في طلب منفصل");
    }
    for (const action of actions) {
      const decision = this.engine.guard.decide(action.tool, user, action.args);
      if (!decision.allowed) {
        const rec = this.engine.execute(action, user.id);
        response.executions.push(rec);
        summaryParts.push("✗ رُفض «" + action.tool + "»: " + ((rec.tool_result && rec.tool_result.error) || ""));
        continue;
      }
      if (action.requires_approval || decision.requires_approval) {
        // الموافقة إلزامية إذا طلبها الوكيل أو قررها العقد الحتمي —
        // وكيل خاطئ لا يستطيع تجاوز متطلب العقد بإسقاط علمه.
        const appr = this.engine.registerApproval(action, user.id);
        if (!appr) {
          summaryParts.push("⚠ حد الموافقات المعلقة (20) — أدر قائمة موافقاتك أولًا");
          continue;
        }
        response.pending_approvals.push(appr);
        summaryParts.push("⏳ بانتظار موافقتك: " + (action.summary || action.tool));
        continue;
      }
      const rec = this.engine.execute(action, user.id);
      response.executions.push(rec);
      if (rec.status === "verified") {
        summaryParts.push("✓ تم تنفيذ «" + rec.action.tool + "» والتحقق منه مستقلًا");
        const toolDef = this.engine.registry.get(rec.action.tool);
        if (toolDef && rec.tool_result && rec.tool_result.success) {
          for (const key of toolDef.contract.result_display) {
            const val = rec.tool_result.data[key];
            if (val != null) summaryParts.push("   • " + key + ": " + (typeof val === "object" ? JSON.stringify(val) : val));
          }
        }
      } else if (rec.status === "rejected") {
        summaryParts.push("✗ رُفض «" + rec.action.tool + "»: " + ((rec.tool_result && rec.tool_result.error) || ""));
      } else {
        summaryParts.push("⚠ فشل «" + rec.action.tool + "» ولم يجتز التحقق المستقل");
      }
    }

    if (summaryParts.length) {
      response.reply = (out.reply_text ? out.reply_text + "\n" : "") + summaryParts.join("\n");
    }
    return response;
  }

  executeApproved(approvalId, actorId) {
    // المنطق الحتمي (قرار معتمد + صاحب الطلب فقط) في المحرك نفسه — هنا تفويض صرف
    return this.engine.executeApproved(approvalId, actorId);
  }
}

module.exports = { Orchestrator };
