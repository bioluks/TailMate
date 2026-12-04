#!/system/bin/sh
# shellcheck disable=SC3043
# Opt-in system-wide DNS. Android's resolver does not read /etc/resolv.conf;
# instead, redirect port-53 traffic from other processes to the tailnet
# nameservers delivered by the coordination server (`tailscale dns status`),
# which serve both MagicDNS names and forwarded lookups.
#
# Queries are source-NATed to the node's tailnet address on egress, because
# tailnet resolvers ignore queries from non-tailnet source addresses (for
# example a carrier CGNAT address). tailscaled's own traffic is excluded by
# its socket mark (0x80000/0xff0000); Android's netd runs as root, so a uid
# exclusion would also skip Android's own resolver. Loopback is excluded.
#
# This feature is strictly opt-in. When it was never enabled, no netfilter
# command is executed at all; markers record whether cleanup is needed.
#
# IPv6: when the kernel has IPv6 NAT and the tailnet provides an IPv6
# nameserver, IPv6 queries are redirected the same way. Otherwise IPv6
# port 53 is rejected so resolvers fall back to the redirected IPv4 path.
#
# Resolver outages: the redirect sends every app's DNS into the tailnet, so a
# resolver that stops answering (tailnet down, resolver host offline) breaks
# all name resolution while other traffic still flows. With dnsOutage=fallback
# (the default) the supervisor probes the resolver, removes the rules after two
# failed probes and re-applies them once it answers; dnsOutage=block keeps them.

SYSTEM_DNS_FLAG="$TS_DIR/system-dns-enabled"
SYSTEM_DNS_MARK="$TS_DIR/system-dns-applied"
# Applied rule signature (scope, VPN mode, work user ids). Kept apart from the
# flag file, which is read as exactly four fields.
SYSTEM_DNS_SCOPE_FILE="$TS_DIR/system-dns-scope"
SYSTEM_DNS_CHAIN=TM_SYSDNS
SYSTEM_DNS_CHAIN6=TM_SYSDNS6
SYSTEM_DNS_DISCOVERED=
# Present while the redirect is lifted because the resolver does not answer.
SYSTEM_DNS_FALLBACK="$RUN_DIR/system-dns-fallback"
SYSTEM_DNS_WATCH_INTERVAL=${TM_DNS_WATCH_INTERVAL:-15}
SYSTEM_DNS_TARGET4=
SYSTEM_DNS_TARGET6=
SYSTEM_DNS_NODE4=
SYSTEM_DNS_NODE6=
SYSTEM_DNS_JSON=
SYSTEM_DNS_USERS=
SYSTEM_DNS_USERS_CHECKED=
SYSTEM_DNS_SCOPE=all
SYSTEM_DNS_VPN_MODE=skip
SYSTEM_DNS_RANGES=
SYSTEM_DNS_RULES=1

system_dns_enabled() { [ -f "$SYSTEM_DNS_FLAG" ]; }
system_dns_owned() { [ -f "$SYSTEM_DNS_FLAG" ] || [ -f "$SYSTEM_DNS_MARK" ]; }
system_dns_tool() { command -v "$1" >/dev/null 2>&1; }

system_dns_cli() {
  bounded "$TM_CLI_TIMEOUT" "$TAILSCALE_BIN" --socket="$SOCKET_FILE" "$@"
}

# First IPv4 and IPv6 resolver addresses from `tailscale dns status --json`.
system_dns_parse() {
  SYSTEM_DNS_JSON=$1
  SYSTEM_DNS_TARGET4=$(printf '%s\n' "$SYSTEM_DNS_JSON" |
    grep -o '"Addr":[[:space:]]*"[0-9][0-9.]*"' | head -n 1 |
    grep -oE '[0-9][0-9.]*' | tail -n 1)
  SYSTEM_DNS_TARGET6=$(printf '%s\n' "$SYSTEM_DNS_JSON" |
    grep -o '"Addr":[[:space:]]*"[0-9a-fA-F:]*"' | grep ':' | head -n 1 |
    grep -oE '[0-9a-fA-F:]*' | tail -n 1)
  if [ -n "$SYSTEM_DNS_TARGET4" ] || [ -n "$SYSTEM_DNS_TARGET6" ]; then
    SYSTEM_DNS_DISCOVERED=1
    return 0
  fi
  return 1
}

# Coordination-server DNS values and this node's tailnet addresses.
system_dns_discover() {
  [ -z "${SYSTEM_DNS_DISCOVERED:-}" ] || return 0
  local json
  json=$(system_dns_cli dns status --json 2>/dev/null) || return 1
  SYSTEM_DNS_NODE4=$(system_dns_cli ip -4 2>/dev/null | head -n 1)
  SYSTEM_DNS_NODE6=$(system_dns_cli ip -6 2>/dev/null | head -n 1)
  system_dns_parse "$json"
}

# Status already holds the node addresses (TailscaleIPs); reuse its replies
# instead of separate CLI calls. Arguments: dns-status JSON, address list.
system_dns_discover_from() {
  local address
  SYSTEM_DNS_NODE4=
  SYSTEM_DNS_NODE6=
  for address in $2; do
    case "$address" in
      *:*) [ -n "$SYSTEM_DNS_NODE6" ] || SYSTEM_DNS_NODE6=$address ;;
      *.*) [ -n "$SYSTEM_DNS_NODE4" ] || SYSTEM_DNS_NODE4=$address ;;
    esac
  done
  [ -n "$1" ] && system_dns_parse "$1"
}

system_dns_desired() {
  printf '%s %s %s %s\n' \
    "${SYSTEM_DNS_TARGET4:-none}" "${SYSTEM_DNS_TARGET6:-none}" \
    "${SYSTEM_DNS_NODE4:-none}" "${SYSTEM_DNS_NODE6:-none}"
}

# Android user ids of managed (work) profiles, one per line, sorted.
system_dns_work_users() {
  local output id bit users_dir="${TM_USERS_DIR:-/data/system/users}"
  # awk owns $i; these are not shell expansions.
  # shellcheck disable=SC2016
  if output=$(bounded 2 cmd user list -v 2>/dev/null) && [ -n "$output" ]; then
    printf '%s\n' "$output" | awk_command '
      /MANAGED_PROFILE/ || /type=profile\.MANAGED/ {
        for (i = 1; i <= NF; i++) if ($i ~ /^id=[0-9]+,?$/) { v = $i; sub(/^id=/, "", v); sub(/,$/, "", v); print v }
      }'
  else
    # Older shells: UserInfo{ID:NAME:FLAGS}; FLAG_MANAGED_PROFILE is 0x20.
    bounded 2 pm list users 2>/dev/null | awk_command '
      /UserInfo\{[0-9]+:/ {
        line = $0; sub(/^.*UserInfo\{/, "", line); id = line; sub(/:.*$/, "", id)
        flags = line; sub(/\}.*$/, "", flags); sub(/^.*:/, "", flags); flags = tolower(flags)
        bit = 0
        if (length(flags) >= 2) bit = int((index("0123456789abcdef", substr(flags, length(flags) - 1, 1)) - 1) / 2) % 2
        print id, bit
      }' | while read -r id bit; do
        if [ "$bit" = 1 ] || grep -q -s -- 'profile.MANAGED' "$users_dir/$id.xml"; then printf '%s\n' "$id"; fi
      done
  fi | while IFS= read -r id; do
    case "$id" in '' | *[!0-9]* | ??????*) continue ;; esac
    printf '%s\n' "$id"
  done | sort -n -u
}

# Work-profile user ids (comma-separated, "-" when none), cached per process.
system_dns_users() {
  if [ -z "$SYSTEM_DNS_USERS_CHECKED" ]; then
    SYSTEM_DNS_USERS=$(system_dns_work_users | tr '\n' ',')
    SYSTEM_DNS_USERS=${SYSTEM_DNS_USERS%,}
    SYSTEM_DNS_USERS_CHECKED=1
  fi
}

system_dns_users_from() {
  local id list=
  for id in $1; do
    case "$id" in '' | *[!0-9]* | ??????*) continue ;; esac
    list="$list${list:+,}$id"
  done
  SYSTEM_DNS_USERS=$list
  SYSTEM_DNS_USERS_CHECKED=1
}

# Desired scope from advanced settings and the current work profiles.
# SYSTEM_DNS_RULES=0: scope "work" without a work profile installs nothing.
system_dns_scope_load() {
  local id rest
  load_advanced
  SYSTEM_DNS_SCOPE=$ADVANCED_DNS_SCOPE
  SYSTEM_DNS_VPN_MODE=$ADVANCED_DNS_VPN
  SYSTEM_DNS_RANGES=
  SYSTEM_DNS_RULES=1
  [ "$SYSTEM_DNS_SCOPE" != all ] || return 0
  system_dns_users
  rest=$SYSTEM_DNS_USERS
  while [ -n "$rest" ]; do
    id=${rest%%,*}
    case "$rest" in *,*) rest=${rest#*,} ;; *) rest= ;; esac
    SYSTEM_DNS_RANGES="$SYSTEM_DNS_RANGES${SYSTEM_DNS_RANGES:+ }$((id * 100000))-$((id * 100000 + 99999))"
  done
  if [ "$SYSTEM_DNS_SCOPE" = work ] && [ -z "$SYSTEM_DNS_RANGES" ]; then SYSTEM_DNS_RULES=0; fi
}

system_dns_signature() {
  local users=-
  [ "$SYSTEM_DNS_SCOPE" = all ] || users=${SYSTEM_DNS_USERS:--}
  printf '%s %s %s\n' "$SYSTEM_DNS_SCOPE" "$SYSTEM_DNS_VPN_MODE" "$users"
}

system_dns_signature_matches() {
  local stored
  [ -f "$SYSTEM_DNS_SCOPE_FILE" ] || return 1
  IFS= read -r stored < "$SYSTEM_DNS_SCOPE_FILE" 2>/dev/null || return 1
  [ "$stored" = "$(system_dns_signature)" ]
}

# Active VPN of another app: the first UP tun*/ipsec* interface (IFF_UP is
# bit 0 of the sysfs flags). The module's own interface never counts.
system_dns_vpn_interface() {
  local net="${TM_SYSFS_NET:-/sys/class/net}" path name flags
  for path in "$net"/tun* "$net"/ipsec*; do
    name=${path##*/}
    case "$name" in '' | *[!A-Za-z0-9_.-]*) continue ;; esac
    [ "$name" != "$TUN_NAME" ] && [ "$name" != tailscale0 ] || continue
    IFS= read -r flags < "$path/flags" 2>/dev/null || continue
    case "$flags" in 0x*[13579bBdDfF]) printf '%s\n' "$name"; return 0 ;; esac
  done
  return 1
}

# Private resolvers are reachable only through the tailnet or LAN:
# 100.64.0.0/10, 10/8, 172.16/12 and 192.168/16.
system_dns_private_address() {
  local first second rest
  case "$1" in '' | *[!0-9.]*) return 1 ;; esac
  first=${1%%.*}; rest=${1#*.}; second=${rest%%.*}
  case "$second" in '' | *[!0-9]*) return 1 ;; esac
  case "$first" in
    10) return 0 ;;
    100) [ "$second" -ge 64 ] && [ "$second" -le 127 ] ;;
    172) [ "$second" -ge 16 ] && [ "$second" -le 31 ] ;;
    192) [ "$second" = 168 ] ;;
    *) return 1 ;;
  esac
}

# A public name must resolve through the tailnet resolver. The probe goes to the
# resolver directly, which the chain exempts, so it also works while redirected.
system_dns_probe_public() {
  local output
  if [ -x "$TM_BUSYBOX" ]; then
    output=$(bounded 3 "$TM_BUSYBOX" nslookup example.com "${SYSTEM_DNS_TARGET4}" 2>/dev/null)
  else
    output=$(bounded 3 nslookup example.com "${SYSTEM_DNS_TARGET4}" 2>/dev/null)
  fi
  # The server banner also contains "Address"; require an actual answer section.
  printf '%s\n' "$output" | grep -q '^Name:' || return 1
  printf '%s\n' "$output" | grep -q '^Address' || return 1
}

system_dns_probe() {
  local self answers
  system_dns_probe_public || return 1
  # MagicDNS must also work through the chosen resolver.
  self=$(printf '%s\n' "$SYSTEM_DNS_JSON" |
    sed -n 's/.*"SelfDNSName":[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)
  if [ -n "$self" ] && [ "$self" != null ]; then
    if [ -x "$TM_BUSYBOX" ]; then
      answers=$(bounded 3 "$TM_BUSYBOX" nslookup "$self" "${SYSTEM_DNS_TARGET4}" 2>/dev/null)
    else
      answers=$(bounded 3 nslookup "$self" "${SYSTEM_DNS_TARGET4}" 2>/dev/null)
    fi
    printf '%s\n' "$answers" | awk -v target="$SYSTEM_DNS_TARGET4" '
      /^Address/ { if ($3 != target) found=1 }
      END { exit !found }'
  fi
}

# Active foreign redirects (jumped from OUTPUT/PREROUTING for port 53).
system_dns_active_conflict() {
  {
    iptables -t nat -S OUTPUT 2>/dev/null
    iptables -t nat -S PREROUTING 2>/dev/null
    ip6tables -t nat -S OUTPUT 2>/dev/null
    ip6tables -t nat -S PREROUTING 2>/dev/null
    ip6tables -S OUTPUT 2>/dev/null
    ip6tables -S PREROUTING 2>/dev/null
  } | grep -E -- '--dport 53' | grep -v -E -- "TM_SYSDNS" | head -n 1
}

# A dormant DNS module: a foreign chain whose own rules redirect port 53.
system_dns_other_module() {
  system_dns_foreign_rules | awk '{print $2}' | sort -u | head -n 1
}

# Every non-owned rule in a user chain that touches port 53 ("-A CHAIN ...").
system_dns_foreign_rules() {
  {
    iptables -t nat -S 2>/dev/null
    ip6tables -t nat -S 2>/dev/null
    ip6tables -S 2>/dev/null
  } | grep -E -- '--dport 53' | grep -v -E -- 'TM_SYSDNS' |
    awk '$1 == "-A" && $2 !~ /^(OUTPUT|PREROUTING|POSTROUTING|INPUT|FORWARD)$/'
}

# Human-readable report for the other-module warning: each foreign chain, its
# port-53 rules, whether a builtin chain jumps to it (active) or not (dormant),
# and which boot script or module mentions it. Read-only; never edits rules.
system_dns_other_module_report() {
  local rules chains chain jumps owners all adb
  rules=$(system_dns_foreign_rules)
  [ -n "$rules" ] || return 0
  chains=$(printf '%s\n' "$rules" | awk '{print $2}' | sort -u)
  all=$({ iptables -t nat -S; ip6tables -t nat -S; ip6tables -S; iptables -S; } 2>/dev/null)
  adb=${TM_ADB_ROOT:-/data/adb}
  for chain in $chains; do
    jumps=$(printf '%s\n' "$all" | grep -E -- "^-A (OUTPUT|PREROUTING|INPUT|FORWARD|POSTROUTING) .*-j $chain( |\$)" | head -n 3)
    owners=$(grep -l -s -- "$chain" "$adb"/service.d/* "$adb"/post-fs-data.d/* \
      "$adb"/modules/*/service.sh "$adb"/modules/*/post-fs-data.sh 2>/dev/null |
      grep -v '/TailMate/' | head -n 3)
    if [ -n "$jumps" ]; then
      printf 'Chain %s: ACTIVE, traffic is redirected now\n' "$chain"
    else
      printf 'Chain %s: dormant, nothing jumps to it yet\n' "$chain"
    fi
    if [ -n "$owners" ]; then
      printf '%s\n' "$owners" | sed 's/^/  created by /'
    else
      printf '  created by an unknown script\n'
    fi
    printf '%s\n' "$rules" | awk -v c="$chain" '$2 == c' | sed 's/^-A [^ ]* /  rule: /' | head -n 4
    [ -z "$jumps" ] || printf '%s\n' "$jumps" | sed 's/^/  jump: /'
  done
}

# Android Private DNS: "hostname" (strict DoT to a named server) bypasses the
# port-53 redirect entirely; "opportunistic" falls back to port 53 when the
# resolver does not speak DoT, so only strict mode defeats system-wide DNS.
system_dns_private_mode() {
  local mode
  mode=$(bounded 2 settings get global private_dns_mode 2>/dev/null) || mode=
  case "$mode" in
    off|opportunistic|hostname) printf '%s\n' "$mode" ;;
    *) printf 'opportunistic\n' ;;  # unset means the Android default
  esac
}

system_dns_private_host() {
  local host
  host=$(bounded 2 settings get global private_dns_specifier 2>/dev/null) || host=
  [ "$host" = null ] || printf '%s\n' "$host"
}

# Explicit user action only: switch Private DNS off so strict DoT cannot bypass
# the redirect. Never called automatically.
system_dns_private_off() {
  bounded 3 settings put global private_dns_mode off >/dev/null 2>&1 || {
    echo 'Could not change Android Private DNS' >&2; return 1
  }
  [ "$(system_dns_private_mode)" = off ] || { echo 'Android Private DNS did not switch off' >&2; return 1; }
  log INFO 'Android Private DNS switched off on request'
  echo 'Android Private DNS is off'
}

system_dns_remove_all() {
  local protocol stored4 stored6 node4 node6
  stored4=none; stored6=none; node4=none; node6=none
  rm -f "$SYSTEM_DNS_SCOPE_FILE"
  if [ -f "$SYSTEM_DNS_FLAG" ]; then
    read -r stored4 stored6 node4 node6 < "$SYSTEM_DNS_FLAG" 2>/dev/null || true
  fi
  if system_dns_tool iptables; then
    for protocol in udp tcp; do
      while iptables -t nat -C OUTPUT -p "$protocol" --dport 53 -j "$SYSTEM_DNS_CHAIN" >/dev/null 2>&1; do
        iptables -t nat -D OUTPUT -p "$protocol" --dport 53 -j "$SYSTEM_DNS_CHAIN" >/dev/null 2>&1 || break
      done
    done
    iptables -t nat -F "$SYSTEM_DNS_CHAIN" >/dev/null 2>&1 || true
    iptables -t nat -X "$SYSTEM_DNS_CHAIN" >/dev/null 2>&1 || true
    if [ "$stored4" != none ] && [ "$node4" != none ]; then
      for protocol in udp tcp; do
        while iptables -t nat -C POSTROUTING -o tailscale0 -p "$protocol" --dport 53 -d "$stored4" -j SNAT --to-source "$node4" >/dev/null 2>&1; do
          iptables -t nat -D POSTROUTING -o tailscale0 -p "$protocol" --dport 53 -d "$stored4" -j SNAT --to-source "$node4" >/dev/null 2>&1 || break
        done
      done
    fi
  fi
  if system_dns_tool ip6tables; then
    for protocol in udp tcp; do
      while ip6tables -t nat -C OUTPUT -p "$protocol" --dport 53 -j "$SYSTEM_DNS_CHAIN6" >/dev/null 2>&1; do
        ip6tables -t nat -D OUTPUT -p "$protocol" --dport 53 -j "$SYSTEM_DNS_CHAIN6" >/dev/null 2>&1 || break
      done
      while ip6tables -C OUTPUT -p "$protocol" --dport 53 -j "$SYSTEM_DNS_CHAIN6" >/dev/null 2>&1; do
        ip6tables -D OUTPUT -p "$protocol" --dport 53 -j "$SYSTEM_DNS_CHAIN6" >/dev/null 2>&1 || break
      done
    done
    if [ "$stored6" != none ] && [ "$node6" != none ]; then
      for protocol in udp tcp; do
        while ip6tables -t nat -C POSTROUTING -o tailscale0 -p "$protocol" --dport 53 -d "$stored6" -j SNAT --to-source "$node6" >/dev/null 2>&1; do
          ip6tables -t nat -D POSTROUTING -o tailscale0 -p "$protocol" --dport 53 -d "$stored6" -j SNAT --to-source "$node6" >/dev/null 2>&1 || break
        done
      done
    fi
    ip6tables -t nat -F "$SYSTEM_DNS_CHAIN6" >/dev/null 2>&1 || true
    ip6tables -t nat -X "$SYSTEM_DNS_CHAIN6" >/dev/null 2>&1 || true
    ip6tables -F "$SYSTEM_DNS_CHAIN6" >/dev/null 2>&1 || true
    ip6tables -X "$SYSTEM_DNS_CHAIN6" >/dev/null 2>&1 || true
  fi
}

# Guarded cleanup: never touches netfilter unless this feature owns rules.
system_dns_remove_quiet() {
  rm -f "$SYSTEM_DNS_SCOPE_FILE" "$SYSTEM_DNS_FALLBACK"
  system_dns_owned || return 0
  system_dns_remove_all
  rm -f "$SYSTEM_DNS_MARK"
}

system_dns_chain_present() {
  system_dns_tool iptables && iptables -t nat -S "$SYSTEM_DNS_CHAIN" >/dev/null 2>&1
}

# Netfilter half of the applied check, for the targets saved in the flag file.
# It needs no daemon query, so status can run it concurrently.
system_dns_rules_present() {
  local stored4 stored6 node4 node6
  [ -f "$SYSTEM_DNS_FLAG" ] || return 1
  read -r stored4 stored6 node4 node6 < "$SYSTEM_DNS_FLAG" 2>/dev/null || return 1
  system_dns_chain_present &&
    iptables -t nat -C OUTPUT -p udp --dport 53 -j "$SYSTEM_DNS_CHAIN" >/dev/null 2>&1 &&
    iptables -t nat -C OUTPUT -p tcp --dport 53 -j "$SYSTEM_DNS_CHAIN" >/dev/null 2>&1 || return 1
  if [ "$stored4" != none ] && [ "$node4" != none ]; then
    iptables -t nat -C POSTROUTING -o tailscale0 -p udp --dport 53 -d "$stored4" -j SNAT --to-source "$node4" >/dev/null 2>&1 || return 1
    iptables -t nat -C POSTROUTING -o tailscale0 -p tcp --dport 53 -d "$stored4" -j SNAT --to-source "$node4" >/dev/null 2>&1 || return 1
  fi
}

system_dns_targets_match() {
  local stored4 stored6 node4 node6
  [ -f "$SYSTEM_DNS_FLAG" ] || return 1
  read -r stored4 stored6 node4 node6 < "$SYSTEM_DNS_FLAG" 2>/dev/null || return 1
  [ "$stored4" = "${SYSTEM_DNS_TARGET4:-none}" ] && [ "$stored6" = "${SYSTEM_DNS_TARGET6:-none}" ]
}

system_dns_scope_ready() {
  [ -n "${SYSTEM_DNS_SCOPE_LOADED:-}" ] && return 0
  system_dns_scope_load
  SYSTEM_DNS_SCOPE_LOADED=1
}

# Everything except the netfilter rules matches the desired configuration:
# resolver, scope, VPN handling and the current work profiles.
system_dns_state_ok() {
  system_dns_owned || return 1
  system_dns_discover || return 1
  system_dns_scope_ready
  [ "$SYSTEM_DNS_RULES" = 1 ] && system_dns_signature_matches && system_dns_targets_match
}

system_dns_applied() { system_dns_state_ok && system_dns_rules_present; }

# Nothing to re-apply: either the rules are current, or scope "work" without a
# work profile was applied as "no rules" for the current profile set.
system_dns_current() {
  system_dns_owned || return 1
  system_dns_discover || return 1
  system_dns_scope_ready
  if [ "$SYSTEM_DNS_RULES" = 0 ]; then system_dns_signature_matches; return $?; fi
  system_dns_applied
}

# Scope and VPN exclusions shared by the IPv4 and IPv6 chains: TOOL TABLE CHAIN.
system_dns_exclusions() {
  local tool="$1" table="$2" chain="$3" range
  if [ "$SYSTEM_DNS_VPN_MODE" = skip ]; then
    # Queries Android routes into another VPN keep that VPN's resolver.
    "$tool" -t "$table" -A "$chain" -o tun+ -j RETURN || return 1
    "$tool" -t "$table" -A "$chain" -o ipsec+ -j RETURN || return 1
  fi
  if [ "$SYSTEM_DNS_SCOPE" = personal ]; then
    for range in $SYSTEM_DNS_RANGES; do
      "$tool" -t "$table" -A "$chain" -m owner --uid-owner "$range" -j RETURN || return 1
    done
  fi
}

# Final port-53 rule for one protocol: TOOL TABLE CHAIN PROTOCOL ACTION...
# Scope "work" matches only the work profiles' uid ranges.
system_dns_redirect() {
  local tool="$1" table="$2" chain="$3" protocol="$4" range
  shift 4
  if [ "$SYSTEM_DNS_SCOPE" = work ]; then
    for range in $SYSTEM_DNS_RANGES; do
      "$tool" -t "$table" -A "$chain" -p "$protocol" --dport 53 -m owner --uid-owner "$range" "$@" || return 1
    done
    return 0
  fi
  "$tool" -t "$table" -A "$chain" -p "$protocol" --dport 53 "$@"
}

# IPv6 fallback when NAT is missing: reject port 53 instead of leaking
# carrier IPv6 resolvers, so lookups fall back to the redirected IPv4 path.
system_dns_apply6() {
  system_dns_tool ip6tables || return 1
  if ip6tables -t nat -S >/dev/null 2>&1 && [ -n "$SYSTEM_DNS_TARGET6" ] && [ -n "$SYSTEM_DNS_NODE6" ]; then
    ip6tables -t nat -N "$SYSTEM_DNS_CHAIN6" || return 1
    ip6tables -t nat -A "$SYSTEM_DNS_CHAIN6" -m mark --mark 0x80000/0xff0000 -j RETURN || return 1
    ip6tables -t nat -A "$SYSTEM_DNS_CHAIN6" -d ::1/128 -j RETURN || return 1
    ip6tables -t nat -A "$SYSTEM_DNS_CHAIN6" -d "$SYSTEM_DNS_TARGET6" -j RETURN || return 1
    system_dns_exclusions ip6tables nat "$SYSTEM_DNS_CHAIN6" || return 1
    system_dns_redirect ip6tables nat "$SYSTEM_DNS_CHAIN6" udp -j DNAT --to-destination "[$SYSTEM_DNS_TARGET6]:53" || return 1
    system_dns_redirect ip6tables nat "$SYSTEM_DNS_CHAIN6" tcp -j DNAT --to-destination "[$SYSTEM_DNS_TARGET6]:53" || return 1
    ip6tables -t nat -I OUTPUT 1 -p udp --dport 53 -j "$SYSTEM_DNS_CHAIN6" || return 1
    ip6tables -t nat -I OUTPUT 1 -p tcp --dport 53 -j "$SYSTEM_DNS_CHAIN6" || return 1
    ip6tables -t nat -I POSTROUTING 1 -o tailscale0 -p udp --dport 53 -d "$SYSTEM_DNS_TARGET6" -j SNAT --to-source "$SYSTEM_DNS_NODE6" || return 1
    ip6tables -t nat -I POSTROUTING 1 -o tailscale0 -p tcp --dport 53 -d "$SYSTEM_DNS_TARGET6" -j SNAT --to-source "$SYSTEM_DNS_NODE6" || return 1
    return 0
  fi
  ip6tables -N "$SYSTEM_DNS_CHAIN6" || return 1
  ip6tables -A "$SYSTEM_DNS_CHAIN6" -m mark --mark 0x80000/0xff0000 -j RETURN || return 1
  ip6tables -A "$SYSTEM_DNS_CHAIN6" -d ::1/128 -j RETURN || return 1
  system_dns_exclusions ip6tables filter "$SYSTEM_DNS_CHAIN6" || return 1
  system_dns_redirect ip6tables filter "$SYSTEM_DNS_CHAIN6" udp -j REJECT --reject-with icmp6-port-unreachable || return 1
  system_dns_redirect ip6tables filter "$SYSTEM_DNS_CHAIN6" tcp -j REJECT --reject-with tcp-reset || return 1
  ip6tables -I OUTPUT 1 -p udp --dport 53 -j "$SYSTEM_DNS_CHAIN6" || return 1
  ip6tables -I OUTPUT 1 -p tcp --dport 53 -j "$SYSTEM_DNS_CHAIN6" || return 1
}

system_dns_apply() {
  local protocol conflict
  system_dns_tool iptables || { echo 'iptables is required for system-wide DNS' >&2; return 1; }
  daemon_running || { echo 'The owned Tailscale daemon must be running' >&2; return 1; }
  system_dns_discover || { echo 'Could not read the tailnet DNS configuration from the daemon' >&2; return 1; }
  [ -n "$SYSTEM_DNS_TARGET4" ] || { echo 'The tailnet has no IPv4 DNS nameserver; configure one in your coordination server' >&2; return 1; }
  system_dns_scope_load
  SYSTEM_DNS_SCOPE_LOADED=1
  if [ "$SYSTEM_DNS_RULES" = 0 ]; then
    # Scope "work" without a work profile: nothing to redirect until one exists.
    system_dns_remove_all
    rm -f "$SYSTEM_DNS_MARK"
    if system_dns_enabled; then system_dns_desired > "$SYSTEM_DNS_FLAG" || return 1; fi
    system_dns_signature > "$SYSTEM_DNS_SCOPE_FILE" || return 1
    log WARN 'System-wide DNS scope is the work profile, but no work profile exists'
    return 0
  fi
  conflict=$(system_dns_active_conflict)
  if [ -n "$conflict" ]; then
    echo 'Another DNS redirect is active; disable the other DNS module before enabling system-wide DNS' >&2
    return 1
  fi
  # Status 3: the resolver does not answer; callers may fall back instead.
  system_dns_probe || {
    echo 'The tailnet resolver did not answer the DNS probe (public and MagicDNS names); check the tailnet DNS configuration' >&2
    return 3
  }
  system_dns_remove_all
  iptables -t nat -N "$SYSTEM_DNS_CHAIN" || return 1
  iptables -t nat -A "$SYSTEM_DNS_CHAIN" -m mark --mark 0x80000/0xff0000 -j RETURN || { system_dns_remove_all; return 1; }
  iptables -t nat -A "$SYSTEM_DNS_CHAIN" -d 127.0.0.0/8 -j RETURN || { system_dns_remove_all; return 1; }
  iptables -t nat -A "$SYSTEM_DNS_CHAIN" -d "$SYSTEM_DNS_TARGET4" -j RETURN || { system_dns_remove_all; return 1; }
  system_dns_exclusions iptables nat "$SYSTEM_DNS_CHAIN" || { system_dns_remove_all; return 1; }
  for protocol in udp tcp; do
    system_dns_redirect iptables nat "$SYSTEM_DNS_CHAIN" "$protocol" -j DNAT --to-destination "$SYSTEM_DNS_TARGET4:53" || { system_dns_remove_all; return 1; }
  done
  for protocol in udp tcp; do
    iptables -t nat -I OUTPUT 1 -p "$protocol" --dport 53 -j "$SYSTEM_DNS_CHAIN" || { system_dns_remove_all; return 1; }
  done
  if [ -n "$SYSTEM_DNS_NODE4" ]; then
    for protocol in udp tcp; do
      iptables -t nat -I POSTROUTING 1 -o tailscale0 -p "$protocol" --dport 53 -d "$SYSTEM_DNS_TARGET4" -j SNAT --to-source "$SYSTEM_DNS_NODE4" || { system_dns_remove_all; return 1; }
    done
  fi
  if ! system_dns_apply6; then
    log WARN 'IPv6 DNS is not redirected'
  fi
  : > "$SYSTEM_DNS_MARK" || { system_dns_remove_all; return 1; }
  # Cleanup reads the SNAT targets from the flag file; keep it current when a
  # changed resolver is re-applied (enable writes it itself after this).
  if system_dns_enabled; then system_dns_desired > "$SYSTEM_DNS_FLAG" || { system_dns_remove_all; return 1; }; fi
  system_dns_signature > "$SYSTEM_DNS_SCOPE_FILE" || { system_dns_remove_all; return 1; }
  rm -f "$SYSTEM_DNS_FALLBACK"
}

# Lift the redirect while the resolver is down; the flag file keeps the target
# so the watch can probe it and restore the rules.
system_dns_fall_back() {
  system_dns_remove_all
  rm -f "$SYSTEM_DNS_MARK"
  if [ ! -f "$SYSTEM_DNS_FALLBACK" ]; then
    : > "$SYSTEM_DNS_FALLBACK"
    log WARN "Tailnet resolver ${SYSTEM_DNS_TARGET4:-} is not answering; apps use Android's DNS until it answers again"
  fi
}

system_dns_outage_fallback() {
  load_advanced
  [ "$ADVANCED_DNS_OUTAGE" = fallback ]
}

system_dns_sync() {
  local status
  if system_dns_enabled; then
    if daemon_running; then
      system_dns_discover || { log WARN 'System-wide DNS could not read the tailnet configuration'; return 1; }
      system_dns_current && return 0
      system_dns_apply
      status=$?
      [ "$status" != 0 ] || return 0
      if [ "$status" = 3 ] && system_dns_outage_fallback; then
        system_dns_fall_back
        return 0
      fi
      log WARN 'System-wide DNS could not be applied'
      return 1
    else
      system_dns_remove_quiet
    fi
  else
    system_dns_remove_quiet
  fi
}

# Resolver watch, run by the supervisor about every 15 s under the control lock.
# FAILURES is the caller's count of consecutive failed probes; status 3 reports
# a failed probe. One lost UDP reply does not lift the redirect, two in a row do.
system_dns_watch() {
  local failures="$1" stored6 node4 node6
  system_dns_enabled && daemon_running || return 0
  if ! system_dns_outage_fallback; then
    rm -f "$SYSTEM_DNS_FALLBACK"
    return 0
  fi
  # The applied target is in the flag file; no daemon query is needed.
  read -r SYSTEM_DNS_TARGET4 stored6 node4 node6 < "$SYSTEM_DNS_FLAG" 2>/dev/null || return 0
  case "$SYSTEM_DNS_TARGET4" in '' | none) return 0 ;; esac
  if [ -f "$SYSTEM_DNS_FALLBACK" ]; then
    system_dns_probe_public || return 3
    if system_dns_apply >/dev/null 2>&1; then
      log INFO 'Tailnet resolver answers again; system-wide DNS is restored'
    fi
    return 0
  fi
  system_dns_rules_present || return 0
  system_dns_probe_public && return 0
  [ "$failures" -ge 1 ] && system_dns_fall_back
  return 3
}
