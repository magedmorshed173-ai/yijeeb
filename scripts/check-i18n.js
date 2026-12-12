"use strict";
/* فحص اكتمال مفاتيح i18n في العميل — يفشل إن وُجد مفتاح مستخدم غير معرّف في إحدى اللغات */
const fs = require("fs");
const path = require("path");

const appDir = path.join(__dirname, "..", "app");
const files = ["app.js", "assistant.js", "agents.js", "index.html"];
const used = new Set();
for (const f of files) {
  const s = fs.readFileSync(path.join(appDir, f), "utf8");
  for (const m of s.matchAll(/\b(?:t|T)\(\s*"([A-Za-z0-9_]+)"/g)) used.add(m[1]);
  for (const m of s.matchAll(/data-i18n(?:-ph)?="([A-Za-z0-9_]+)"/g)) used.add(m[1]);
}
const src = fs.readFileSync(path.join(appDir, "i18n.js"), "utf8");
const dicts = {};
for (const lang of ["ar", "en", "fr"]) {
  const start = src.indexOf(lang + ": {");
  const end = src.indexOf("\n  },", start);
  const body = src.slice(start, end);
  const keys = new Set();
  for (const m of body.matchAll(/(?:^|\n)\s{4}([A-Za-z0-9_]+):/g)) keys.add(m[1]);
  for (const m of body.matchAll(/,\s*([A-Za-z0-9_]+):\s*(?:"|\(|`)/g)) keys.add(m[1]);
  dicts[lang] = keys;
}
let bad = false;
for (const lang of ["ar", "en", "fr"]) {
  const miss = [...used].filter((k) => !dicts[lang].has(k)).sort();
  if (miss.length) { bad = true; console.error(`[i18n] missing in ${lang}:`, miss.join(", ")); }
}
console.log(`[i18n] used=${used.size} ar=${dicts.ar.size} en=${dicts.en.size} fr=${dicts.fr.size}`);
if (bad) process.exit(1);
console.log("[i18n] OK");
