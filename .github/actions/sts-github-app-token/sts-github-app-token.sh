#!/usr/bin/env bash
# kilocode_change - new file
#
# Mints a short-lived GitHub App installation token from Kilo STS (POST /v1/ci/github-app-token)
# using the job's GitHub OIDC token, masks the installation token, and writes `token` and
# `expires-at` to GITHUB_OUTPUT.
#
# Tokens never appear in argv or in the log: curl reads its Authorization header from a config on
# stdin, and jq reads responses from files in a mode 0700 temporary directory that is deleted on
# exit. Nothing is written to GITHUB_ENV.
set -euo pipefail
umask 077
export LC_ALL=C

readonly MAX_BODY_BYTES=65536
readonly MAX_ATTEMPTS=3
readonly MAX_RETRY_WAIT_SECONDS=60
readonly DEFAULT_RETRY_WAIT_SECONDS=5
readonly MINT_PATH=/v1/ci/github-app-token

fail() {
  local unsafe='[^A-Za-z0-9 ._:;/()=,-]'
  local message=${1//$unsafe/?}
  printf '::error title=sts-github-app-token::%s\n' "${message:0:300}"
  exit 1
}

for tool in awk cat curl jq mktemp od rm sleep tr wc; do
  command -v "$tool" >/dev/null 2>&1 || fail "$tool is not installed on the runner"
done

raw_repositories=${INPUT_REPOSITORIES-}
raw_permissions=${INPUT_PERMISSIONS-}
sts_url=${INPUT_STS_URL-}

# Only the two STS deployments: another origin would receive the job's OIDC token.
case $sts_url in
  https://sts.kilo-sts.dev | https://sts-staging.kiloapps.io) ;;
  *) fail "input sts-url must be https://sts.kilo-sts.dev or https://sts-staging.kiloapps.io" ;;
esac
[[ -n ${GITHUB_OUTPUT-} && -f $GITHUB_OUTPUT ]] ||
  fail "GITHUB_OUTPUT is not set; run this action in a GitHub Actions job"
[[ -n ${ACTIONS_ID_TOKEN_REQUEST_URL-} && -n ${ACTIONS_ID_TOKEN_REQUEST_TOKEN-} ]] ||
  fail "no GitHub OIDC token available; the job needs permissions: id-token: write"
[[ $ACTIONS_ID_TOKEN_REQUEST_URL =~ ^https://[^[:space:]\"\\]+$ ]] ||
  fail "ACTIONS_ID_TOKEN_REQUEST_URL is not an https URL"
[[ $ACTIONS_ID_TOKEN_REQUEST_TOKEN =~ ^[A-Za-z0-9._-]+$ ]] ||
  fail "ACTIONS_ID_TOKEN_REQUEST_TOKEN has an unexpected format"

trim() {
  local value=$1
  value=${value%$'\r'}
  value=${value#"${value%%[![:space:]]*}"}
  value=${value%"${value##*[![:space:]]}"}
  printf '%s' "$value"
}

repositories=()
while IFS= read -r entry || [[ -n $entry ]]; do
  entry=$(trim "$entry")
  [[ -z $entry ]] && continue
  [[ $entry =~ ^[A-Za-z0-9-]{1,39}/[A-Za-z0-9._-]{1,100}$ ]] ||
    fail "input repositories contains an invalid owner/name entry"
  for seen in ${repositories[@]+"${repositories[@]}"}; do
    [[ ${seen,,} != "${entry,,}" ]] || fail "input repositories lists $entry twice"
  done
  repositories+=("$entry")
done < <(printf '%s\n' "$raw_repositories" | tr ',' '\n')
((${#repositories[@]} > 0)) || fail "input repositories names no repository"
((${#repositories[@]} <= 32)) || fail "input repositories lists more than 32 repositories"

perm_names=()
perm_levels=()
line_number=0
while IFS= read -r line || [[ -n $line ]]; do
  line_number=$((line_number + 1))
  line=$(trim "$line")
  [[ -z $line ]] && continue
  [[ $line == *:* ]] || fail "input permissions line $line_number must be name: read or name: write"
  name=$(trim "${line%%:*}")
  level=$(trim "${line#*:}")
  [[ $name =~ ^[a-z][a-z0-9_]{0,63}$ ]] ||
    fail "input permissions line $line_number has an invalid permission name"
  case $level in
    read | write) ;;
    *) fail "input permissions line $line_number: level for $name must be read or write" ;;
  esac
  if [[ $name == metadata && $level == write ]]; then
    fail "input permissions line $line_number: metadata is read-only"
  fi
  for seen in ${perm_names[@]+"${perm_names[@]}"}; do
    [[ $seen != "$name" ]] || fail "input permissions line $line_number: $name is listed twice"
  done
  perm_names+=("$name")
  perm_levels+=("$level")
done <<<"$raw_permissions"
((${#perm_names[@]} > 0)) || fail "input permissions names no permission"
((${#perm_names[@]} <= 32)) || fail "input permissions lists more than 32 permissions"

temp_root=${RUNNER_TEMP:-${TMPDIR:-/tmp}}
tmp=$(mktemp -d "$temp_root/sts-github-app-token.XXXXXX") ||
  fail "could not create a temporary directory"
cleanup() {
  rm -rf -- "$tmp"
}
trap cleanup EXIT

{
  for repo in "${repositories[@]}"; do
    printf '%s\n' "$repo"
  done
} >"$tmp/repos.txt"
{
  for ((i = 0; i < ${#perm_names[@]}; i++)); do
    printf '%s\t%s\n' "${perm_names[$i]}" "${perm_levels[$i]}"
  done
} >"$tmp/perms.tsv"
jq -Rn --rawfile repos "$tmp/repos.txt" --rawfile perms "$tmp/perms.tsv" '
  {
    repositories: ($repos | split("\n") | map(select(length > 0))),
    permissions: (
      $perms | split("\n") | map(select(length > 0))
      | map(split("\t") | { key: .[0], value: .[1] })
      | from_entries
    )
  }
' >"$tmp/request.json" || fail "could not encode the mint request"

# -q must come first: it stops curl from reading a .curlrc that could add tracing.
curl_options=(--silent --proto '=https' --max-filesize "$MAX_BODY_BYTES" --write-out '%{http_code}')

retryable_curl_exit() {
  case $1 in
    7 | 16 | 28 | 35 | 52 | 55 | 56 | 92) return 0 ;;
    *) return 1 ;;
  esac
}

audience=${sts_url//:/%3A}
audience=${audience//\//%2F}
separator='?'
[[ $ACTIONS_ID_TOKEN_REQUEST_URL == *\?* ]] && separator='&'
oidc_url="$ACTIONS_ID_TOKEN_REQUEST_URL${separator}audience=$audience"

request_oidc_token() {
  local status curl_exit=0
  rm -f -- "$tmp/oidc.json"
  status=$(
    printf 'header = "Authorization: Bearer %s"\nurl = "%s"\n' \
      "$ACTIONS_ID_TOKEN_REQUEST_TOKEN" "$oidc_url" |
      curl -q --config - "${curl_options[@]}" --max-time 30 --output "$tmp/oidc.json" 2>/dev/null
  ) || curl_exit=$?
  if ((curl_exit != 0)); then
    retryable_curl_exit "$curl_exit" || fail "GitHub OIDC token request failed (curl exit $curl_exit)"
    problem="GitHub OIDC token request failed (curl exit $curl_exit)"
    return 1
  fi
  if [[ $status =~ ^5[0-9][0-9]$ ]]; then
    problem="GitHub OIDC token request returned HTTP $status"
    return 1
  fi
  [[ $status == 200 ]] || fail "GitHub OIDC token request returned HTTP ${status:0:3}"
  jq -s -r '
    if length == 1 and (.[0] | type == "object" and (.value | type) == "string"
      and (.value | test("^[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$")))
    then "::add-mask::" + .[0].value
    else error
    end
  ' "$tmp/oidc.json" 2>/dev/null || fail "GitHub OIDC response holds no token"
}

refusal_detail() {
  jq -s -r '
    if length == 1 and (.[0] | type == "object")
    then .[0] | [.status, .reason, .error] | map(select(type == "string" and test("^[a-z_]{1,64}$"))) | join(" ")
    else empty
    end
  ' "$tmp/response.json" 2>/dev/null || true
}

attempt=1
while :; do
  problem=""
  wait_seconds=$DEFAULT_RETRY_WAIT_SECONDS
  if request_oidc_token; then
    rm -f -- "$tmp/response.json" "$tmp/headers"
    curl_exit=0
    status=$(
      {
        jq -r '"header = \"Authorization: Bearer \(.value)\""' "$tmp/oidc.json"
        printf '%s\n' \
          'header = "Content-Type: application/json"' \
          'header = "Accept: application/json"'
        printf 'url = "%s%s"\n' "$sts_url" "$MINT_PATH"
      } | curl -q --config - "${curl_options[@]}" --max-time 60 \
        --data-binary "@$tmp/request.json" \
        --dump-header "$tmp/headers" \
        --output "$tmp/response.json" 2>/dev/null
    ) || curl_exit=$?
    rm -f -- "$tmp/oidc.json"

    if ((curl_exit != 0)); then
      retryable_curl_exit "$curl_exit" ||
        fail "STS GitHub App token request failed (curl exit $curl_exit)"
      problem="STS GitHub App token request failed (curl exit $curl_exit)"
    elif [[ $status == 503 ]]; then
      detail=$(refusal_detail)
      problem="STS GitHub App token request returned HTTP 503${detail:+ ($detail)}"
      retry_after=$(
        jq -s -r '
          if length == 1 and (.[0] | type == "object")
            and (.[0].retryAfterSeconds | type == "number" and . >= 1 and . <= 3600 and . == floor)
          then .[0].retryAfterSeconds
          else empty
          end
        ' "$tmp/response.json" 2>/dev/null
      ) || retry_after=""
      if [[ $retry_after =~ ^[0-9]{1,4}$ ]]; then
        problem+="; retryAfterSeconds=$retry_after"
        wait_seconds=$retry_after
      else
        retry_after=$(
          awk 'tolower($0) ~ /^retry-after:[ \t]*[0-9]+[ \t\r]*$/ { sub(/^[^:]*:[ \t]*/, ""); sub(/[ \t\r]+$/, ""); print; exit }' \
            "$tmp/headers" 2>/dev/null
        ) || retry_after=""
        if [[ $retry_after =~ ^[0-9]{1,4}$ ]]; then
          problem+="; Retry-After=$retry_after"
          wait_seconds=$retry_after
        fi
      fi
      wait_seconds=$((10#$wait_seconds))
      ((wait_seconds <= MAX_RETRY_WAIT_SECONDS)) || wait_seconds=$MAX_RETRY_WAIT_SECONDS
      ((wait_seconds >= 1)) || wait_seconds=1
    else
      break
    fi
  fi
  ((attempt < MAX_ATTEMPTS)) || fail "$problem after $attempt attempts"
  printf 'sts-github-app-token: %s; retrying in %s s (attempt %s of %s)\n' \
    "$problem" "$wait_seconds" "$((attempt + 1))" "$MAX_ATTEMPTS"
  sleep "$wait_seconds" || fail "could not wait before retrying"
  attempt=$((attempt + 1))
done

if [[ $status != 200 ]]; then
  detail=$(refusal_detail)
  fail "STS GitHub App token request returned HTTP ${status:0:3}${detail:+ ($detail)}"
fi
[[ -f $tmp/response.json ]] || fail "STS GitHub App token response is empty"
size=$(wc -c <"$tmp/response.json") || fail "could not measure the STS GitHub App token response"
((size <= MAX_BODY_BYTES)) ||
  fail "STS GitHub App token response is larger than $MAX_BODY_BYTES bytes"

# Mask any token string before shape validation so a malformed answer can never leak one.
jq -r '
  objects | .token | strings
  | (splits("[\r\n]+") | select(test("\\S")) | "::add-mask::" + gsub("%"; "%25")),
    (select(test("[\r\n]")) | "::add-mask::" + (gsub("%"; "%25") | gsub("\r"; "%0D") | gsub("\n"; "%0A")))
' "$tmp/response.json" 2>/dev/null || fail "STS GitHub App token response is not JSON"

# Validate IssuedGithubAppTokenSchema from @kilocode/sts-contracts.
jq -s -e '
  length == 1 and (.[0] |
    type == "object"
    and (keys == ["expiresAt", "status", "token"])
    and .status == "ok"
    and (.token | type == "string" and test("^[!-~]+\\z"))
    and (.expiresAt | type == "string" and test("^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\\.[0-9]+)?Z\\z")))
' "$tmp/response.json" >/dev/null 2>&1 ||
  fail "STS GitHub App token response does not have the expected shape"

hex_token=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n') || fail "could not read random bytes"
hex_expires=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n') || fail "could not read random bytes"
[[ $hex_token =~ ^[0-9a-f]{32}$ && $hex_expires =~ ^[0-9a-f]{32}$ ]] ||
  fail "could not read random bytes"
delim_token="ghadelimiter_$hex_token"
delim_expires="ghadelimiter_$hex_expires"

jq -j --arg dt "$delim_token" --arg de "$delim_expires" '
  if (.token | contains($dt)) or (.expiresAt | contains($de)) then error
  else "token<<\($dt)\n\(.token)\n\($dt)\nexpires-at<<\($de)\n\(.expiresAt)\n\($de)\n"
  end
' "$tmp/response.json" >"$tmp/outputs" 2>/dev/null ||
  fail "could not write the STS GitHub App token outputs"

cat "$tmp/outputs" >>"$GITHUB_OUTPUT" || fail "could not write GITHUB_OUTPUT"
