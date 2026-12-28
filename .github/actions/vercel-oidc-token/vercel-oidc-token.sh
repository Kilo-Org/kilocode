#!/usr/bin/env bash
# kilocode_change - new file
#
# Exchanges this job's GitHub OIDC token for a short-lived Vercel CLI token through one Vercel OIDC
# policy (RFC 8693 token exchange), masks the token, and sets it as the `token` output. See
# action.yml next to this file for the caller contract.
#
# Neither the GitHub OIDC token nor the Vercel access token appears in argv or in the log: the
# request token reaches curl through a header file, the subject token through `name@file`, the
# responses live in a mode 0700 temporary directory that is deleted on exit, and a failure reports
# the HTTP status only, never a response body. Nothing is written to GITHUB_ENV.
set -euo pipefail
umask 077
export LC_ALL=C

readonly EXCHANGE_URL='https://api.vercel.com/login/oauth/token'
readonly CLIENT_ID='cl_HYyOPBNtFMfHhaUn9L4QPfTZz6TP47bp'
readonly MAX_BODY_BYTES=65536

# Prints one error line and exits. The message keeps only a small printable character set and is
# capped, so text from a response can neither inject a workflow command nor flood the log.
fail() {
  local unsafe='[^A-Za-z0-9 ._:;/()=,-]'
  local message=${1//$unsafe/?}
  printf '::error title=vercel-oidc-token::%s\n' "${message:0:300}"
  exit 1
}

for tool in cat curl jq mktemp od rm tr; do
  command -v "$tool" >/dev/null 2>&1 || fail "$tool is not installed on the runner"
done

policy_id=${INPUT_POLICY_ID-}
team_id=${INPUT_TEAM_ID-}
audience=${INPUT_AUDIENCE-}

[[ $policy_id =~ ^pol_[A-Za-z0-9][A-Za-z0-9-]{7,79}$ ]] || fail "input policy-id is not a Vercel OIDC policy id"
[[ $team_id =~ ^team_[A-Za-z0-9]{4,64}$ ]] || fail "input team-id is not a Vercel team id"
[[ $audience =~ ^https://[^[:space:]\"\\]+$ ]] || fail "input audience is not an https URL"
[[ -n ${GITHUB_OUTPUT-} && -f $GITHUB_OUTPUT ]] || fail "GITHUB_OUTPUT is not set; run this action in a GitHub Actions job"
# The exchange needs the job's OIDC identity; without it, there is no identity to exchange.
[[ -n ${ACTIONS_ID_TOKEN_REQUEST_URL-} && -n ${ACTIONS_ID_TOKEN_REQUEST_TOKEN-} ]] ||
  fail "no GitHub OIDC token available; the job needs permissions: id-token: write"
[[ $ACTIONS_ID_TOKEN_REQUEST_URL =~ ^https://[^[:space:]\"\\]+$ ]] || fail "ACTIONS_ID_TOKEN_REQUEST_URL is not an https URL"
[[ $ACTIONS_ID_TOKEN_REQUEST_TOKEN =~ ^[A-Za-z0-9._-]+$ ]] || fail "ACTIONS_ID_TOKEN_REQUEST_TOKEN has an unexpected format"

temp_root=${RUNNER_TEMP:-${TMPDIR:-/tmp}}
tmp=$(mktemp -d "$temp_root/vercel-oidc-token.XXXXXX") || fail "could not create a temporary directory"
trap 'rm -rf -- "$tmp"' EXIT

# -q must come first: it stops curl from reading a .curlrc that could add tracing.
curl_options=(--silent --proto '=https' --max-filesize "$MAX_BODY_BYTES" --write-out '%{http_code}')

# 1. A GitHub OIDC token for the policy audience. curl encodes the audience itself, and the request
# token rides in a header file so no argv element carries it.
printf 'Authorization: Bearer %s\n' "$ACTIONS_ID_TOKEN_REQUEST_TOKEN" >"$tmp/headers"

curl_exit=0
status=$(
  curl -q -G -H @"$tmp/headers" "${curl_options[@]}" --max-time 30 \
    --data-urlencode "audience=$audience" --url "$ACTIONS_ID_TOKEN_REQUEST_URL" \
    --output "$tmp/oidc.json" 2>/dev/null
) || curl_exit=$?
((curl_exit == 0)) || fail "GitHub OIDC token request failed (curl exit $curl_exit)"
[[ $status == 200 ]] || fail "GitHub OIDC token request returned HTTP ${status:0:3}"
jq -s -e '
  length == 1 and (.[0] | type == "object"
    and (.value | type == "string" and test("^[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\z")))
' "$tmp/oidc.json" >/dev/null 2>&1 || fail "GitHub OIDC response holds no token"

# The subject token is itself a bearer credential. Mask it before it is written to a file or
# exchanged, so no later step can print it unmasked.
jq -s -r '.[0].value | "::add-mask::" + .' "$tmp/oidc.json" 2>/dev/null ||
  fail "could not mask the GitHub OIDC token"

# 2. The RFC 8693 exchange. The subject token reaches curl as `name@file`, so no argv element
# carries it; `--data-urlencode` percent-encodes only the file's content.
jq -j '.value' "$tmp/oidc.json" >"$tmp/subject-token" 2>/dev/null ||
  fail "could not read the GitHub OIDC token"
curl_exit=0
status=$(
  curl -q "${curl_options[@]}" --max-time 30 \
    --data 'grant_type=urn:ietf:params:oauth:grant-type:token-exchange' \
    --data "client_id=$CLIENT_ID" \
    --data 'subject_token_type=urn:ietf:params:oauth:token-type:id_token' \
    --data 'requested_token_type=urn:ietf:params:oauth:token-type:access_token' \
    --data-urlencode "team_id_or_slug=$team_id" \
    --data-urlencode "policy_id=$policy_id" \
    --data-urlencode "subject_token@$tmp/subject-token" \
    --url "$EXCHANGE_URL" --output "$tmp/exchange.json" 2>/dev/null
) || curl_exit=$?
((curl_exit == 0)) || fail "Vercel token exchange failed (curl exit $curl_exit)"
[[ $status == 200 ]] || fail "Vercel token exchange returned HTTP ${status:0:3}"

# 3. The answer must be exactly one object, with a Bearer token type and a token in a charset that
# survives masking unchanged. Anything else fails closed before the value is read.
jq -s -e 'length == 1 and (.[0] | type == "object")' "$tmp/exchange.json" >/dev/null 2>&1 ||
  fail "Vercel token exchange did not return one JSON object"
jq -s -e '.[0].token_type | type == "string" and ascii_downcase == "bearer"' "$tmp/exchange.json" >/dev/null 2>&1 ||
  fail "Vercel token exchange returned no Bearer token_type"
jq -s -e '
  .[0].access_token | type == "string" and test("^[A-Za-z0-9._~+/-]+=*\\z")
' "$tmp/exchange.json" >/dev/null 2>&1 ||
  fail "Vercel token exchange returned no usable access token"

# 4. Mask the token before anything else reads it, then set it as the only output, so no reader can
# observe the value without the mask in place.
jq -s -r '.[0].access_token | "::add-mask::" + .' "$tmp/exchange.json" 2>/dev/null ||
  fail "could not mask the access token"

hex=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n') || fail "could not read random bytes"
[[ $hex =~ ^[0-9a-f]{32}$ ]] || fail "could not read random bytes"
jq -j -s --arg delimiters "ghadelimiter_$hex" '
  .[0].access_token as $token
  | if ($token | contains($delimiters)) then error
    else "token<<\($delimiters)\n\($token)\n\($delimiters)\n"
    end
' "$tmp/exchange.json" 2>/dev/null >>"$GITHUB_OUTPUT" || fail "could not set the token output"
