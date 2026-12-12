"use strict";
/* تدفق: تصدير ببيان موافقة كامل → استيراد بتحقق مخطط → قراءة عكسية مستقلة */
const { makeEnv, decideAndExecute } = require("./_env");

const env = makeEnv();
env.rt.registry.get("memory.manage").execute({ op: "remember", content: "أفضل الاجتماعات صباحًا" }, "11");

env.hr("1) طلب تصدير الذاكرة → بطاقة موافقة (تنتهي بعد 5 دقائق)");
const resp = env.run("11", "صدّر الذاكرة");
env.show(resp);
const apprId = resp.pending_approvals[0].approval_id;

env.hr("2) مستخدم آخر يحاول اعتماد طلب غيره → رفض حتمي");
const d = env.rt.engine.decideApproval({ approval_id: apprId, decision: "approved", decided_by: "22" });
console.log(d.ok ? "✓ (غير متوقع!)" : "✗ رُفض: " + d.reason);

env.hr("3) صاحب الطلب يعتمد → تنفيذ → تحقق بالبصمة وإعادة القراءة");
const rec = decideAndExecute(env.rt, "11", apprId);
env.show({ reply: "", executions: [rec], pending_approvals: [] });

env.hr("4) استيراد JSON بموافقة + تحقق مخطط لكل عنصر");
const resp2 = env.run("11", `استورد إلى المعرفة:
\`\`\`json
[{"key": "معلومة مستوردة", "value": "قيمتها هنا"}]
\`\`\``);
const rec2 = decideAndExecute(env.rt, "11", resp2.pending_approvals[0].approval_id);
env.show({ reply: "", executions: [rec2], pending_approvals: [] });

env.cleanup();
