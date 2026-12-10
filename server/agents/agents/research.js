"use strict";
/* وكيل البحث العميق — بحث موثق في قاعدة المعرفة المسموحة + تقارير بحثية.
   كل قسم يحمل مصدره (kb["source"]) — والعناصر منخفضة الثقة تظهر كما هي
   بلا اختلاق إجابة وسطية. (مقابل wakil agents/research.py) */
const { Agent } = require("./base");
const { ProposedAction, AgentOutput } = require("../core/models");

const COMPARE_TRIGGERS = ["قارن", "مقارنة", "قارن بين", "أيهما أدق", "أيهما أفضل"];
const REPORT_TRIGGERS = ["تقرير بحثي", "أعد تقرير بحثي", "research report"];

class ResearchAgent extends Agent {
  constructor() {
    super();
    this.name = "research";
    this.description = "البحث العميق وإنتاج تقارير موثقة مع إحالات ودرجات ثقة من قاعدة المعرفة";
  }

  run(package_, user, rt) {
    void user; void rt;
    const query = package_.request.message
      .replace(/^(ابحث بحثًا عميقًا|بحث عميق|تقرير بحثي عن|أعد تقرير بحثي عن)\s*/i, "")
      .replace(/^(ابحث|بحث|بحثاً)\s*(عميقًا|عميق)?\s*(عن|في)?\s*/i, "")
      .trim() || package_.request.message.trim();

    const compare = COMPARE_TRIGGERS.some((k) => package_.request.message.includes(k));
    const report = REPORT_TRIGGERS.some((k) => package_.request.message.includes(k));

    const actions = [
      ProposedAction({
        tool: "kb.search",
        args: { q: query, limit: 20, advanced: true },
        summary: "بحث موثق (متقدم) عن: " + query.slice(0, 70),
      }),
    ];

    if (report) {
      actions.push(ProposedAction({
        tool: "report.generate",
        args: {
          title: "تقرير بحثي: " + query.slice(0, 80),
          sections: [
            { heading: "السؤال البحثي", body: query },
            { heading: "المصادر المتاحة في قاعدة المعرفة", body: "تُملأ من نتائج kb.search أعلاه — كل مصدر يُستشهد بـ kb[\"source\"]." },
            { heading: "النتائج ودرجات الثقة", body: compare ? "مقارنة بين المصادر مع تمييز العناصر منخفضة الثقة كـ«غير مؤكدة»." : "نتائج مرتبة بدرجة الثقة." },
            { heading: "الحدود", body: "النتائج مقصورة على قاعدة معرفة المستخدم المحلية — لا مصادر خارجية في v1 (بوابة integration.health)." },
          ],
        },
        summary: "تقرير بحثي موثق عن: " + query.slice(0, 70),
        requires_approval: false,
        approval_reason: "",
      }));
    }

    return AgentOutput(this.name,
      (compare ? "سأقارن بين المصادر المتاحة مع إحالة كل نتيجة إلى مصدرها.\n"
               : report ? "سأجمع النتائج الموثقة في تقرير بأقسام ومصادر مستشهد بها.\n"
                        : "سأبحث في قاعدة معرفتك الموثقة (بلا مصادر خارجية).\n"),
      actions);
  }
}

module.exports = { ResearchAgent };
