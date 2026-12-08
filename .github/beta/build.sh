#!/usr/bin/env bash
# Builds the beta.macroslog.co.uk site from a checkout of the beta branch.
# Usage: build.sh <source-dir> <output-dir> <build-number>
#
# The beta branch keeps the main app's domain, manifest and version format so
# merges with master stay clean. This script swaps in the beta's own CNAME and
# manifest and stamps a "-beta" version, so none of that ever lands on master.
set -euo pipefail

src=$1
out=$2
build=$3
here=$(cd "$(dirname "$0")" && pwd)

# Date of publish plus the workflow run number: always increases, so the
# in-app "Check for Updates" and the service worker both see each publish as new.
version="$(date -u +%Y-%m-%d).${build}"

# Start from an empty output so a file the build stops producing does not stay on
# the site. Only the contents of the output folder are removed, and its ".git"
# folder is kept (the site's history lives there). CNAME and manifest.json are
# written again below.
# Real paths (symlinks resolved), and the output may not be the source folder or
# any folder that contains it.
unset CDPATH
if [ ! -d "$out" ] || [ ! -d "$src" ]; then
  echo "::error::source '$src' and output '$out' must both be existing folders"
  exit 1
fi
out_real=$(cd -P -- "$out" && pwd -P)
src_real=$(cd -P -- "$src" && pwd -P)
if [ "$out_real" = / ] || [[ "$src_real/" == "$out_real"/* ]]; then
  echo "::error::output folder '$out' must not be the source folder or contain it"
  exit 1
fi
find "$out" -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf {} +

for f in index.html sw.js 404.html icon-192.svg icon-512.svg icon-192.png icon-512.png icon-maskable-512.png apple-touch-icon.png .nojekyll; do
  cp "$src/$f" "$out/$f"
done
cp "$here/CNAME" "$here/manifest.json" "$out/"
# Self-hosted fonts (woff2 files, licences and README) for the Bold, Gradient and Zen styles
cp -R "$src/fonts" "$out/fonts"
# The docs pages, so Settings > Documentation works on the beta site
cp -R "$src/docs" "$out/docs"
# The barcode and label readers, loaded by the app when first needed (master #30)
cp -R "$src/vendor" "$out/vendor"

# Replace a pattern that must occur exactly once, so a change to the app that
# moves one of these lines fails the publish instead of shipping it unstamped.
replace_once() {
  local file=$1 pattern=$2 replacement=$3
  local count
  count=$(PAT="$pattern" perl -ne '$c += () = /$ENV{PAT}/g; END { print $c + 0 }' "$file")
  if [ "$count" != "1" ]; then
    echo "::error::expected exactly one match for /$pattern/ in $file, found $count"
    exit 1
  fi
  PAT="$pattern" REP="$replacement" perl -pi -e 's/$ENV{PAT}/$ENV{REP}/' "$file"
}

replace_once "$out/index.html" 'Version \d{4}-\d{2}-\d{2}\.\d+' "Version ${version}-beta"
replace_once "$out/index.html" 'New features launch on <a href="https://beta\.macroslog\.co\.uk"[^>]*>beta\.macroslog\.co\.uk</a> first' \
  "You're on the beta. The stable app is at <a href=\"https://macroslog.co.uk\" target=\"_blank\" style=\"color:var(--accent);text-decoration:none\">macroslog.co.uk</a>"
replace_once "$out/sw.js" "const CACHE_NAME = '[^']*';" "const CACHE_NAME = 'macro-tracker-beta-${version}';"
replace_once "$out/sw.js" "const APP_VERSION = '[^']*';" "const APP_VERSION = 'beta-${version}';"

# The docs pages link to the live app ("Open App", "Open Macrolog", the logo). On the beta site those
# links must open the beta app, which has the features the docs describe. Only a link whose target is
# exactly the live app's front page is changed (to the site root, relative to docs/); links to the live
# docs, the changelog, GitHub and the beta site stay as they are. A link whose visible text is the
# address itself ("macroslog.co.uk") keeps the live address, so it opens what it shows. Fails if
# nothing matched, so a change to the docs markup cannot make this silently do nothing.
export LIVE_APP_LINK='href="https://macroslog\.co\.uk/?"(?!>\s*macroslog\.co\.uk/?\s*</a>)'
live_links=$(cat "$out"/docs/*.html | perl -0777 -ne '$c += () = /$ENV{LIVE_APP_LINK}/g; END { print $c + 0 }')
if [ "$live_links" = "0" ]; then
  echo "::error::found no link to the live app in the docs pages to point at the beta app"
  exit 1
fi
perl -0777 -pi -e 's{$ENV{LIVE_APP_LINK}}{href="../"}g' "$out"/docs/*.html
echo "Pointed ${live_links} docs links at the beta app"

echo "Built beta ${version}"
