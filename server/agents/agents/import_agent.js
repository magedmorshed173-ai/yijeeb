"use strict";
/* وكيل الاستيراد — استيراد عناصر JSON إلى قاعدة معرفة/ذاكرة المستخدم.
   موافقة إلزامية من العقد + تحقق مخطط لكل عنصر + حد أقصى. */
const { Agent } = require("./base");
const { AgentOutput, ProposedAction } = require("../core/models");

class ImportAgent extends Agent {
  constructor() {
    super();
    this.name = "import_agent";
    this.description = "استيراد عناصر JSON إلى قاعدة معرفتك أو ذاكرتك — موافقة + تحقق مخطط";
  }

  run(package_, user, rt) {
    void user; void rt;
    const m = package_.request.message;
    const kind = /ذاكر|memory/i.test(m) ? "memory" : "kb";
    // استخراج أول مصفوفة JSON من الرسالة (كتلة كود أو نص مباشر)
    const jsonMatch = m.match(/```(?:json)?\s*([\s\S]*?)```/) || m.match(/(\[\s*\{[\s\S]*\}\s*\])/);
    if (!jsonMatch) {
      return AgentOutput(this.name,
        "للاستيراد أرفق مصفوفة JSON — مثال:\n```json\n[{\"key\": \"موعد الفريق\", \"value\": \"كل أحد 10 صباحًا\"}]\n```\n(للذاكرة استخدم {\"kind\": \"personal\", \"content\": \"…\"} واذكر كلمة «ذاكرة» في الطلب).", []);
    }
    let items;
    try { items = JSON.parse(jsonMatch[1]); }
    catch (e) {
      return AgentOutput(this.name, "تعذر تحليل JSON: " + e.message + " — صحّف المصفوفة وأعد المحاولة.", []);
    }
    if (!Array.isArray(items)) {
      return AgentOutput(this.name, "الاستيراد يقبل مصفوفة عناصر [ … ] فقط.", []);
    }
    return AgentOutput(this.name,
      "سأستورد " + items.length + " عنصرًا إلى «" + kind + "» بعد تحقق مخطط لكل عنصر (حد 5000 عنصر).\nهذا الإجراء يتطلب موافقتك الصريحة.", [
      ProposedAction({
        tool: "import.data", args: { kind, items },
        summary: "استيراد " + items.length + " عنصرًا إلى " + kind,
        requires_approval: true,
        approval_reason: "استيراد بيانات إلى حسابك — موافقة مرتبطة بالنطاق",
      }),
    ]);
  }
}

module.exports = { ImportAgent };
