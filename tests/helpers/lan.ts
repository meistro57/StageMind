/**
 * Deterministic local-non-loopback IPv4 selection for the test harness.
 *
 * WHY THIS FILE EXISTS (2026-12-10 regression):
 * Three files hardcoded `STAGEMIND_TEST_LAN_IP ?? '10.0.0.40'` as the address
 * the test *client* connects to (and, in witness.test.ts, binds the server to)
 * when exercising the LAN trust tier. On any host where 10.0.0.40 is not a
 * local interface, every LAN test spent its whole timeout on a SYN to a
 * non-local host (12 × ~2000ms) and failed, while loopback passed in 16ms —
 * so the LAN-auth code path was silently untested.
 *
 * The invariant these helpers enforce:
 *   - We NEVER contact a non-local host. A configured override is validated
 *     against the live interface table and rejected if it is not local.
 *   - We NEVER guess. If the host has no usable non-loopback IPv4, the caller
 *     must fail loudly (throw) or emit an explicit t.skip — never fall back to
 *     a hardcoded address, and never run a "LAN" test against loopback.
 *   - Real LAN vs loopback stays a genuine, distinct trust tier: loopback is
 *     trusted by design (the operator's own machine), so a test that claims to
 *     be driving a *remote* peer must actually originate off-loopback.
 */

import { networkInterfaces } from 'node:os';

/** IPv4-mapped and container/overlay ranges that are local but NOT "the LAN." */
function isContainerOrOverlay(addr: string): boolean {
  // Docker's default bridge (172.17.0.0/16) and user-defined bridge pools
  // (172.18–172.31) live inside 172.16.0.0/12. They are reachable and local,
  // but dialing a docker bridge is not evidence that LAN auth works, so we
  // exclude that whole block rather than risk treating a container network as
  // the rehearsal room.
  if (/^172\.(1[6-9]|2[0-9]|3[01])\./.test(addr)) return true;
  // CGNAT (Tailscale 100.64.0.0/10) and other special-purpose space.
  if (/^100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\./.test(addr)) return true;
  return false;
}

/** Read the host's live IPv4 interface table as { address, internal, iface }. */
export function localIPv4s(): Array<{ address: string; internal: boolean; iface: string }> {
  const out: Array<{ address: string; internal: boolean; iface: string }> = [];
  for (const [iface, addrs] of Object.entries(networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family === 'IPv4') out.push({ address: a.address, internal: a.internal, iface });
    }
  }
  return out;
}

function isLocalAddress(addr: string): boolean {
  return localIPv4s().some((a) => a.address === addr);
}

/**
 * The address LAN-connecting test clients will dial. Deterministic and
 * validated:
 *   1. STAGEMIND_TEST_LAN_IP, if set, is used ONLY if it is a live local
 *      interface address — otherwise we throw (never contact non-local).
 *   2. Without an override, prefer the first non-internal IPv4 that is NOT a
 *      container/overlay bridge. Prefer a real NIC over docker0/tailscale.
 *   3. If nothing qualifies, throw a clear, actionable error.
 */
export function lanIPv4(): string {
  const override = process.env.STAGEMIND_TEST_LAN_IP;
  if (override) {
    if (!isLocalAddress(override)) {
      throw new Error(
        `STAGEMIND_TEST_LAN_IP=${override} is not a local interface address on this host. ` +
          `Refusing to run LAN tests against a non-local host. ` +
          `Local IPv4s: ${localIPv4s().map((a) => `${a.address}(${a.iface}${a.internal ? ',loopback' : ''})`).join(', ') || '(none)'}. ` +
          `Set it to a real local non-loopback IPv4, or unset it to auto-select.`,
      );
    }
    return override;
  }

  const candidates = localIPv4s()
    .filter((a) => !a.internal && !isContainerOrOverlay(a.address))
    .sort((a, b) => a.iface.localeCompare(b.iface) || a.address.localeCompare(b.address));

  if (candidates.length === 0) {
    // Last resort: a non-internal IPv4 that is a container bridge is still
    // genuinely local and reachable, and beats hardcoding. But prefer failing
    // clearly over silently testing against a docker bridge as "the LAN."
    throw new Error(
      'no non-loopback non-container IPv4 found on this host; LAN tests cannot run. ' +
        'Connect a network (or set STAGEMIND_TEST_LAN_IP to a real local non-loopback IPv4) and re-run. ' +
        `All local IPv4s: ${localIPv4s().map((a) => `${a.address}(${a.iface})`).join(', ') || '(none)'}.`,
    );
  }

  return candidates[0].address;
}
