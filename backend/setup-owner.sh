#!/usr/bin/env bash
# Run on the owner's Mac using Bash, Node 22+ and npm.
set -euo pipefail
set +x
umask 077
cd "$(dirname "$0")"
node -e 'if (+process.versions.node.split(".")[0] < 22) process.exit(1)' || { echo 'Install Node.js 22 or newer first.'; exit 1; }
host="${1:-}"
[[ "$host" =~ ^grobot\.[a-z0-9-]+\.mongodb\.net$ ]] || { echo 'Supply only the Atlas GroBot hostname as argument 1.'; exit 1; }
export VERCEL_TELEMETRY_DISABLED=1
scope=shubhamnegi4s-projects
project=grobot
site=grobot-kappa.vercel.app
echo "Target: $site in $scope. Database: $host / grobot_db"
node - "$host" <<'JS'
const {resolveSrv} = require('node:dns').promises;
const host=process.argv[2], suffix=host.slice(host.indexOf('.'));
resolveSrv('_mongodb._tcp.'+host).then(records=>{
 if(!records.length || records.some(r=>!r.name.endsWith(suffix))) throw Error();
 console.log('Atlas DNS verified');
}).catch(()=>{console.error('Check the Atlas hostname and DNS before continuing.');process.exit(1)});
JS
npm install --no-package-lock --ignore-scripts --omit=dev --no-audit --no-fund
vc() { npx --yes vercel@69.6.0 "$@"; }
if ! CI=1 vc whoami </dev/null >/dev/null 2>&1; then vc login; fi
list() { vc env list --environment production --project "$project" --scope "$scope" --json; }
# Only retain variable names. Never display environment values.
keys="$(list | node -e '
const a=JSON.parse(require("node:fs").readFileSync(0,"utf8"));
const items=Array.isArray(a)?a:(a.envs??a.env??a.variables??a.environmentVariables);
if(!Array.isArray(items))throw Error("Unexpected Vercel env list format");
for(const item of items) {const k=item.key??item.name;if(!k)throw Error("Missing variable name");console.log(k)}
')"
has_key() { grep -Fxq "$1" <<<"$keys"; }
add_key() {
 if has_key "$1"; then echo "Preserving existing $1"; return; fi
 printf '%s' "$2" | vc env add "$1" --project "$project" --scope "$scope" --environment production --sensitive --yes
}
IFS= read -r -s -p 'Atlas password for grobot_app (hidden): ' dbpass </dev/tty
echo
[[ -n "$dbpass" ]] || exit 1
encoded="$(printf '%s' "$dbpass" | node -e 'process.stdout.write(encodeURIComponent(require("fs").readFileSync(0,"utf8")))')"
unset dbpass
uri="mongodb+srv://grobot_app:$encoded@$host/?retryWrites=true&w=majority"
unset encoded
echo 'Checking the eight shop records...'
MONGODB_URI="$uri" MONGODB_DB=grobot_db node provision.mjs --short-ids
if ! has_key GROBOT_API_TOKEN; then
 IFS= read -r -s -p 'AWS dashboard bearer token without Bearer (hidden, Enter to skip): ' token </dev/tty
 echo
 token="${token#Bearer }"
 if [[ -n "$token" ]]; then add_key GROBOT_API_TOKEN "$token"; else echo 'AWS data will be unavailable until a token is added.'; fi
 unset token
fi
add_key MONGODB_DB grobot_db
add_key AUTH_JWT_SECRET "$(node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("hex"))')"
add_key MONGODB_URI "$uri"
stamp="$(node -p 'Date.now()')"
MONGODB_URI="$uri" MONGODB_DB=grobot_db node provision.mjs --short-ids --apply
unset uri
vc redeploy "$site" --environment production --scope "$scope"
node check-owner.mjs "$stamp"
