"use strict";
/* وكيل التحليلات — تحليل وصف متقدم من بيانات الخادم العامة (عدود/توقيت) بلا محتوى. */
const { Agent } = require("./base");
const { AgentOutput, ProposedAction } = require("../core/models");

class AnalyticsAgent extends Agent {
  constructor() {
    super();
    this.name = "analytics";
    this.description = "تحليلات وصفية: اتجاهات وتوزيعات من بيانات الخادم العامة (بلا أي محتوى رسائل)";
  }

  run(package_, user, rt) {
    void user; void rt;
    return AgentOutput(this.name,
      "سأجمع الإحصاءات الوصفية (المستخدمون/المحادثات/الرسائل/ساعة الذروة — توقيتات فقط). حدود التصميم: التحليلات الخادمية لا ترى نص الرسائل المشفرة أبدًا؛ تحليل المحتوى يتم في جهازك عبر المساعد العميلي.", [
      ProposedAction({ tool: "analytics.summary", args: {}, summary: "إحصاءات وصفية عامة" }),
      ProposedAction({ tool: "data.query", args: { dataset: "messages_daily" }, summary: "اتجاه الرسائل اليومي (30 يومًا)" }),
    ]);
  }
}

module.exports = { AnalyticsAgent };
