#!/usr/bin/env bash
# sign-cli-macos.sh <npm dir>: signs the macOS kilo2 executables inside their npm tarballs, in place, with the Kilo
# Developer ID that .github/release/import-certificate.sh put in build.keychain. Reads KILO_VERSION.
#
# Keychain ACLs trust the designated requirement of the executable that created an item. The explicit identifier and
# requirement name only the identifier and the Kilo team, so every release satisfies the requirement the previous one
# was trusted with, and the CLI reads its vault key without a prompt after an update. The CLI checks the same
# requirement at run time (`hasStableCliSignature`) and uses its file store when the build is not signed this way.
set -euo pipefail

dir=$1
: "${KILO_VERSION:?KILO_VERSION is required}"
root=$(cd "$(dirname "$0")/../.." && pwd)
identifier=ai.kilo.cli.v2
requirement='identifier "ai.kilo.cli.v2" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "Z5788K4JT7"'

identity=$(security find-identity -v -p codesigning build.keychain | awk '/"Developer ID Application: .* \(Z5788K4JT7\)"$/ { print $2 }')
if ! [[ "$identity" =~ ^[0-9A-Fa-f]{40}$ ]]; then
  echo "::error::Expected exactly one Developer ID Application identity for team Z5788K4JT7 in build.keychain."
  exit 1
fi

export COPYFILE_DISABLE=1
for target in darwin-arm64 darwin-x64 darwin-x64-baseline; do
  archive="$dir/kilocode-cli-$target-$KILO_VERSION.tgz"
  work=$(mktemp -d)
  tar -xzf "$archive" -C "$work"
  bin="$work/package/bin/kilo2"
  if ! file -b "$bin" | grep -q '^Mach-O'; then
    echo "::error::$target does not hold a Mach-O kilo2 executable."
    exit 1
  fi
  codesign --force --sign "$identity" --identifier "$identifier" --options runtime --timestamp \
    --requirements "=designated => $requirement" --entitlements "$root/.github/release/entitlements/cli.plist" "$bin"
  codesign --verify --strict --test-requirement "=$requirement" "$bin"
  codesign --display -r- "$bin"
  tar --no-mac-metadata -czf "$archive" -C "$work" package
  rm -rf "$work"
done
