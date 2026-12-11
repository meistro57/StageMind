// Ad-hoc Wi-Fi hotspot mode (GitHub issue #17).
//
// The goal: run a show with no shared network at all. The laptop hosts a local
// Wi-Fi hotspot (access point / "AP"), the phone joins it, and the phone reaches
// the StageMind server at the hotspot's own address. Nothing here reaches the
// public internet, and nothing here tears down the operator's live network.
//
// Why an AP, not classic ad-hoc (IBSS): Android phones will not join an IBSS
// network in any normal flow. A laptop-hosted hotspot is the only phone-friendly
// interpretation, and NetworkManager's shared hotspot is the supported path on
// Pop!_OS.
//
// This module is DELIBERATELY side-effect free. It computes a plan and a bind
// address; it never calls nmcli, never changes interface state, and never binds
// a socket. The operator (or scripts/ad-hoc-hotspot.sh) executes the plan with
// an explicit action. That separation is the safety boundary: a bug here cannot
// drop a network connection, because nothing here can touch one.

import { networkInterfaces } from 'node:os';

/**
 * The address NetworkManager assigns to its own shared-hotspot interface.
 * This is the documented default for `nmcli dev wifi hotspot` in shared mode;
 * the server binds to it so the phone's browser reaches the stage directly.
 */
export const NM_HOTSPOT_ADDRESS = '10.42.0.1';

/** Default hotspot SSID prefix. The operator may override the whole name. */
export const DEFAULT_SSID = 'StageMind';

// A Wi-Fi SSID is up to 32 bytes of printable text, but an SSID with spaces or
// shell metacharacters is both a footgun in the generated nmcli command and
// awkward to type on a phone. Restrict to a conservative, quote-free token so
// the emitted command is unambiguous without shell-quoting the SSID.
const SSID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;

export interface HotspotSettings {
  /** Network interface that will host the AP (e.g. wlp0s20f3). */
  iface?: string;
  /** SSID broadcast to the phone. Default `${DEFAULT_SSID}-<short>`. */
  ssid?: string;
  /** WPA passphrase. Empty/omitted => refuse to plan a hotspot at all. */
  password?: string;
  /** Address the server should bind to on the hotspot interface. */
  bindAddress?: string;
}

export interface HotspotPlan {
  iface: string;
  ssid: string;
  /** Present only so callers can confirm a password was supplied; never logged. */
  hasPassword: boolean;
  bindAddress: string;
  /** nmcli commands (create hotspot). */
  create: string[];
  /** nmcli commands (stop hotspot). */
  stop: string[];
  /** Human-readable cautions for the operator. */
  warnings: string[];
}

export type HotspotPlanFailure =
  | { ok: false; reason: 'missing_password' }
  | { ok: false; reason: 'bad_ssid' }
  | { ok: false; reason: 'bad_bind_address' }
  | { ok: false; reason: 'bad_iface' };

export type HotspotPlanResult = { ok: true; plan: HotspotPlan } | HotspotPlanFailure;

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function isPrivateIpv4(address: string): boolean {
  const m = IPV4_RE.exec(address);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  const valid = m.slice(1).every((octet) => Number(octet) >= 0 && Number(octet) <= 255);
  if (!valid) return false;
  return (
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254)
  );
}

/** A Wi-Fi interface name the OS would issue (wlan/wlp/wls). */
const WIFI_IFACE_RE = /^(wlan|wlp|wls)\d/;

/**
 * Resolve the bind address for HOTSPOT mode. Precedence:
 *   1. explicit HOTSPOT_HOST env (validated as a private IPv4 literal);
 *   2. the address already assigned to the hotspot interface (if this be
 *      run again after the AP exists);
 *   3. NetworkManager's documented shared-hotspot default 10.42.0.1.
 */
export function hotspotBindAddress(env: NodeJS.ProcessEnv, iface?: string): string | null {
  const explicit = env.HOTSPOT_HOST?.trim();
  if (explicit) return isPrivateIpv4(explicit) ? explicit : null;

  const probeIface = iface || env.HOTSPOT_IFACE?.trim();
  if (probeIface) {
    const addrs = networkInterfaces()[probeIface] ?? [];
    const v4 = addrs.filter((a) => a.family === 'IPv4' && !a.internal).map((a) => a.address);
    if (v4.length > 0 && isPrivateIpv4(v4[0])) return v4[0];
  }
  return NM_HOTSPOT_ADDRESS;
}

/**
 * Build a safe, idempotent hotspot plan. No side effects. This is the single
 * place that decides what commands an operator should run; tests assert on the
 * plan rather than on live nmcli output.
 */
export function buildHotspotPlan(settings: HotspotSettings): HotspotPlanResult {
  const iface = (settings.iface ?? '').trim();
  if (!iface || !WIFI_IFACE_RE.test(iface)) {
    return { ok: false, reason: 'bad_iface' };
  }

  if (!settings.password) {
    return { ok: false, reason: 'missing_password' };
  }

  const ssid = (settings.ssid ?? DEFAULT_SSID).trim();
  if (!SSID_RE.test(ssid)) {
    return { ok: false, reason: 'bad_ssid' };
  }

  const bindAddress = (settings.bindAddress ?? NM_HOTSPOT_ADDRESS).trim();
  if (!isPrivateIpv4(bindAddress)) {
    return { ok: false, reason: 'bad_bind_address' };
  }

  // The profile name is what nmcli uses to idempotently stop the hotspot later.
  const profile = `${ssid}-hotspot`;
  // 'shared' is NetworkManager's no-WAN mode: no NAT, no default route to the
  // internet, only the link between laptop and phone. That is exactly the
  // property the issue wants — a private stage, not a gateway.
  const create = [
    `nmcli connection add type wifi ifname ${iface} con-name ${profile} ssid ${ssid} autoconnect no`,
    `nmcli connection modify ${profile} 802-11-wireless.mode ap 802-11-wireless-security.key-mgmt wpa-psk 802-11-wireless-security.psk "${settings.password}"`,
    `nmcli connection modify ${profile} ipv4.method shared ipv6.method disabled`,
    `nmcli connection up ${profile}`,
  ];
  const stop = [`nmcli connection down ${profile}`, `nmcli connection delete ${profile}`];

  const warnings = [
    'The hotspot runs in SHARED mode: no default route to the internet, so a phone on it cannot reach the public network. That is intentional.',
    'If the interface is currently connected to another network, the hotspot will not replace it without the operator stopping that connection first. Never tear down a live network automatically.',
  ];

  return {
    ok: true,
    plan: { iface, ssid, hasPassword: Boolean(settings.password), bindAddress, create, stop, warnings },
  };
}
