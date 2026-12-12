#!/usr/bin/env bash
# Controlled DEV-only publication. Build immutable artifacts before any migration/activation.
set -euo pipefail
umask 077
revision=${1:?full commit SHA required}
kind=${2:?api or web required}
[[ "$revision" =~ ^[a-f0-9]{40}$ ]] || exit 64
[[ "$(hostname -s)" = srv1119527 ]] || exit 65
if [[ "$kind" = api ]]; then
  [[ "${3:-}" = refs/heads/develop && "$HOME" = /home/kalend-api-dev ]] || exit 65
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
if ! git diff --quiet || ! git diff --cached --quiet; then
  echo 'PRESERVE_UNCOMMITTED_DEV_CHANGES'; exit 67
fi
git cat-file -e "$revision^{commit}"
git merge-base --is-ancestor HEAD "$revision" || { echo 'DEV_RELEASE_NOT_FAST_FORWARD'; exit 68; }
releases="$HOME/.kalend-releases/$kind"
if [[ "$kind" = api ]]; then
  [[ "$(git branch --show-current)" = develop && "$(git rev-parse refs/remotes/origin/develop)" = "$revision" ]] || exit 68
  # BEGIN candidate allocation. Preserve all prior attempts.
  for base in "$HOME/.kalend-releases" "$releases"; do
    [[ ! -L "$base" ]] || exit 69
    if [[ ! -e "$base" ]]; then mkdir -m 700 "$base"; fi
    [[ -d "$base" && -O "$base" && "$(realpath "$base")" = "$base" ]] || exit 69
    mode=$(stat -c %a "$base")
    (( (8#$mode & 0022) == 0 )) || exit 69
  done
  [[ ! -e .release-next && ! -L .release-next ]] || { echo 'INTERRUPTED_SWITCH_REQUIRES_REVIEW'; exit 69; }
  if [[ -L .release-current || -e .release-current ]]; then
    [[ -L .release-current && -d .release-current && -O .release-current ]] || exit 69
    active=$(realpath -e .release-current)
    [[ "$(dirname "$active")" = "$releases" ]] || exit 69
    [[ "$active" != "$releases/$revision" && "$active" != "$releases/$revision".* ]] || { echo 'ACTIVE_SHA_REQUIRES_REVIEW'; exit 69; }
  fi
  release=$(mktemp -d "$releases/$revision.XXXXXXXX")
  # END candidate allocation
else
  release="$releases/$revision"
  mkdir -p "$releases"
  [[ ! -e "$release" ]] || { echo 'RELEASE_ALREADY_PREPARED_REVIEW_BEFORE_RETRY'; exit 69; }
  mkdir "$release"
fi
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
  echo 'DEV_DATABASE_IDENTITY_AND_UNIT_COMPATIBILITY'
  node scripts/ops/check-dev-migration.mjs
  node scripts/ops/check-unit-scope-compatibility.mjs "$release" "$kind"
  npx prisma migrate diff --from-config-datasource --to-schema "$app/prisma/schema.prisma" --exit-code --config prisma.dev.config.mjs
  node scripts/ops/check-unit-scope-compatibility.mjs "$app" "$kind" rollback
  echo 'DEV_RESTORED_BACKUP_POLICY'
  decision=$(node scripts/ops/require-dev-backup.mjs "$app/.dev-backup-verified.json" "$revision" "$3" "$kind")
  echo "$decision"
  echo 'DEV_MIGRATE_DEPLOY'
  # All migrations in this release must be reviewed as backward-compatible; no destructive rollback.
  npx prisma migrate deploy --config prisma.dev.config.mjs
  npx prisma migrate status --config prisma.dev.config.mjs
  node scripts/ops/verify-dev-ledger.mjs
  npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code --config prisma.dev.config.mjs
  node scripts/ops/check-unit-scope-compatibility.mjs "$app" "$kind" rollback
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
  if ! node scripts/ops/check-unit-scope-compatibility.mjs "$previous" "$kind" rollback; then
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
echo "DEV_ACTIVATION_AND_SHA_CHECK $kind $revision"
activated=true
node --input-type=module - "$app" "$release" <<'JS'
import {switchRelease} from './scripts/ops/release-layout.mjs';
switchRelease(process.argv[2],process.argv[3]);
JS
ok=false
if pm2 restart "$service"; then
 for _ in {1..20}; do
  if curl -fsS "$health" | node --input-type=module -e 'let t="";for await(const c of process.stdin)t+=c;const h=JSON.parse(t);if(h.status!=="ok"||h.revision!==process.argv[1]||(process.argv[2]==="api"&&(h.database!=="connected"||h.contractVersion!==1||h.unitScopeVersion!==1||typeof h.unitScopeRequired!=="boolean")))process.exit(1)' "$revision" "$kind"; then ok=true;break;fi
  sleep 2
 done
fi
if [[ "$ok" != true ]]; then exit 71; fi
cd "$app"
git checkout develop
git merge --ff-only "$revision"
verified=true
echo "DEV_RELEASE_VERIFIED $kind $revision"
if [[ "$kind" = api ]]; then echo "DEV_RELEASE_BACKUP_POLICY $decision"; fi
