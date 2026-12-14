#!/usr/bin/env bash
# Publish the nightly S&P 500 batch as assets of the release tagged sp500-pe:
#   sp500-latest.json       replaced every night
#   sp500-history.json      one row per night, the whole series (the batch reads it back to extend it)
#   sp500-<price date>.json one per night, kept $KEEP_DAYS days (default 400)
# each with a .sha256 beside it. Usage: scripts/publish-sp500.sh <dir>. Needs GH_TOKEN and GH_REPO.
set -euo pipefail
TAG=sp500-pe
KEEP_DAYS=${KEEP_DAYS:-400}
dir=${1:?dir}
date=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).price_date)' "$dir/sp500-latest.json")
cp "$dir/sp500-latest.json" "$dir/sp500-$date.json"
files=("$dir/sp500-latest.json" "$dir/sp500-history.json" "$dir/sp500-$date.json")
for f in "${files[@]}"; do (cd "$dir" && sha256sum "$(basename "$f")" > "$(basename "$f").sha256"); done
if ! gh api "repos/$GH_REPO/releases/tags/$TAG" > /dev/null 2>&1; then
  gh release create "$TAG" -R "$GH_REPO" --prerelease --latest=false --target "${GITHUB_SHA:-main}" \
    --title "S&P 500 P/E (automatic)" --notes "Nightly S&P 500 and Fama-French sector P/E (VAL-3). Written by the S&P 500 batch workflow."
fi
for f in "${files[@]}"; do gh release upload "$TAG" -R "$GH_REPO" --clobber "$f" "$f.sha256"; done
cutoff=$(date -u -d "-$KEEP_DAYS days" +%Y-%m-%d)
gh api "repos/$GH_REPO/releases/tags/$TAG" --jq '.assets[].name' | grep -E '^sp500-[0-9]{4}-[0-9]{2}-[0-9]{2}\.json$' | while read -r old; do
  d=${old#sp500-}; d=${d%.json}
  if [[ "$d" < "$cutoff" ]]; then gh release delete-asset "$TAG" "$old" -R "$GH_REPO" -y || true; gh release delete-asset "$TAG" "$old.sha256" -R "$GH_REPO" -y || true; fi
done
echo "**S&P 500 batch published** for $date" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
