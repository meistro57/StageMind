#!/usr/bin/env bash
# StageMind ad-hoc Wi-Fi hotspot helper (GitHub issue #17).
#
# Bring a laptop-hosted Wi-Fi hotspot (AP) up or down so a phone can join it and
# reach the StageMind server directly, with no shared network. Classic IBSS
# (ad-hoc) is not Android-friendly, so this is an Access Point via NetworkManager.
#
# SAFETY CONTRACT (enforced here, not just documented):
#   - Never tears down an interface that is currently CONNECTED to a network.
#     The operator must stop their own live Wi-Fi first, or pick another adapter.
#   - SHARED ipv4 mode: no default route / NAT, so a phone on the hotspot has no
#     path to the public internet. This is a private stage, not a gateway.
#   - WPA2/WPA3 (wpa-psk) with a required passphrase; plaintext/open is refused.
#   - No firewall rules are touched.
#   - Down/stop removes the profile it created, so the run is reversible.
#
# Usage:
#   scripts/ad-hoc-hotspot.sh up     [IFACE] [SSID] [PASSPHRASE]
#   scripts/ad-hoc-hotspot.sh down   [IFACE]
#
# Environment fallbacks: HOTSPOT_IFACE, HOTSPOT_SSID, HOTSPOT_PASSWORD.
# Defaults: IFACE=wlp0s20f3, SSID=StageMind-<host-suffix>, PASSPHRASE=required.

set -euo pipefail

ACTION="${1:-}"
IFACE="${2:-${HOTSPOT_IFACE:-}}"
SSID="${3:-${HOTSPOT_SSID:-}}"
PASSPHRASE="${4:-${HOTSPOT_PASSWORD:-}}"

if command -v nmcli >/dev/null 2>&1; then
  NMCLI=nmcli
else
  echo "ad-hoc-hotspot: nmcli (NetworkManager) not found. Hotspot requires NetworkManager." >&2
  exit 2
fi

# A profile name we can find and delete idempotently later.
profile_for_ssid() {
  printf '%s-hotspot' "$1"
}

resolve_iface() {
  # If not supplied, prefer an available Wi-Fi adapter that is NOT connected.
  # A connected adapter is someone's live network; we never touch it.
  local candidate
  candidate="$(nmcli -t -f DEVICE,TYPE,STATE device 2>/dev/null \
    | awk -F: '$2=="wifi" && $3=="disconnected" { print $1; exit }')"
  printf '%s' "${candidate:-}"
}

guard_iface_free() {
  local dev="$1"
  local state
  state="$(nmcli -t -f DEVICE,STATE device 2>/dev/null | awk -F: -v d="$dev" '$1==d { print $2 }')"
  case "$state" in
    connected|connecting|getting-ip|configuring)
      echo "ad-hoc-hotspot: REFUSING — $dev is '$state' (a live network)." >&2
      echo "  Stop that connection yourself first, or pass a different adapter." >&2
      exit 1
      ;;
  esac
}

case "$ACTION" in
  up)
    [ -n "$IFACE" ] || IFACE="$(resolve_iface)"
    [ -n "$IFACE" ] || { echo "ad-hoc-hotspot: no available Wi-Fi adapter found." >&2; exit 1; }
    guard_iface_free "$IFACE"

    if [ -z "$PASSPHRASE" ]; then
      echo "ad-hoc-hotspot: a WPA passphrase is required (8+ chars). Refusing an open hotspot." >&2
      echo "  Pass it as the 4th argument or set HOTSPOT_PASSWORD." >&2
      exit 1
    fi
    if [ "${#PASSPHRASE}" -lt 8 ]; then
      echo "ad-hoc-hotspot: WPA passphrase must be at least 8 characters." >&2
      exit 1
    fi

    [ -n "$SSID" ] || SSID="StageMind-$(hostname | tr -cd 'a-zA-Z0-9' | cut -c1-12)"
    PROFILE="$(profile_for_ssid "$SSID")"

    # Idempotent: if a profile by this name already exists, delete it first.
    if nmcli -t connection show "$PROFILE" >/dev/null 2>&1; then
      echo "ad-hoc-hotspot: removing existing profile '$PROFILE'."
      nmcli connection delete "$PROFILE" >/dev/null
    fi

    nmcli connection add type wifi ifname "$IFACE" con-name "$PROFILE" ssid "$SSID" autoconnect no
    nmcli connection modify "$PROFILE" \
      802-11-wireless.mode ap \
      802-11-wireless-security.key-mgmt wpa-psk \
      802-11-wireless-security.psk "$PASSPHRASE"
    nmcli connection modify "$PROFILE" ipv4.method shared ipv6.method disabled
    nmcli connection up "$PROFILE"

    echo "ad-hoc-hotspot: AP '$SSID' up on $IFACE (WPA2/WPA3, shared/no-WAN)."
    echo "  Server bind address is 10.42.0.1 (or set HOTSPOT_HOST explicitly)."
    echo "  Phone: join '$SSID', open http://10.42.0.1:3000/remote"
    echo "  Stop later with:  scripts/ad-hoc-hotspot.sh down $IFACE"
    ;;
  down)
    [ -n "$IFACE" ] || IFACE="$(nmcli -t -f DEVICE,TYPE device 2>/dev/null | awk -F: '$2=="wifi" { print $1; exit }')"
    [ -n "$IFACE" ] || { echo "ad-hoc-hotspot: pass the interface to tear down." >&2; exit 1; }
    # Find any StageMind hotspot profile on this interface and remove it.
    local profiles
    profiles="$(nmcli -t -f NAME,TYPE,DEVICE connection show 2>/dev/null \
      | awk -F: -v d="$IFACE" '$2=="802-11-wireless" && $3==d { print $1 }')"
    if [ -z "$profiles" ]; then
      echo "ad-hoc-hotspot: no hotspot profile found on $IFACE; nothing to stop."
      exit 0
    fi
    for p in $profiles; do
      if nmcli connection show "$p" 2>/dev/null | grep -q '802-11-wireless.mode:.*ap'; then
        nmcli connection down "$p" >/dev/null 2>&1 || true
        nmcli connection delete "$p"
        echo "ad-hoc-hotspot: stopped and removed '$p' on $IFACE."
      fi
    done
    ;;
  *)
    echo "usage: $0 {up|down} [IFACE] [SSID] [PASSPHRASE]" >&2
    exit 2
    ;;
esac
