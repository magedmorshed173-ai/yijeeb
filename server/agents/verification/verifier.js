"use strict";
/* المدقق المستقل (IndependentVerifier) — ثقة مبنية على أدلة، لا على «success=true».
   يحكم على الأدلة التي ينتجها probe لكل أداة: لقطات، قراءات عكسية من المخزن،
   إيصالات، وبصمات هوية المستندات. أي دليل فاشل = رفض النتيجة كاملة.
   (نقل حرفي لعقود wakil verification/verifier.py — فرع document_identity مضمّن) */
const { VerificationVerdict } = require("../core/models");

class IndependentVerifier {
  verify(action, result, evidence, contract) {
    const checks = [];
    const reasons = [];

    if (!result || !result.success) {
      const err = (result && result.error) || "نتيجة غير معروفة";
      return VerificationVerdict({ valid: false, checks, reasons: ["فشل التنفيذ: " + err], status: "failed" });
    }

    if (!evidence || !evidence.length) {
      reasons.push("لا توجد أدلة مستقلة على التنفيذ");
    }

    for (const art of evidence || []) {
      if (art.kind === "snapshot") {
        const rowCount = art.payload && art.payload.row_count;
        checks.push(art.description + (rowCount != null ? " (" + rowCount + " سجل)" : ""));
      } else if (art.kind === "readback") {
        if (art.payload && art.payload.found === true) checks.push(art.description);
        else reasons.push(art.description);
      } else if (art.kind === "document_identity") {
        if (art.payload && art.payload.match === true) checks.push("هوية المستند مطابقة: " + art.description);
        else reasons.push("هوية المستند غير مطابقة: " + art.description);
      } else if (art.kind === "receipt") {
        checks.push(art.description);
      } else {
        checks.push("دليل (" + art.kind + "): " + art.description);
      }
    }

    const valid = reasons.length === 0 && checks.length > 0;
    return VerificationVerdict({ valid, checks, reasons, status: valid ? "verified" : "failed" });
  }
}

module.exports = { IndependentVerifier };
