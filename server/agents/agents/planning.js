"use strict";
/* وكيل التخطيط — تقسيم الأهداف إلى خطة مرحلية قابلة للتنفيذ (تقريري بلا تنفيذ).
   لا يلمس أي أداة كتابة: رد نصي فقط، وتحويل المراحل إلى مهام يتم
   عبر وكيل المهام بطلب لاحق من المستخدم («أنشئ مهمة: …»).
   (نقل wakil agents/planning.py) */
const { Agent } = require("./base");
const { AgentOutput } = require("../core/models");

class PlanningAgent extends Agent {
  constructor() {
    super();
    this.name = "planning";
    this.description = "تحويل الأهداف إلى خطط مرحلية قابلة للتنفيذ — تقريري بلا تنفيذ";
  }

  run(package_, user, rt) {
    void user; void rt;
    const goal = package_.request.message.trim();
    return AgentOutput(
      this.name,
      "خطة مقترحة (قابلة للتعديل):\n"
      + "الهدف: " + goal.slice(0, 100) + "\n"
      + "1. التهيئة — تحديد النطاق والمعايير والتبعيات.\n"
      + "2. البناء — تنفيذ على دفعات قابلة للقياس مع مراجعة بعد كل دفعة.\n"
      + "3. التحقق — اختبارات شاملة + مراجعة أمنية وخصوصية.\n"
      + "4. الإطلاق — نشر تدريجي ومراقبة مؤشرات الأداء.\n"
      + "5. التحسين — جمع الملاحظات وتحديث الخطة دوريًا.\n"
      + "لتحويل أي مرحلة إلى مهام، قل: «أنشئ مهمة: …».",
    );
  }
}

module.exports = { PlanningAgent };
