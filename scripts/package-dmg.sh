#!/bin/sh
# A Finder-independent DMG for environments where create-dmg AppleEvents time out.
set -eu
cd "$(dirname "$0")/.."
reading_bundle_root="$PWD/src-tauri/target/release/bundle"
reading_version=$(node -p 'JSON.parse(require("fs").readFileSync("package.json","utf8")).version')
reading_arch=$(uname -m)
case "$reading_arch" in arm64) reading_arch=aarch64 ;; esac
reading_dmg_stage=$(mktemp -d "${TMPDIR:-/tmp}/reading-dmg.XXXXXX")
trap 'rm -rf "$reading_dmg_stage"' EXIT
mkdir -p "$reading_bundle_root/dmg"
ditto "$reading_bundle_root/macos/阅读练习.app" "$reading_dmg_stage/阅读练习.app"
ln -s /Applications "$reading_dmg_stage/Applications"
reading_dmg_path="$reading_bundle_root/dmg/阅读练习_${reading_version}_${reading_arch}.dmg"
hdiutil create -volname "阅读练习" -srcfolder "$reading_dmg_stage" -format UDZO -ov "$reading_dmg_path"
hdiutil verify "$reading_dmg_path"
