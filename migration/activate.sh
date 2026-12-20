#!/usr/bin/env bash
set -euo pipefail
set +x
cd "$(dirname "$0")/.."
export VERCEL_TELEMETRY_DISABLED=1
vc() { npx --yes vercel@69.6.0 "$@" --scope shubhamnegi4s-projects; }
deploy() { vc redeploy grobot-kappa.vercel.app --environment production; }
rollback() {
  vc env remove GROBOT_AWS_CONFIG --environment production --project grobot --confirm-name GROBOT_AWS_CONFIG
  deploy
}
if [[ "${1:-}" == "--rollback" ]]; then rollback; exit; fi
file="$1"
[[ -f "$file" ]] || { echo "Missing private credentials file"; exit 1; }
IFS= read -r -p 'Paste the VERIFIED configuration JSON from CloudShell: ' config </dev/tty
printf '%s' "$config" | node -e '
const cfg=JSON.parse(require("fs").readFileSync(0,"utf8"));
if(!/^arn:aws:iam::[0-9]{12}:role\/GroBotDashboardVercelV1$/.test(cfg.role)||
cfg.table!=="GroBotDashboardV1"||!/^ap-southeast-2_[A-Za-z0-9]+$/.test(cfg.pool)||
!/^[a-z0-9]+$/.test(cfg.client)||Object.keys(cfg).length!==4)throw Error("Unexpected configuration");'
printf '%s' "$config" | vc env add GROBOT_AWS_CONFIG --project grobot --environment production --sensitive --yes
if deploy && node migration/check.mjs "$file"; then
  echo 'AWS active. Keep Atlas for rollback until manual verification is complete.'
else
  echo 'Switch failed. Restoring the previous Atlas configuration.'
  rollback
  exit 1
fi
