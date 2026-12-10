"use strict";
/* وكيل التواصل — مسودات رسائل فقط. الخادم لا يرسل رسائل مشفرة أبدًا ولا يملك
   مفاتيح فك: المسودة تصل العميل بعد موافقة الخادم، ثم يقرر المستخدم في الواجهة
   فيُشفّرها محليًا ويرسلها عبر مسار E2EE الطبيعي (بوابة مزدوجة). */
const { Agent } = require("./base");
const { ProposedAction, AgentOutput } = require("../core/models");

class CommunicationAgent extends Agent {
  constructor() {
    super();
    this.name = "communication";
    this.description = "تحضير مسودات رسائل لمحادثاتك — موافقة خادمية ثم موافقة وتشفير في العميل";
  }

  run(package_, user, rt) {
    void user; void rt;
    const m = package_.request.message;
    // «أرسل مسودة للمحادثة 3: نص» / «مسودة للمحادثة 7: نص»
    const draftMatch = m.match(/(?:مسودة|أرسل مسودة|draft)\s*(?:إلى\s*)?(?:المحادثة|للمحادثة)?\s*#?(\d+)\s*[:：]\s*([\s\S]+)$/i);
    if (draftMatch) {
      const convId = Number(draftMatch[1]);
      const text = draftMatch[2].trim().slice(0, 2000);
      return AgentOutput(this.name,
        "حضّرت مسودة — سأعرضها لك للموافقة، ثم في الواجهة تُشفَّر محليًا وتُرسل عبر مسار E2EE الطبيعي. الخادم لا يرى النص المشفر ولا يرسل رسائل بذاته.", [
        ProposedAction({
          tool: "comm.draft", args: { conversation_id: convId, text },
          summary: "مسودة للمحادثة #" + convId,
          requires_approval: true, // متطلب مزدوج: علم الوكيل + عقد الأداة — الأعلى يُفرض
          approval_reason: "مسودة تواصل تتصل بمحتوى محادثة — موافقة صريحة مرتبطة بالنطاق",
        }),
      ]);
    }
    return AgentOutput(this.name,
      "لتحضير مسودة اذكر رقم المحادثة والنص — مثال: «مسودة للمحادثة 3: مرحبا، كيف الحال؟».\n(الإرسال الفعلي دائمًا من جهازك بعد موافقتك — التشفير طرف-لطرف سليم 100%)", []);
  }
}

module.exports = { CommunicationAgent };
