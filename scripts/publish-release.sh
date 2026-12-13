#!/usr/bin/env bash
# Publish research-snapshot.json for the asset-management app, the same way the dashboard publishes
# its snapshot: assets of the release tagged research-snapshot, each with a .sha256 beside it.
#   research-latest.json                    replaced every build
#   research-<cutoff UTC>.json              one per build, kept $KEEP_DAYS days (default 90)
#   macro-<sha256 first 16>.json            the exact macro snapshot behind a build (about 60 KB,
#                                           uploaded once, not pruned) so old research stays traceable
# Usage: scripts/publish-release.sh <dist dir>. Needs GH_TOKEN and GH_REPO.
set -euo pipefail
TAG=research-snapshot
KEEP_DAYS=${KEEP_DAYS:-90}
dist=${1:?dist dir}
summary=${GITHUB_STEP_SUMMARY:-/dev/null}
read -r stamp macro_sha < <(node -e '
const s=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));
const t=new Date(s.as_of.cutoff).toISOString().replace(/[-:]/g,"").replace(/\.\d+Z$/,"Z");
console.log(t, s.lineage.macro.available ? s.lineage.macro.sha256 : "-");' "$dist/research-snapshot.json")
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
name="research-$stamp.json"
cp "$dist/research-snapshot.json" "$work/$name"; cp "$dist/research-snapshot.json" "$work/research-latest.json"
files=("$work/$name" "$work/research-latest.json")
if [ "$macro_sha" != "-" ] && [ -f "$dist/macro-snapshot.json" ]; then
  cp "$dist/macro-snapshot.json" "$work/macro-${macro_sha:0:16}.json"; files+=("$work/macro-${macro_sha:0:16}.json")
fi
for f in "${files[@]}"; do (cd "$work" && sha256sum "$(basename "$f")" > "$(basename "$f").sha256"); done
if ! gh api "repos/$GH_REPO/releases/tags/$TAG" > /dev/null 2>&1; then
  gh release create "$TAG" -R "$GH_REPO" --prerelease --latest=false --target "${GITHUB_SHA:-main}" \
    --title "Research snapshot (automatic)" --notes "research-snapshot/1 files for the asset-management app, with the macro snapshots they used. Written by the Research build workflow."
fi
existing=$(gh api "repos/$GH_REPO/releases/tags/$TAG" --jq '.assets[].name')
for f in "${files[@]}"; do
  b=$(basename "$f")
  case "$b" in macro-*) grep -qx "$b" <<< "$existing" && continue ;; esac
  gh release upload "$TAG" -R "$GH_REPO" --clobber "$f" "$f.sha256"
done
echo "**Research snapshot published** as $name" >> "$summary"
cutoff=$(date -u -d "-$KEEP_DAYS days" +%Y%m%dT%H%M%SZ)
grep -E '^research-[0-9]{8}T[0-9]{6}Z\.json$' <<< "$existing" | while read -r old; do
  s=${old#research-}; s=${s%.json}
  if [[ "$s" < "$cutoff" ]]; then gh release delete-asset "$TAG" "$old" -R "$GH_REPO" -y || true; gh release delete-asset "$TAG" "$old.sha256" -R "$GH_REPO" -y || true; fi
done
