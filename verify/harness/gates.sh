#!/usr/bin/env bash
# Machine gates run BY THE VERIFIER (not trusted on the repo's word). Each step prints its own
# exit code. Never aborts early — we want every gate's real result.
set +e
cd "$(dirname "$0")/../.." || exit 1   # repo root, from verify/harness/
run() { echo "===== $1 ====="; shift; "$@"; echo "----- exit: $? -----"; }

run "typecheck"      npm run --silent typecheck
run "lint"           npm run --silent lint
run "format:check"   npm run --silent format:check
run "i18n:check"     npm run --silent i18n:check
run "check:privacy"  npm run --silent check:privacy
run "docs:tools"     node scripts/gen-tools-doc.mjs
run "docs:diff"      git diff --exit-code docs/TOOLS.md
run "build"          npm run --silent build
echo "===== ALL GATES DONE ====="
