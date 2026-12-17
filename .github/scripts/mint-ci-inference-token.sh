#!/usr/bin/env bash
# kilocode_change - new file
set +x
set -euo pipefail

# Mints the gateway key of one CI inference step:
#   GitHub OIDC -> STS service token (`uts:bot-token.mint`)
#     -> UTS bot token (`kilo-gateway:inference`, at most an hour; the CI
#        docs-sync and v2-port workloads get 600 s, which is why callers mint
#        per `kilo run` and cap a single call at 540 s).
# The token reaches the step as `${{ steps.<id>.outputs.token }}`; it is never
# written to GITHUB_ENV, printed, or passed in a curl argument.
readonly sts=https://sts.kilo-sts.dev
readonly uts=https://uts.kiloapps.io
readonly gateway_audience=kilo-gateway
readonly gateway_scope=kilo-gateway:inference
readonly jwt='\A[A-Za-z0-9_-]+(?:[.][A-Za-z0-9_-]+){2}\z'

fail() {
  printf '::error::%s\n' "$1" >&2
  exit 1
}

post() {
  local url=$1 payload=$2 credential=$3 peer=$4 response status
  response=$(printf 'Authorization: Bearer %s\n' "$credential" |
    curl -q -sS --proto '=https' --tlsv1.2 --connect-timeout 10 --max-time 60 --max-filesize 32768 -H @- \
      -H 'content-type: application/json' --data "$payload" -w '\n%{http_code}' "$url") ||
    fail "$peer is unreachable"
  status=${response##*$'\n'}
  [[ $status == 200 ]] || fail "$peer returned HTTP $status"
  printf '%s' "${response%$'\n'*}"
}

[[ -n ${GITHUB_OUTPUT:-} ]] || fail 'The mint needs GITHUB_OUTPUT'
[[ -n ${ACTIONS_ID_TOKEN_REQUEST_URL:-} && -n ${ACTIONS_ID_TOKEN_REQUEST_TOKEN:-} ]] ||
  fail 'The mint needs GitHub OIDC (id-token: write)'

oidc_response=$(printf 'Authorization: Bearer %s\n' "$ACTIONS_ID_TOKEN_REQUEST_TOKEN" |
  curl -q -sS --fail --proto '=https' --tlsv1.2 --connect-timeout 10 --max-time 30 --max-filesize 32768 -H @- -G \
    --data-urlencode "audience=$sts" "$ACTIONS_ID_TOKEN_REQUEST_URL") ||
  fail 'GitHub did not issue an OIDC token'
oidc=$(jq -ers --arg jwt "$jwt" '
  select(length == 1) | .[0].value | select(type == "string" and test($jwt))
' <<<"$oidc_response" 2>/dev/null) || fail 'Invalid GitHub OIDC response'
printf '::add-mask::%s\n' "$oidc"

response=$(post "$sts/v1/token" '{"tokens":[{"audience":"uts","scope":"uts:bot-token.mint"}]}' "$oidc" STS)
bearer=$(jq -ers --arg jwt "$jwt" '
  select(length == 1) | .[0] | select(.status == "ok" and (.tokens | type == "array" and length == 1))
  | .tokens[0] | select(.status == "issued" and .audience == "uts" and .scope == "uts:bot-token.mint")
  | .token | select(type == "string" and test($jwt))
' <<<"$response" 2>/dev/null) || fail 'STS did not issue the bot-token mint scope'
printf '::add-mask::%s\n' "$bearer"

response=$(post "$uts/internal/bot-tokens" \
  "{\"audience\":\"$gateway_audience\",\"scope\":\"$gateway_scope\"}" "$bearer" UTS)
token=$(jq -ers --arg jwt "$jwt" --arg audience "$gateway_audience" --arg scope "$gateway_scope" '
  select(length == 1) | .[0]
  | select(.token_type == "Bearer" and .audience == $audience and .scope == $scope)
  | select((.expires_in | type == "number") and .expires_in > 0 and .expires_in <= 3600)
  | .access_token | select(type == "string" and test($jwt))
' <<<"$response" 2>/dev/null) || fail 'UTS did not issue a gateway inference token'
printf '::add-mask::%s\n' "$token"
printf 'token=%s\n' "$token" >> "$GITHUB_OUTPUT"
