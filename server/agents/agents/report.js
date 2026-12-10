"use strict";
/* وكيل التقارير — تقارير منظمة بأقسام تُخزن مستندًا موقّعًا وتُلخص في قاعدة المعرفة. */
const { Agent } = require("./base");
const { ProposedAction, AgentOutput } = require("../core/models");

class ReportAgent extends Agent {
  constructor() {
    super();
    this.name = "report";
    this.description = "إنتاج تقارير منظمة بأقسام وملخصات وتوصيات";
  }

  run(package_, user, rt) {
    void user; void rt;
    const m = package_.request.message;
    const titleMatch = m.match(/(?:تقرير|report)\s*(?:عن|حول|about)?\s*[:：]?\s*(.+)$/i);
    const topic = (titleMatch ? titleMatch[1] : m.replace(/^(أعد|أنشئ|جهز|توليد)\s*(تقرير|report)\s*/i, ""))
      .replace(/^(عن|حول|about)\s*/i, "").trim().slice(0, 100) || "دوري";
    const adminStyle = /إداري|أداء|شامل|دوري/.test(m);
    return AgentOutput(this.name, "سأبني تقريرًا بأقسام منظمة ويُخزن مستندًا موقّعًا ببصمة هوية.", [
      ProposedAction({
        tool: "report.generate",
        args: {
          title: "تقرير: " + topic,
          sections: adminStyle
            ? [
                { heading: "النطاق", body: "تقرير عن: " + topic },
                { heading: "المؤشرات الوصفية", body: "تُملأ من data.query/analytics.summary — عدود وتوقيتات بلا أي محتوى رسائل." },
                { heading: "الملاحظات", body: "قابلة للتوسيع من قاعدة معرفة المستخدم (kb.search)." },
                { heading: "التوصيات", body: "تُصاغ من النتائج المذكورة أعلاه." },
              ]
            : [
                { heading: "الموضوع", body: topic },
                { heading: "الملخص", body: "يُبنى من نتائج البحث في قاعدة المعرفة." },
                { heading: "التوصيات", body: "خطوات تالية مقترحة." },
              ],
        },
        summary: "تقرير: " + topic.slice(0, 60),
      }),
    ]);
  }
}

module.exports = { ReportAgent };
