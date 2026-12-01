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
# already keeps can. This script reads it.
#
# WHAT MATCHES. Anything from Apple's own network (17.0.0.0/8), anything that
# carries the app's user-agent marker (CaneiApp/), and anything announcing
# iOS 27 — the review devices' system. The app's FIRST request on a cold launch
# may go out before the marker is set, which is why the other two are here.
#
# WHAT IS PRINTED, per request: UTC time, address, HTTP version, TLS version,
# method, path WITHOUT the query string, status, bytes, duration, and a short
# device tag. Addresses outside Apple's are cut to their first two octets:
# enough to tell Apple from a phone in Spain, not enough to identify anybody.
#
# WHAT LEAVES THE SERVER. Only lines that already match, filtered on the machine
# with grep before anything crosses the wire — not the log. The production log
# only: the development stack writes its own file and is skipped.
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

say "What the log holds (production front door only)"
# One line per file: name, lines, first and last timestamp. Rolled files are
# gzipped by Caddy; the live one is not.
"${SSH[@]}" "docker exec $C sh -c '
  cd /var/log/caddy 2>/dev/null || { echo \"no /var/log/caddy\"; exit 0; }
  for f in access*; do
    case \"\$f\" in access-dev*) continue ;; esac
    case \"\$f\" in *.gz) R=\"gunzip -c\" ;; *) R=cat ;; esac
    n=\$(\$R \"\$f\" | wc -l)
    a=\$(\$R \"\$f\" | head -1 | sed -n \"s/.*\\\"ts\\\":\\([0-9]*\\).*/\\1/p\")
    z=\$(\$R \"\$f\" | tail -1 | sed -n \"s/.*\\\"ts\\\":\\([0-9]*\\).*/\\1/p\")
    echo \"\$f \$n \${a:-0} \${z:-0}\"
  done
'" </dev/null | while read -r f n a z; do
  [ -n "${f:-}" ] || continue
  if [ "${n:-0}" = "0" ] || [ "${a:-0}" = "0" ]; then
    info "$(printf '%-44s %8s lines' "$f" "${n:-0}")"
  else
    info "$(printf '%-44s %8s lines   %s → %s' "$f" "$n" \
      "$(date -u -d "@$a" '+%F %R')" "$(date -u -d "@$z" '+%F %R')")"
  fi
done

say "Requests ${SINCE} → ${UNTIL} (UTC) from Apple's network, the app, or iOS 27"

TMP="$(mktemp)"
trap 'rm -f "$TMP" "$TMP.rows"' EXIT

# Filter ON THE SERVER, so only candidate lines ever leave it.
"${SSH[@]}" "docker exec $C sh -c '
  cd /var/log/caddy 2>/dev/null || exit 0
  for f in access*; do
    case \"\$f\" in access-dev*) continue ;; esac
    case \"\$f\" in *.gz) gunzip -c \"\$f\" ;; *) cat \"\$f\" ;; esac
  done | grep -E \"CaneiApp/|OS 27_|\\\"(remote|client)_ip\\\":\\\"17\\.\" || true
'" </dev/null >"$TMP"

# -R + fromjson?: a truncated line (the live file is being written to) is
# skipped, not fatal. A mistake in THIS program still stops the script — an
# empty answer here reads as "Apple never reached us", so it must never be the
# product of a jq error being swallowed.
jq -rR --argjson from "$FROM_TS" --argjson to "$TO_TS" '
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
  def tag:
    (if test("iPad") then "iPad" elif test("iPhone") then "iPhone"
     elif test("Macintosh") then "Mac/iPadOS" else "other" end)
    + ((capture("(iPhone OS|CPU OS) (?<v>[0-9]+_[0-9]+)") | " iOS " + (.v | sub("_"; "."))) // "")
    + (if test("CaneiApp/") then " +app" else "" end);
  fromjson?
  | select((.ts // 0) >= $from and (.ts // 0) < $to)
  | select((ip | startswith("17.")) or (ua | test("CaneiApp/|OS 27_")))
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
' "$TMP" >"$TMP.rows"

if [ ! -s "$TMP.rows" ]; then
  info "NONE. No request in that window came from Apple's network, carried the"
  info "app's marker, or announced iOS 27."
  info "If the log above reaches back past ${SINCE}, the reviewers' devices never"
  info "completed a single HTTPS request to this server."
else
  if command -v column >/dev/null; then
    column -t -s $'\t' "$TMP.rows"
  else
    tr '\t' ' ' <"$TMP.rows"
  fi | sed 's/^/  /'
  say "Summary — requests per day and source"
  awk -F'\t' '{ split($1, d, " "); print d[1] "  " $2 "  " $10 }' "$TMP.rows" |
    sort | uniq -c | sed 's/^/  /'
fi
rm -f "$TMP.rows"
