#!/usr/bin/env bash
# فحص آثار الأسرار الشائعة في الملفات المتابعة — يفشل عند العثور على أي منها
set -euo pipefail
cd "$(dirname "$0")/.."
if git grep -nE 'ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|VERCEL_TOKEN=[^ ]{10,}|BEGIN (RSA|OPENSSH) PRIVATE KEY' -- . ':!server/package-lock.json' >/tmp/secret-scan.txt 2>/dev/null; then
  echo "secret-like string found:" >&2
  cat /tmp/secret-scan.txt >&2
  exit 1
fi
echo "no secrets found"
