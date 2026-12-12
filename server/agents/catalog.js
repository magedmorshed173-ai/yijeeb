"use strict";
/* كاتالوج الوكلاء الخادميين — مرجع واحد لما هو منفَّذ وما هو مخطط.
   (نفس نمط wakil agents/catalog.py) */

const AGENTS_CATALOG = [
  { name: "research", kind: "implemented", description: "البحث العميق والتقارير الموثقة مع مصادر مستشهد بها" },
  { name: "search", kind: "implemented", description: "البحث السريع والمتقدم في قاعدة المعرفة الشخصية" },
  { name: "translation", kind: "implemented", description: "الترجمة المحلية عربية↔إنجليزية بكشف لغة قواعدي" },
  { name: "memory", kind: "implemented", description: "الذاكرة الشخصية والتفضيلات — معزولة بكل مستخدم" },
  { name: "reminder", kind: "implemented", description: "التذكيرات الخادمية الدائمة مع إشعار عند الاستحقاق" },
  { name: "document", kind: "implemented", description: "مستندات Markdown موقعة ببصمة هوية SHA-256" },
  { name: "report", kind: "implemented", description: "تقارير منظمة بأقسام تُخزن مستندًا وتُلخص في المعرفة" },
  { name: "notification", kind: "implemented", description: "الإشعارات الشخصية + دفع ويب — والمتبادل يتطلب اشتراك محادثة" },
  { name: "communication", kind: "implemented", description: "مسودات رسائل ببوابة مزدوجة (خادم ثم عميل مشفر)" },
  { name: "archive", kind: "implemented", description: "الأرشفة والاسترجاع المعزول بكل مستخدم" },
  { name: "policy", kind: "implemented", description: "شرح السياسات والعقود (تقريري — لا تنفيذ)" },
  { name: "verifier", kind: "implemented", description: "نتائج التحقق والأدلة (تقريري — لا تنفيذ)" },
  { name: "audit", kind: "implemented", description: "سلامة سجل التدقيق والارتكازات (تقريري — لا تنفيذ)" },
  { name: "integration", kind: "implemented", description: "بوابة صحة الخدمات (قراءة فقط — لا مكالمات خارجية في v1)" },
  { name: "data", kind: "implemented", description: "استعلامات وصفية بقائمة بيضاء على اتصال readonly" },
  { name: "analytics", kind: "implemented", description: "إحصاءات واتجاهات وصفية (بلا محتوى رسائل أبدًا)" },
  { name: "dashboard", kind: "implemented", description: "لحظة حالة الإطار + سلامة السجل" },
  { name: "export", kind: "implemented", description: "تصدير JSON موقّع — موافقة إلزامية من العقد" },
  { name: "import_agent", kind: "implemented", description: "استيراد JSON مع تحقق مخطط — موافقة إلزامية من العقد" },
  { name: "task", kind: "implemented", description: "المهام: إنشاء وتحديث وعرض في agents.db — موافقة إلزامية على أي كتابة" },
  { name: "planning", kind: "implemented", description: "خطط مرحلية للأهداف (تقريري — التحويل لمهام عبر وكيل المهام)" },
  { name: "scheduling", kind: "implemented", description: "جدولة إجراءات مستقبلية بموافقة مرتبطة — تنفيذ آمن عند الاستحقاق عبر المحرك" },
  // مخطط للمراحل القادمة:
  { name: "conversation", kind: "planned", description: "المحادثة العامة — تغطيها حاليًا بطاقة الإرشاد والمساعد العميلي" },
  { name: "writing", kind: "planned", description: "الكتابة وإعادة الصياغة — تغطيها حاليًا أدوات المساعد العميلي" },
];

function implementedAgents() {
  return AGENTS_CATALOG.filter((a) => a.kind === "implemented").map((a) => a.name);
}

module.exports = { AGENTS_CATALOG, implementedAgents };
