/**
 * Deterministic local-non-loopback IPv4 selection for the test harness.
 *
 * WHY THIS FILE EXISTS (2026-12-10 regression):
 * Three files hardcoded `STAGEMIND_TEST_LAN_IP ?? '10.0.0.40'` as the address
 * the test *client* connects to (and, in witness.test.ts, binds the server to)
 * when exercising the LAN trust tier. On any host where 10.0.0.40 is not a
 * local interface, every LAN test spent its whole timeout on a SYN to a
 * non-local host and failed, while loopback passed in milliseconds — so the
 * LAN-auth code path was silently untested.
 *
 * The invariants these helpers enforce:
 *   - We NEVER contact a non-local host. A configured override is validated
 *     against the live interface table and rejected if it is not a valid local
 *     non-loopback IPv4 address.
 *   - We NEVER guess. If the host has no usable non-loopback IPv4, the caller
 *     fails loudly (throws) — never falls back to a hardcoded address, and
 *     never runs a "LAN" test against loopback.
 *   - Real LAN vs loopback stays a genuine, distinct trust tier: loopback is
 *     trusted by design (the operator's own machine), so a test that claims to
 *     be driving a *remote* peer must actually originate off-loopback.
 *   - Selection is deterministic and works with WSL, whose eth0 interface uses
 *     a private 172.x address that is indistinguishable by range alone from a
 *     container bridge; virtual/container adapters are excluded by interface
 *     name instead of excluding a whole address range a real NIC may use.
 */

import { networkInterfaces } from 'node:os';
import { isIPv4 } from 'node:net';

export interface LanAddressRecord {
  address?: string;
  family?: string | number;
  internal?: boolean;
}

export type LanInterfaceTable = Record<string, LanAddressRecord[] | undefined>;

export interface LanIPv4Entry {
  address: string;
  internal: boolean;
  iface: string;
}

export interface LanSelectionOptions {
  interfaces?: LanInterfaceTable;
  override?: string;
}

const VIRTUAL_INTERFACE_PATTERNS = [
  /^lo$/i,
  /^docker/i,
  /^br-/i,
  /^br\d*$/i,
  /^veth[0-9a-f]/i,
  /^virbr/i,
  /^vmnet/i,
  /^vboxnet/i,
  /^tun/i,
  /^tap/i,
  /^wg/i,
  /^tailscale/i,
  /^zt/i,
  /^utun/i,
  /^bridge\d*$/i,
  /^podman/i,
  /^cni/i,
  /^flannel/i,
  /^kube/i,
  /^calico/i,
  /^cilium/i,
  /^lxdbr/i,
  /^incusbr/i,
  /^lxcbr/i,
  /^awdl/i,
  /^llw/i,
];

function isIPv4Family(family: string | number | undefined): boolean {
  return family === undefined || family === 'IPv4' || family === 4;
}

function isValidIPv4(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  return isIPv4(value) && /^\d{1,3}(?:\.\d{1,3}){3}$/.test(value);
}

function isLoopbackAddress(address: string): boolean {
  return /^127\./.test(address);
}

function isUnspecifiedAddress(address: string): boolean {
  return /^0\./.test(address);
}

function isLinkLocalAddress(address: string): boolean {
  return /^169\.254\./.test(address);
}

function isOverlayAddress(address: string): boolean {
  return /^100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\./.test(address);
}

function isMulticastOrReservedAddress(address: string): boolean {
  return /^(22[4-9]|23\d|24\d|25[0-5])\./.test(address);
}

export function isVirtualInterface(iface: string): boolean {
  return VIRTUAL_INTERFACE_PATTERNS.some((pattern) => pattern.test(iface));
}

/** Read the host's IPv4 interface table, optionally supplied for tests. */
export function localIPv4s(
  table: LanInterfaceTable = networkInterfaces() as LanInterfaceTable,
): LanIPv4Entry[] {
  const out: LanIPv4Entry[] = [];
  for (const [iface, addrs] of Object.entries(table)) {
    for (const entry of addrs ?? []) {
      if (!isIPv4Family(entry.family)) continue;
      if (!isValidIPv4(entry.address)) continue;
      out.push({ address: entry.address, internal: Boolean(entry.internal), iface });
    }
  }
  return out;
}

function describeEntry(entry: LanIPv4Entry): string {
  return `${entry.address}(${entry.iface}${entry.internal ? ', internal' : ''})`;
}

function describeEntries(entries: LanIPv4Entry[]): string {
  return entries.map(describeEntry).join(', ') || '(none)';
}

function rejectionReasons(entry: LanIPv4Entry): string[] {
  const reasons: string[] = [];
  if (entry.internal) reasons.push('internal/loopback');
  if (isLoopbackAddress(entry.address)) reasons.push('loopback range');
  if (isUnspecifiedAddress(entry.address)) reasons.push('unspecified');
  if (isLinkLocalAddress(entry.address)) reasons.push('link-local');
  if (isOverlayAddress(entry.address)) reasons.push('overlay/CGNAT');
  if (isMulticastOrReservedAddress(entry.address)) reasons.push('multicast/reserved');
  if (isVirtualInterface(entry.iface)) reasons.push('virtual/container interface');
  return reasons;
}

/**
 * Select the LAN IPv4 address LAN-connecting test clients will dial.
 *
 * Deterministic and validated:
 *   1. An explicit override is used ONLY if it is a syntactically valid IPv4
 *      address assigned to a live non-internal, non-loopback local interface.
 *      Malformed, non-local, loopback and internal-only overrides throw.
 *   2. Otherwise auto-select from non-internal, non-loopback IPv4 entries,
 *      excluding virtual/container adapter names (docker0, br-*, veth*, ...)
 *      and special-purpose addresses (link-local, multicast, CGNAT/overlay).
 *      Candidates are ordered by interface name then address.
 *   3. If nothing qualifies, throw an actionable diagnostic listing every local
 *      IPv4 and why it was excluded.
 */
export function selectLanIPv4(options: LanSelectionOptions = {}): string {
  const table = options.interfaces ?? (networkInterfaces() as LanInterfaceTable);
  const entries = localIPv4s(table);
  const override = options.override;

  if (override !== undefined && override !== '') {
    if (!isValidIPv4(override)) {
      throw new Error(
        `STAGEMIND_TEST_LAN_IP=${JSON.stringify(override)} is not a valid IPv4 address. ` +
          'Refusing to use a malformed LAN test address. ' +
          `Local IPv4s: ${describeEntries(entries)}. ` +
          'Set STAGEMIND_TEST_LAN_IP to a real local non-loopback IPv4, or unset it to auto-select.',
      );
    }
    const matches = entries.filter((entry) => entry.address === override);
    if (matches.length === 0) {
      throw new Error(
        `STAGEMIND_TEST_LAN_IP=${override} is not a local interface address on this host. ` +
          'Refusing to run LAN tests against a non-local host. ' +
          `Local IPv4s: ${describeEntries(entries)}. ` +
          'Set it to a real local non-loopback IPv4, or unset it to auto-select.',
      );
    }
    const usable = matches.filter(
      (entry) =>
        !entry.internal &&
        !isLoopbackAddress(entry.address) &&
        !isUnspecifiedAddress(entry.address) &&
        !isMulticastOrReservedAddress(entry.address),
    );
    if (usable.length === 0) {
      throw new Error(
        `STAGEMIND_TEST_LAN_IP=${override} resolves only to loopback/internal interface(s) ` +
          `(${matches.map(describeEntry).join(', ')}). ` +
          'LAN tests must use a non-loopback address so authentication is actually exercised. ' +
          `Local IPv4s: ${describeEntries(entries)}.`,
      );
    }
    return override;
  }

  const evaluated = entries.map((entry) => ({ entry, reasons: rejectionReasons(entry) }));
  const candidates = evaluated
    .filter(({ reasons }) => reasons.length === 0)
    .map(({ entry }) => entry)
    .sort((a, b) => {
      if (a.iface !== b.iface) return a.iface < b.iface ? -1 : 1;
      if (a.address !== b.address) return a.address < b.address ? -1 : 1;
      return 0;
    });

  if (candidates.length === 0) {
    const details = evaluated.length
      ? evaluated
          .map(({ entry, reasons }) =>
            `${describeEntry(entry)}${reasons.length ? `: ${reasons.join('; ')}` : ''}`)
          .join(', ')
      : '(none)';
    throw new Error(
      'No usable non-loopback LAN IPv4 found on this host; LAN tests cannot run. ' +
        'Only internal, loopback, virtual/container or special-purpose addresses are present. ' +
        'Connect a real network interface (or set STAGEMIND_TEST_LAN_IP to a real local non-loopback IPv4) and re-run. ' +
        `Local IPv4s: ${details}.`,
    );
  }

  return candidates[0].address;
}

/**
 * The address LAN-connecting test clients will dial. Reads
 * STAGEMIND_TEST_LAN_IP unless an explicit selection option is supplied.
 */
export function lanIPv4(
  options: { interfaces?: LanInterfaceTable; override?: string } = {},
): string {
  const override = options.override !== undefined
    ? options.override
    : process.env.STAGEMIND_TEST_LAN_IP;
  return selectLanIPv4({ interfaces: options.interfaces, override });
}
