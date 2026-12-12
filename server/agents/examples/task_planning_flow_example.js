"use strict";
/* تدفق: مهام مع موافقة إلزامية → تحديث حالة → عرض معزول بكل مستخدم → خطة تقريرية */
const { makeEnv, decideAndExecute } = require("./_env");

const env = makeEnv();
env.hr("1) إنشاء مهمة — موافقة إلزامية من العقد");
const r1 = env.run("11", "أنشئ مهمة: مراجعة تصميم صفحة الهبوط — المسؤول: سارة — الموعد: الخميس");
env.show(r1);

env.hr("2) الموافقة ثم التنفيذ المتحقق مستقلًا");
const rec1 = decideAndExecute(env.rt, "11", r1.pending_approvals[0].approval_id);
console.log("   [" + rec1.status + "] " + rec1.action.tool + " → task_id=" + rec1.tool_result.data.task_id);

env.hr("3) عرض المهام — معزول بكل مستخدم");
env.show(env.run("11", "مهامي"));
env.show(env.run("22", "مهامي")); // لن يرى شيئًا

env.hr("4) تحديث حالة المهمة بالمطابقة العنوانية — بموافقة");
const r4 = env.run("11", "أنجز المهمة: مراجعة تصميم صفحة الهبوط");
env.show(r4);
const rec4 = decideAndExecute(env.rt, "11", r4.pending_approvals[0].approval_id);
console.log("   [" + rec4.status + "] " + rec4.action.tool + " → status=" + rec4.tool_result.data.status);

env.hr("5) خطة تقريرية لهدف — بلا أي تنفيذ");
env.show(env.run("11", "خطط لإطلاق الإصدار القادم من يجيب"));

env.cleanup();
