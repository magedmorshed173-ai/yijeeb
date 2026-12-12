"use strict";
/* تدفق: شرح السياسات → تتبع التحقق المستقل بالأدلة */
const { makeEnv, decideAndExecute } = require("./_env");

const env = makeEnv();
env.hr("1) تنفيذ آمن لجمع سجل تنفيذ");
const r1 = env.run("11", "إحصائيات");
env.show(r1);
const jobId = r1.executions[0].job_id;

env.hr("2) شرح عقد أداة — صلاحيتها ومتطلب الموافقة (بلا أي تنفيذ)");
env.show(env.run("11", "سياسة export.data"));

env.hr("3) تتبع التحقق المستقل لسجل التنفيذ السابق");
env.show(env.run("11", "نتائج التحقق " + jobId));

env.hr("4) بوابة الموافقة الحتمية — محاولة تصدير بلا موافقة تُرفض، ثم بموافقة تتحقق");
const rec = env.rt.engine.execute({ tool: "export.data", args: { kind: "memory" } }, "11");
console.log("[" + rec.status + "] " + (rec.tool_result.error || "تنفيذ مباشر بلا موافقة!"));
const resp = env.run("11", "صدّر المعرفة");
const rec2 = decideAndExecute(env.rt, "11", resp.pending_approvals[0].approval_id);
console.log("[" + rec2.status + "] export.data بعد الموافقة الصريحة — أدلة: " + rec2.verified.checks.length);

env.cleanup();
