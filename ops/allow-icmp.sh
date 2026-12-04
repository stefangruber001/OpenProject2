#!/usr/bin/env bash
# =============================================================================
# Let ICMP in through the Hetzner firewall.   Idempotent; --remove undoes it.
#
#   ./ops/allow-icmp.sh             add the rule (nothing happens if present)
#   ./ops/allow-icmp.sh --remove    take it out again
#
# WHY. ICMP is how the network tells a sender "that packet was too big for the
# road ahead — send smaller ones" (IPv4 "fragmentation needed", IPv6 "packet
# too big"). This firewall admitted TCP 80, 443 and 22 and nothing else, so if
# those messages were ever needed, they were dropped at the door, the server
# kept sending packets that could not arrive, and the connection simply hung —
# the classic "works from here, hangs from there" fault, a path-MTU black hole.
#
# App Review's device never completed a single request to this server on
# 8 Oct 2026 (ops/review-visits.sh), on a network Apple runs IPv6-only, where an
# IPv4-only address is reached through a translator (NAT64) that changes packet
# sizes on the way. Whether Hetzner's stateful firewall would have let the
# related ICMP through anyway is not documented anywhere we could check; this
# makes the answer yes rather than probably. The cost is that the server now
# answers ping, which tells a scanner nothing that ports 80 and 443 did not.
#
# The FULL rule set is rebuilt — set_rules replaces everything — with every
# other rule carried through untouched (SSH and its allow-list included).
# =============================================================================
set -euo pipefail

say() { printf '\n\033[1;32m▸ %s\033[0m\n' "$*"; }
info() { printf '  %s\n' "$*"; }
die() {
  printf '\n\033[1;31m✗ %s\033[0m\n' "$*" >&2
  exit 1
}

command -v jq >/dev/null || die "jq is required"
command -v curl >/dev/null || die "curl is required"

CONF="${CONF:-ops/provision.conf}"
if [ -f "$CONF" ]; then
  # shellcheck disable=SC1090
  set -a
  . "./$CONF"
  set +a
fi
: "${HCLOUD_TOKEN:?HCLOUD_TOKEN missing — set it in $CONF or the environment}"
FW_NAME="${FW_NAME:-canei-erp}"

hz() {
  local m="$1" p="$2" body="${3:-}"
  local args=(-sS -X "$m" "https://api.hetzner.cloud/v1$p"
    -H "Authorization: Bearer $HCLOUD_TOKEN" -H "Content-Type: application/json")
  [ -n "$body" ] && args+=(-d "$body")
  curl "${args[@]}"
}

ADD=true
[ "${1:-}" = "--remove" ] && ADD=false

FW="$(hz GET "/firewalls?name=${FW_NAME}")"
FW_ID="$(jq -r '.firewalls[0].id // empty' <<<"$FW")"
[ -n "$FW_ID" ] || die "No firewall named '${FW_NAME}'."

say "Firewall ${FW_NAME} (${FW_ID}) — inbound before"
jq -r '.firewalls[0].rules[]? | select(.direction == "in")
  | "  \(.protocol)\t\(.port // "-")\t\(.source_ips | length) source(s)"' <<<"$FW"

PRESENT="$(jq '[.firewalls[0].rules[]? | select(.direction == "in" and .protocol == "icmp")] | length' <<<"$FW")"
if [ "$ADD" = true ] && [ "$PRESENT" -gt 0 ]; then
  info "ICMP is already allowed in — nothing to do."
  exit 0
fi
if [ "$ADD" = false ] && [ "$PRESENT" -eq 0 ]; then
  info "There is no inbound ICMP rule — nothing to remove."
  exit 0
fi

RULES="$(jq -c --argjson add "$ADD" '
  [ .firewalls[0].rules[]? ] as $all
  | ($all | map(select(.direction != "in" or .protocol != "icmp"))) as $rest
  | { rules: ( $rest + ( if $add then
        [ { direction: "in", protocol: "icmp", source_ips: ["0.0.0.0/0", "::/0"],
            description: "ICMP — path-MTU discovery (packet too big) and ping" } ]
      else [] end ) ) }
' <<<"$FW")"

say "$([ "$ADD" = true ] && echo "Allowing ICMP in" || echo "Removing the inbound ICMP rule")"
RESP="$(hz POST "/firewalls/${FW_ID}/actions/set_rules" "$RULES")"
jq -e '.actions' >/dev/null 2>&1 <<<"$RESP" || {
  jq . <<<"$RESP" >&2
  die "Firewall update rejected. Nothing changed."
}

AFTER="$(hz GET "/firewalls?name=${FW_NAME}")"
say "Inbound after"
jq -r '.firewalls[0].rules[]? | select(.direction == "in")
  | "  \(.protocol)\t\(.port // "-")\t\(.source_ips | length) source(s)"' <<<"$AFTER"
