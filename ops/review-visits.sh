#!/usr/bin/env bash
# =============================================================================
# Who reached the front door, and how far did they get?   READ-ONLY.
#
#   ./ops/review-visits.sh [SINCE] [UNTIL]        dates as YYYY-MM-DD, UTC
#
# Defaults to 24 Sep – 10 Oct 2026, the two App Review passes over the iOS app.
#
# WHY THIS EXISTS. App Review rejected the iOS app twice with "no content was
# loaded" — every tab a blank screen — while the same build opens the sign-in
# page from Spain. Two very different faults draw that screenshot:
#
#   · the reviewer's device never reached this server at all (a name or a
#     network that will not carry us — nothing inside the app can fix that);
#   · it reached the server, was sent the page, and could not draw it (a fault
#     in the app, which a simulator can reproduce).
#
# Nothing on the device can tell those apart for us; the access log Caddy
# already keeps can. This script reads it, in three passes:
#
#   1. COVERAGE — which days the log still holds. A silence about a day the log
#      no longer covers means nothing, and the script says which it is.
#   2. DETAIL — every request that could be the app or App Review: Apple's own
#      network (17.0.0.0/8), the app's user-agent marker (CaneiApp/), anything
#      announcing iOS 27, and ANY EMBEDDED WEB VIEW — a WebKit user agent with
#      no "Safari/" in it, which is what a WKWebView sends. That last one is
#      the net that does not depend on the other three: the app's first request
#      can go out before its marker is set, and a frozen user agent may report
#      an older iOS than the device runs.
#   3. EVERYONE, COUNTED — requests per day, per network (/16) and per kind of
#      client, so an unfamiliar network on a review day shows up even if it
#      matches nothing above. Counts only: no paths, no agents.
#
# Addresses outside Apple's are cut to their first two octets everywhere:
# enough to tell Apple from a phone in Spain, not enough to identify anybody.
# Filtering and counting run ON THE SERVER; only candidate lines and counts
# cross the wire, never the log. Production's log only — the development stack
# writes its own file and is skipped.
#
# It changes nothing: it reads files inside the running Caddy container.
# =============================================================================
set -euo pipefail

say() { printf '\n\033[1;32m▸ %s\033[0m\n' "$*"; }
info() { printf '  %s\n' "$*"; }
die() {
  printf '\n\033[1;31m✗ %s\033[0m\n' "$*" >&2
  exit 1
}

command -v jq >/dev/null || die "jq is required"

SINCE="${1:-}"
UNTIL="${2:-}"
SINCE="${SINCE:-2026-09-24}"
UNTIL="${UNTIL:-2026-10-10}"
for d in "$SINCE" "$UNTIL"; do
  printf '%s' "$d" | grep -Eq '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' || die "«$d» is not a date (YYYY-MM-DD)"
done
FROM_TS="$(date -u -d "$SINCE" +%s)" || die "cannot read «$SINCE» as a date"
# UNTIL is inclusive: the whole of that day.
TO_TS="$(($(date -u -d "$UNTIL" +%s) + 86400))" || die "cannot read «$UNTIL» as a date"

CONF="${CONF:-ops/provision.conf}"
if [ -f "$CONF" ]; then
  # shellcheck disable=SC1090
  set -a
  . "./$CONF"
  set +a
fi
: "${HCLOUD_TOKEN:?HCLOUD_TOKEN missing — set it in $CONF or the environment}"
SERVER_NAME="${SERVER_NAME:-canei-erp-prod}"
KEY="${KEY:-ops/.provisioned/id_ed25519}"

IP="$(curl -sS -H "Authorization: Bearer $HCLOUD_TOKEN" \
  "https://api.hetzner.cloud/v1/servers?name=${SERVER_NAME}" |
  jq -r '.servers[0].public_net.ipv4.ip // empty')"
[ -n "$IP" ] || die "No server named '${SERVER_NAME}'."
SSH=(ssh -o BatchMode=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=accept-new -i "$KEY" "root@${IP}")

# The production front door: compose project `canei-erp`, service `web`.
# Found by label rather than by a container name that compose may number.
C="$("${SSH[@]}" "docker ps -q --filter label=com.docker.compose.project=canei-erp --filter label=com.docker.compose.service=web | head -1" </dev/null)"
[ -n "$C" ] || die "No running Caddy container (canei-erp / web) on ${IP}."

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# ── The part that runs inside the Caddy container (BusyBox sh + awk) ─────────
# Sent on stdin rather than as an argument, so nothing in it has to survive
# three layers of quoting (this shell, ssh, docker exec).
REMOTE="$(
  cat <<'REMOTE_SCRIPT'
FROM="$1"; TO="$2"
cd /var/log/caddy 2>/dev/null || { echo "#FILES"; echo "#DETAIL"; echo "#COUNTS"; exit 0; }
names() { for f in access*; do case "$f" in access-dev*) ;; *) [ -e "$f" ] && echo "$f" ;; esac; done; }
emit() { case "$1" in *.gz) gunzip -c "$1" ;; *) cat "$1" ;; esac; }
all() { for f in $(names); do emit "$f"; done; }

echo "#FILES"
for f in $(names); do
  n=$(emit "$f" | wc -l)
  a=$(emit "$f" | head -1 | sed -n 's/.*"ts":\([0-9]*\).*/\1/p')
  z=$(emit "$f" | tail -1 | sed -n 's/.*"ts":\([0-9]*\).*/\1/p')
  echo "$f $n ${a:-0} ${z:-0}"
done

# One awk program, two outputs: candidate lines verbatim (D), and counts (C).
echo "#DETAIL"
all | awk -v from="$FROM" -v to="$TO" '
  function grab(re, s) { if (match(s, re)) return substr(s, RSTART, RLENGTH); return "" }
  {
    t = grab("\"ts\":[0-9]+", $0); sub(/"ts":/, "", t); t = t + 0
    if (t < from || t >= to) next
    ua = grab("\"User-Agent\":\\[\"[^\"]*\"", $0)
    ip = grab("\"client_ip\":\"[^\"]*\"", $0)
    if (ip == "") ip = grab("\"remote_ip\":\"[^\"]*\"", $0)
    sub(/^"[a-z_]+":"/, "", ip); sub(/"$/, "", ip)
    st = grab("\"status\":[0-9]+", $0); sub(/"status":/, "", st)

    webview = (ua ~ /AppleWebKit/ && ua !~ /Safari\// && ua !~ /(Chrome|CriOS|FxiOS|EdgiOS|OPiOS)/)
    if (ip ~ /^17\./ || ua ~ /CaneiApp\// || ua ~ /OS 27_/ || webview) print "D\t" $0

    l = tolower(ua)
    if (ua ~ /CaneiApp\//) k = "app (marker)"
    else if (webview && (ua ~ /iPhone|iPad|Macintosh/)) k = "embedded web view"
    else if (ua ~ /iPhone|iPad/) k = "iOS browser"
    else if (ua ~ /Macintosh|Windows|X11|Linux x86/ && ua !~ /Android/) k = "desktop browser"
    else if (ua ~ /Android/) k = "Android"
    else if (l ~ /bot|crawl|spider|scan|curl|wget|python|go-http|zgrab|masscan|httpx|nuclei/) k = "bot/scanner"
    else if (ua == "") k = "no user agent"
    else k = "other"

    if (ip ~ /^17\./) net = "Apple " ip
    else if (ip ~ /^[0-9]+\.[0-9]+\./) { split(ip, o, "."); net = o[1] "." o[2] ".x.x" }
    else if (ip ~ /:/) { split(ip, h, ":"); net = h[1] ":" h[2] "::/32" }
    else net = "?"

    c = (st ~ /^2/) ? "2xx" : (st ~ /^3/) ? "3xx" : (st ~ /^4/) ? "4xx" : (st ~ /^5/) ? "5xx" : "?"
    key = (t - t % 86400) "\t" net "\t" k
    n[key]++; s[key, c]++
  }
  END {
    for (key in n) {
      line = "C\t" n[key] "\t" key "\t"
      line = line "2xx:" (s[key, "2xx"] + 0) " 3xx:" (s[key, "3xx"] + 0) " 4xx:" (s[key, "4xx"] + 0) " 5xx:" (s[key, "5xx"] + 0)
      print line
    }
  }'
REMOTE_SCRIPT
)"

printf '%s\n' "$REMOTE" | "${SSH[@]}" "docker exec -i $C sh -s -- $FROM_TS $TO_TS" >"$TMP/raw"

# ── 1. Coverage ──────────────────────────────────────────────────────────────
say "What the log holds (production front door only)"
OLDEST=""
awk '/^#FILES$/{f=1; next} /^#/{f=0} f' "$TMP/raw" | while read -r f n a z; do
  [ -n "${f:-}" ] || continue
  if [ "${n:-0}" = "0" ] || [ "${a:-0}" = "0" ]; then
    info "$(printf '%-44s %8s lines' "$f" "${n:-0}")"
  else
    info "$(printf '%-44s %8s lines   %s → %s' "$f" "$n" \
      "$(date -u -d "@$a" '+%F %R')" "$(date -u -d "@$z" '+%F %R')")"
  fi
done
OLDEST="$(awk '/^#FILES$/{f=1; next} /^#/{f=0} f && $3 > 0 {print $3}' "$TMP/raw" | sort -n | head -1)"
if [ -n "$OLDEST" ] && [ "$OLDEST" -gt "$FROM_TS" ]; then
  info ""
  info "NOTE: the log begins $(date -u -d "@$OLDEST" '+%F %R') UTC — anything before that is"
  info "no longer recorded, so silence about it is not evidence of anything."
fi

# ── 2. Detail ────────────────────────────────────────────────────────────────
say "Requests ${SINCE} → ${UNTIL} (UTC): Apple's network, the app, iOS 27, or any embedded web view"

grep -P '^D\t' "$TMP/raw" | cut -f2- | sort -u >"$TMP/detail" || true

# -R + fromjson?: a truncated line (the live file is being written to) is
# skipped, not fatal. A mistake in THIS program still stops the script — an
# empty answer here reads as "Apple never reached us", so it must never be the
# product of a jq error being swallowed.
jq -rR '
  def ip: (.request.client_ip // .request.remote_ip // "");
  def ua: (.request.headers["User-Agent"][0] // "");
  def masked:
    if startswith("17.") then "Apple " + .
    elif test("^[0-9]+\\.[0-9]+\\.") then (split(".")[0:2] | join(".")) + ".x.x"
    elif test(":") then (split(":")[0:2] | join(":")) + "::/32"
    else . end;
  def tls:
    {"769": "1.0", "770": "1.1", "771": "1.2", "772": "1.3"}
      [(.request.tls.version // 0) | tostring] // "-";
  # iPadOS web views announce a Mac ("Macintosh; Intel Mac OS X 10_15_7"), so
  # the version is read only from the two iOS spellings, never from "Mac OS X".
  # "web view" = WebKit without "Safari/": an app, not a browser.
  def tag:
    (if test("iPad") then "iPad" elif test("iPhone") then "iPhone"
     elif test("Macintosh") then "Mac/iPadOS" else "other" end)
    + ((capture("(iPhone OS|CPU OS) (?<v>[0-9]+_[0-9]+)") | " iOS " + (.v | sub("_"; "."))) // "")
    + (if test("Safari/") then " browser" else " web view" end)
    + (if test("CaneiApp/") then " +app" else "" end);
  fromjson?
  | [ (.ts | floor | todate | sub("T"; " ") | sub("Z"; "")),
      (ip | masked),
      (.request.proto // "-"),
      ("TLS " + tls),
      (.request.method // "-"),
      ((.request.uri // "-") | split("?")[0]),
      (.status // 0 | tostring),
      ((.size // 0 | tostring) + "B"),
      (((.duration // 0) * 1000 | floor | tostring) + "ms"),
      (ua | tag) ]
  | @tsv
' "$TMP/detail" | sort >"$TMP/rows"

if [ ! -s "$TMP/rows" ]; then
  info "NONE. No request in that window came from Apple's network, carried the"
  info "app's marker, announced iOS 27, or came from an embedded web view."
else
  if command -v column >/dev/null; then
    column -t -s $'\t' "$TMP/rows"
  else
    tr '\t' ' ' <"$TMP/rows"
  fi | sed 's/^/  /'
  say "Those requests per day and source"
  awk -F'\t' '{ split($1, d, " "); print d[1] "  " $2 "  " $10 }' "$TMP/rows" |
    sort | uniq -c | sed 's/^/  /'
fi

# ── 3. Everyone, counted ─────────────────────────────────────────────────────
say "Every request ${SINCE} → ${UNTIL}, counted per day, network (/16) and kind of client"
grep -P '^C\t' "$TMP/raw" | cut -f2- |
  while IFS=$'\t' read -r count day net kind statuses; do
    printf '%s\t%s\t%7s\t%-20s\t%-18s\t%s\n' "$day" "$(date -u -d "@$day" '+%F')" "$count" "$net" "$kind" "$statuses"
  done | sort -k1,1n -k3,3nr | cut -f2- | sed 's/^/  /'
