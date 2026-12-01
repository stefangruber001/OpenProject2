#!/usr/bin/env bash
# =============================================================================
# How the front door is reachable — IPv4, IPv6, ports, firewall.   READ-ONLY.
#
#   ./ops/net-facts.sh
#
# WHY THIS EXISTS. App Review's device never completed a single request to this
# server (ops/review-visits.sh, 8 Oct 2026): the failure was on the way here,
# not in the app. App Review tests on an IPv6-only network, where an address
# with no IPv6 record is reached only through a translator (NAT64), and the
# address it was given is a free wildcard name (sslip.io) with no IPv6 record
# at all. Moving to a proper name with BOTH an IPv4 and an IPv6 record is only
# worth proposing if the machine actually answers on IPv6 — this script is how
# that is known rather than assumed:
#
#   · the addresses Hetzner assigned (IPv4, and the IPv6 /64 network);
#   · the global IPv6 address actually configured on the machine;
#   · whether anything listens for 80/443 on IPv6, and Docker's port mapping;
#   · the firewall's inbound rules (protocol, port, sources);
#   · a request to /api/health over IPv6 from the machine to itself, which
#     exercises the IPv6 listener end to end (not the firewall: that needs a
#     vantage point outside, and a GitHub runner has no IPv6);
#   · what the public name resolves to, and whether HTTP/3 is advertised.
#
# Changes nothing anywhere.
# =============================================================================
set -euo pipefail

say() { printf '\n\033[1;32m▸ %s\033[0m\n' "$*"; }
info() { printf '  %s\n' "$*"; }
die() {
  printf '\n\033[1;31m✗ %s\033[0m\n' "$*" >&2
  exit 1
}

command -v jq >/dev/null || die "jq is required"
CONF="${CONF:-ops/provision.conf}"
if [ -f "$CONF" ]; then
  # shellcheck disable=SC1090
  set -a
  . "./$CONF"
  set +a
fi
: "${HCLOUD_TOKEN:?HCLOUD_TOKEN missing — set it in $CONF or the environment}"
SERVER_NAME="${SERVER_NAME:-canei-erp-prod}"
FW_NAME="${FW_NAME:-canei-erp}"
KEY="${KEY:-ops/.provisioned/id_ed25519}"
hz() { curl -sS -H "Authorization: Bearer $HCLOUD_TOKEN" "https://api.hetzner.cloud/v1$1"; }

say "What Hetzner assigned"
SRV="$(hz "/servers?name=${SERVER_NAME}")"
IP="$(jq -r '.servers[0].public_net.ipv4.ip // empty' <<<"$SRV")"
[ -n "$IP" ] || die "No server named '${SERVER_NAME}'."
NET6="$(jq -r '.servers[0].public_net.ipv6.ip // "none"' <<<"$SRV")"
info "IPv4: $IP"
info "IPv6 network: $NET6   (blocked: $(jq -r '.servers[0].public_net.ipv6.blocked // "n/a"' <<<"$SRV"))"
info "location: $(jq -r '.servers[0].datacenter.location.name // "?"' <<<"$SRV")"

say "Firewall '${FW_NAME}' — inbound rules"
hz "/firewalls?name=${FW_NAME}" | jq -r '
  .firewalls[0].rules[]? | select(.direction == "in")
  | "  \(.protocol)\t\(.port // "-")\t\(.source_ips | if length > 4 then "\(length) sources" else join(", ") end)"'

SSH=(ssh -o BatchMode=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=accept-new -i "$KEY" "root@${IP}")

say "On the machine"
"${SSH[@]}" 'bash -s' <<'ON_SERVER' || true
set -u
echo "  global IPv6 addresses:"
ip -6 addr show scope global 2>/dev/null | sed -n 's/^ *inet6 \([^ ]*\).*/    \1/p' | head -5
echo "  IPv6 default route: $(ip -6 route show default 2>/dev/null | head -1 || echo none)"
echo "  disable_ipv6 (all): $(sysctl -n net.ipv6.conf.all.disable_ipv6 2>/dev/null || echo '?')"
echo "  listening on 80/443:"
ss -ltnH '( sport = :443 or sport = :80 )' 2>/dev/null | awk '{print "    " $4}' | sort -u
echo "  front door container ports:"
docker ps --filter label=com.docker.compose.project=canei-erp --filter label=com.docker.compose.service=web \
  --format '    {{.Names}}  {{.Ports}}' 2>/dev/null
echo "  docker daemon ipv6 settings:"
if [ -f /etc/docker/daemon.json ]; then sed 's/^/    /' /etc/docker/daemon.json; else echo "    (no /etc/docker/daemon.json — defaults)"; fi
HOST="$(sed -n 's/^PUBLIC_HOSTNAME=//p' /opt/canei-erp/.env 2>/dev/null | head -1 | tr -d "\"' \r")"
ADDR6="$(ip -6 addr show scope global 2>/dev/null | sed -n 's/^ *inet6 \([^/ ]*\).*/\1/p' | head -1)"
echo "  public hostname: ${HOST:-?}"
if [ -n "$ADDR6" ] && [ -n "$HOST" ]; then
  echo "  /api/health over IPv6 ([$ADDR6]:443, from the machine itself):"
  curl -6 -sS -o /dev/null --max-time 10 \
    -w '    HTTP %{http_code} via %{remote_ip} in %{time_total}s, %{http_version}\n' \
    --resolve "$HOST:443:[$ADDR6]" "https://$HOST/api/health" 2>&1 | sed 's/^curl/    curl/'
else
  echo "  no global IPv6 address on the machine — nothing to test"
fi
ON_SERVER

say "The company's own domain (where a proper name for the ERP would live)"
DOMAIN="${DOMAIN:-caneisubirats.com}"
for t in NS SOA CAA MX; do
  info "$(printf '%-4s %s → %s' "$t" "$DOMAIN" "$(dig +short "$t" "$DOMAIN" | tr '\n' ' ')")"
done
for name in "app.$DOMAIN" "erp.$DOMAIN"; do
  info "$(printf 'A    %s → %s' "$name" "$(dig +short A "$name" | tr '\n' ' ')")"
  info "$(printf 'AAAA %s → %s' "$name" "$(dig +short AAAA "$name" | tr '\n' ' ')")"
done
info "(CAA empty = any certificate authority may issue, Let's Encrypt included.)"

say "From outside (this runner: IPv4 only)"
HOST_PUBLIC="$("${SSH[@]}" "sed -n 's/^PUBLIC_HOSTNAME=//p' /opt/canei-erp/.env | head -1" </dev/null | tr -d "\"' \r")"
if [ -n "$HOST_PUBLIC" ]; then
  info "A    $HOST_PUBLIC → $(dig +short A "$HOST_PUBLIC" | tr '\n' ' ')"
  info "AAAA $HOST_PUBLIC → $(dig +short AAAA "$HOST_PUBLIC" | tr '\n' ' ')"
  info "alt-svc: $(curl -sSI --max-time 10 "https://$HOST_PUBLIC/api/health" | tr -d '\r' | sed -n 's/^[Aa]lt-[Ss]vc: //p' | head -1)"
fi
