#!/usr/bin/env bash
# Controlled DEV-only publication. Build immutable artifacts before any migration/activation.
set -euo pipefail
umask 077
revision=${1:?full commit SHA required}
kind=${2:?api or web required}
[[ "$revision" =~ ^[a-f0-9]{40}$ ]] || exit 64
[[ "$(hostname -s)" = srv1119527 ]] || exit 65
if [[ "$kind" = api ]]; then
  account=kalend-api-dev
  app=/home/kalend-api-dev/htdocs/api-dev.kalend.tech/app
  service=kalend-api-dev
  health=https://api-dev.kalend.tech/health
elif [[ "$kind" = web ]]; then
  account=kalend-dev
  app=/home/kalend-dev/htdocs/dev.kalend.tech/app
  service=kalend-web-dev
  health=https://dev.kalend.tech/health
else exit 64; fi
[[ "$(id -un)" = "$account" && "$(id -u)" != 0 ]] || exit 65
[[ "$(realpath "$app")" = "$app" ]] || exit 65
export NVM_DIR="$HOME/.nvm"
. "$NVM_DIR/nvm.sh"
nvm use 24.21.0 > /dev/null
cd "$app"
exec 9> .release-lock
flock -n 9 || { echo 'DEV_RELEASE_ALREADY_RUNNING'; exit 66; }
git diff --quiet && git diff --cached --quiet || { echo 'PRESERVE_UNCOMMITTED_DEV_CHANGES'; exit 67; }
git cat-file -e "$revision^{commit}"
git merge-base --is-ancestor HEAD "$revision" || { echo 'DEV_RELEASE_NOT_FAST_FORWARD'; exit 68; }
releases="$HOME/.kalend-releases/$kind"
release="$releases/$revision"
mkdir -p "$releases"
[[ ! -e "$release" ]] || { echo 'RELEASE_ALREADY_PREPARED_REVIEW_BEFORE_RETRY'; exit 69; }
mkdir "$release"
git archive "$revision" | tar -x -C "$release"
if [[ "$kind" = api ]]; then
 [[ -f "$app/.env" ]] || { echo 'DEV_ENV_MISSING'; exit 70; }
 ln -s "$app/.env" "$release/.env"
else
 for name in .env .env.local .env.production .env.production.local; do
  if [[ -f "$app/$name" ]]; then ln -s "$app/$name" "$release/$name"; fi
 done
 export NEXT_PUBLIC_API_URL=https://api-dev.kalend.tech
fi
cd "$release"
npm ci
if [[ "$kind" = api ]]; then
  npx prisma generate
  npm run build
  node scripts/ops/build-identity.mjs "$revision"
  node scripts/ops/check-dev-migration.mjs
  node scripts/ops/check-unit-scope-compatibility.mjs "$release" "$kind"
  node scripts/ops/require-dev-backup.mjs "$app/.dev-backup-verified.json"
  # All migrations in this release must be reviewed as backward-compatible; no destructive rollback.
  npx prisma migrate deploy --config prisma.dev.config.mjs
  keys=dist,node_modules
else
  npm run build -- --webpack
  node --input-type=module - "$revision" <<'JS'
import {writeFileSync} from 'node:fs';
writeFileSync('.next/kalend-release.json',JSON.stringify({revision:process.argv[2],unitScopeVersion:1}));
JS
  curl -fsS https://api-dev.kalend.tech/health | node --input-type=module -e 'let t="";for await(const c of process.stdin)t+=c;const h=JSON.parse(t);if(h.status!=="ok"||h.contractVersion<1||!/^([a-f0-9]{40})$/.test(h.revision??""))process.exit(1)'
  keys=.next,node_modules
fi
node scripts/ops/check-unit-scope-compatibility.mjs "$release" "$kind"
legacy="$releases/legacy-$(date -u +%Y%m%dT%H%M%SZ)"
previous=$(node --input-type=module - "$app" "$legacy" "$keys" <<'JS'
import {prepareLayout} from './scripts/ops/release-layout.mjs';
console.log(prepareLayout(process.argv[2],process.argv[3],process.argv[4].split(',')));
JS
)
activated=false
verified=false
rollback_on_exit() {
 local result=$?
 trap - EXIT INT TERM
 if [[ "$activated" = true && "$verified" != true ]]; then
  if ! node scripts/ops/check-unit-scope-compatibility.mjs "$previous" "$kind"; then
   echo 'UNSAFE_LEGACY_ROLLBACK_REFUSED_CURRENT_ARTIFACT_PRESERVED_REQUIRES_COMPATIBLE_RECOVERY'
   exit "$result"
  fi
  node --input-type=module - "$app" "$previous" <<'JS'
import {switchRelease} from './scripts/ops/release-layout.mjs';
switchRelease(process.argv[2],process.argv[3]);
JS
  pm2 restart "$service" || echo 'PREVIOUS_ARTIFACT_RESTORED_SERVICE_RESTART_REQUIRES_ATTENTION'
  echo 'DEV_ACTIVATION_FAILED_PREVIOUS_ARTIFACT_RESTORED_SCHEMA_PRESERVED'
 fi
 exit "$result"
}
trap rollback_on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
activated=true
node --input-type=module - "$app" "$release" <<'JS'
import {switchRelease} from './scripts/ops/release-layout.mjs';
switchRelease(process.argv[2],process.argv[3]);
JS
ok=false
if pm2 restart "$service"; then
 for i in {1..20}; do
  if curl -fsS "$health" | node --input-type=module -e 'let t="";for await(const c of process.stdin)t+=c;const h=JSON.parse(t);if(h.status!=="ok"||h.revision!==process.argv[1])process.exit(1)' "$revision"; then ok=true;break;fi
  sleep 2
 done
fi
if [[ "$ok" != true ]]; then exit 71; fi
cd "$app"
git checkout develop
git merge --ff-only "$revision"
verified=true
echo "DEV_RELEASE_VERIFIED $kind $revision"
