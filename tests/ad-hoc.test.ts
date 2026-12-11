import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildHotspotPlan,
  hotspotBindAddress,
  NM_HOTSPOT_ADDRESS,
  DEFAULT_SSID,
} from '../server/ad-hoc.ts';
import { settingsFromEnv, stageProblems } from '../server/config.ts';

// ---------------------------------------------------------------------------
// Everything here is pure. No nmcli, no network socket, no interface state is
// touched by any test or by the module under test. Plans are asserted as data.
// ---------------------------------------------------------------------------

const hot = { iface: 'wlp0s20f3', password: 'correct-horse-battery-staple' };

test('buildHotspotPlan returns a safe shared-mode plan with a password', () => {
  const result = buildHotspotPlan(hot);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const { plan } = result;
  assert.equal(plan.iface, 'wlp0s20f3');
  assert.equal(plan.ssid, DEFAULT_SSID);
  assert.equal(plan.hasPassword, true);
  assert.equal(plan.bindAddress, NM_HOTSPOT_ADDRESS);
  // The secret appears ONLY inside the create command (where nmcli needs it),
  // never in a log-friendly scalar field; hasPassword is a boolean, not the key.
  assert.equal(plan.hasPassword, true);
  assert.ok(!JSON.stringify({ iface: plan.iface, ssid: plan.ssid, bindAddress: plan.bindAddress }).includes(hot.password));
  assert.ok(plan.create.some((s) => s.includes(hot.password)), 'create command carries the passphrase for nmcli');
  // create must carry the three load-bearing properties:
  //   mode ap, WPA2/WPA3 key-mgmt, and ipv4 shared (no WAN).
  const joined = plan.create.join(' ');
  assert.ok(joined.includes('802-11-wireless.mode ap'));
  assert.ok(joined.includes('key-mgmt wpa-psk'));
  assert.ok(joined.includes('ipv4.method shared'));
  // stop must reference the profile name so teardown is idempotent.
  assert.ok(plan.stop.length >= 2);
  assert.ok(plan.stop.every((s) => s.includes(`${DEFAULT_SSID}-hotspot`)));
  // A warning must state the no-WAN property.
  assert.ok(plan.warnings.some((w) => /internet/i.test(w)));
});

test('buildHotspotPlan refuses an open hotspot (missing password)', () => {
  const result = buildHotspotPlan({ iface: 'wlp0s20f3' });
  assert.deepEqual(result, { ok: false, reason: 'missing_password' });
});

test('buildHotspotPlan refuses a bad SSID', () => {
  const result = buildHotspotPlan({ ...hot, ssid: 'bad ssid' });
  assert.deepEqual(result, { ok: false, reason: 'bad_ssid' });
});

test('buildHotspotPlan refuses a non-wifi interface name', () => {
  assert.deepEqual(buildHotspotPlan({ ...hot, iface: 'eth0' }), { ok: false, reason: 'bad_iface' });
  assert.deepEqual(buildHotspotPlan({ ...hot, iface: '' }), { ok: false, reason: 'bad_iface' });
});

test('buildHotspotPlan refuses a non-private bind address', () => {
  const result = buildHotspotPlan({ ...hot, bindAddress: '8.8.8.8' });
  assert.deepEqual(result, { ok: false, reason: 'bad_bind_address' });
});

test('hotspotBindAddress accepts explicit private literal and honours precedence', () => {
  assert.equal(hotspotBindAddress({ HOTSPOT_HOST: '10.42.0.1' }), '10.42.0.1');
  assert.equal(hotspotBindAddress({ HOTSPOT_HOST: '192.168.50.1' }), '192.168.50.1');
  // A public literal is rejected, not accepted (never bind the stage to the WAN).
  assert.equal(hotspotBindAddress({ HOTSPOT_HOST: '203.0.113.5' }), null);
});

test('hotspotBindAddress falls back to the NetworkManager default without an iface', () => {
  // No iface -> no interface lookup -> documented default.
  assert.equal(hotspotBindAddress({}), NM_HOTSPOT_ADDRESS);
});

test('config: HOTSPOT_MODE with no HOST resolves to a non-loopback host and still demands a token', () => {
  const base = { PORT: '3031' };
  const s = settingsFromEnv({ ...base, HOTSPOT_MODE: '1' });
  assert.equal(s.hotspotMode, true);
  assert.notEqual(s.host, '127.0.0.1');
  assert.notEqual(s.host, 'localhost');
  // Because the host is non-loopback, a token is now mandatory (reused rule).
  assert.ok(stageProblems(s).length > 0);
  assert.ok(stageProblems(s).some((p) => /DIRECTOR_TOKEN is unset/.test(p)));
  // With a proper token the hotspot config is accepted.
  const withToken = settingsFromEnv({ ...base, HOTSPOT_MODE: '1', DIRECTOR_TOKEN: 'a'.repeat(16) });
  assert.deepEqual(stageProblems(withToken), []);
});

test('config: explicit HOST wins over HOTSPOT_MODE (rollback is just unsetting the mode)', () => {
  const s = settingsFromEnv({ PORT: '3031', HOTSPOT_MODE: '1', HOST: '0.0.0.0', DIRECTOR_TOKEN: 'a'.repeat(16) });
  assert.equal(s.host, '0.0.0.0');
  assert.equal(s.hotspotMode, true);
});

test('config: default (no HOTSPOT_MODE) stays loopback and unchanged', () => {
  const s = settingsFromEnv({ PORT: '3031' });
  assert.equal(s.hotspotMode, false);
  assert.equal(s.host, '127.0.0.1');
  assert.deepEqual(stageProblems(s), []);
});
