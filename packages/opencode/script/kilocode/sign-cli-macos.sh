#!/usr/bin/env bash
# kilocode_change - new file
set -euo pipefail
umask 077

temp="$RUNNER_TEMP/kilo-macos-signing"
keychain="$temp/signing.keychain-db"
scripts=packages/opencode/script/kilocode

read_search_list() {
  original=()
  while IFS= read -r line; do
    line=${line#*\"}
    original+=("${line%\"}")
  done < "$temp/search-list"
}

cleanup() {
  [[ -d "$temp" ]] || return 0
  local failed=0
  rm -f -- "$temp/certificate.p12" "$temp/OSX_BUILD_CERTIFICATE_BASE64" "$temp/OSX_P12_PASSWORD" || failed=1
  rm -rf -- "$temp"/kilo-credentials.* || failed=1
  if [[ -f "$temp/search-list" ]]; then
    if read_search_list && security list-keychains -d user -s ${original[@]+"${original[@]}"}; then
      rm -f -- "$temp/search-list" || failed=1
    else
      failed=1
    fi
  fi
  if [[ -f "$keychain" ]]; then
    security delete-keychain "$keychain" || failed=1
  fi
  ((failed == 0)) || return 1
  rm -rf -- "$temp"
}

finish() {
  local status=$1
  cleanup || status=1
  exit "$status"
}

if [[ ${1:-} == cleanup ]]; then
  cleanup
  exit
fi

mkdir -m 700 "$temp"
trap 'finish "$?"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

swiftc "$scripts/import-cli-signing-identity.swift" -o "$temp/import-identity"

apple_intermediate() {
  local name=$1 sha=$2
  curl -q --fail --silent --show-error --proto '=https' --max-time 30 \
    "https://www.apple.com/certificateauthority/$name.cer" -o "$temp/$name.cer"
  printf '%s  %s\n' "$sha" "$temp/$name.cer" | shasum -a 256 --check --status
  security import "$temp/$name.cer" -t cert -k "$keychain"
}

security list-keychains -d user > "$temp/search-list.tmp"
mv -- "$temp/search-list.tmp" "$temp/search-list"
read_search_list
password="$(openssl rand -hex 32)"
security create-keychain -p "$password" "$keychain"
security set-keychain-settings -lut 1200 "$keychain"
security unlock-keychain -p "$password" "$keychain"
security list-keychains -d user -s "$keychain" ${original[@]+"${original[@]}"}
apple_intermediate DeveloperIDCA 7afc9d01a62f03a2de9637936d4afe68090d2de18d03f29c88cfb0b1ba63587f
apple_intermediate DeveloperIDG2CA f16cd3c54c7f83cea4bf1a3e6a0819c8aaa8e4a1528fd144715f350643d2df3a

GITHUB_ACTION_PATH="$PWD/.github/actions/kilo-credentials" \
  INPUT_WORKLOAD=ci-kilocode-release-macos \
  INPUT_STS_URL=https://sts.kilo-sts.dev \
  INPUT_SECRETS=$'OSX_BUILD_CERTIFICATE_BASE64\nOSX_P12_PASSWORD' \
  bash .github/actions/kilo-credentials/kilo-credentials.sh --files-to "$temp"
base64 --decode -i "$temp/OSX_BUILD_CERTIFICATE_BASE64" -o "$temp/certificate.p12"
"$temp/import-identity" "$temp"
rm -f -- "$temp/certificate.p12" "$temp/OSX_BUILD_CERTIFICATE_BASE64" "$temp/OSX_P12_PASSWORD"
security set-key-partition-list -S apple-tool:,apple: -s -k "$password" "$keychain" >/dev/null

identity="$(security find-identity -v -p codesigning "$keychain" | awk '/"Developer ID Application: .* \(Z5788K4JT7\)"$/ { print $2 }')"
if ! [[ "$identity" =~ ^[0-9A-Fa-f]{40}$ ]]; then
  echo '::error::Expected exactly one Developer ID Application identity for team Z5788K4JT7.'
  exit 1
fi
requirement='identifier "ai.kilo.cli" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "Z5788K4JT7"'
for dir in dist/@kilocode/cli-darwin-*; do
  binary="$dir/bin/kilo"
  codesign --force --sign "$identity" --keychain "$keychain" --identifier ai.kilo.cli \
    --options runtime --timestamp --requirements "=designated => $requirement" \
    --entitlements "$scripts/cli-macos.entitlements.plist" "$binary"
  codesign --verify --strict --test-requirement "=$requirement" "$binary"
  codesign --display -r- "$binary"
done
