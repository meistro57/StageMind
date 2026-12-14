import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isVirtualInterface,
  lanIPv4,
  localIPv4s,
  selectLanIPv4,
  type LanInterfaceTable,
} from './helpers/lan.ts';

function v4(address: string, internal = false) {
  return { address, family: 'IPv4', internal };
}

test('automatic selection is deterministic across multiple adapters and excludes virtual interfaces', () => {
  const tableA: LanInterfaceTable = {
    lo: [v4('127.0.0.1', true)],
    docker0: [v4('172.17.0.1')],
    'br-2df47dc3d379': [v4('172.20.0.1')],
    veth9a2b: [v4('172.18.0.5')],
    tailscale0: [v4('100.64.0.10')],
    wlan0: [v4('10.0.0.23')],
    eth1: [v4('192.168.1.51')],
    eth0: [v4('192.168.1.50')],
  };
  const reversed: LanInterfaceTable = Object.fromEntries(Object.entries(tableA).reverse());

  assert.equal(selectLanIPv4({ interfaces: tableA }), '192.168.1.50');
  assert.equal(selectLanIPv4({ interfaces: reversed }), '192.168.1.50');
  assert.equal(selectLanIPv4({ interfaces: tableA }), selectLanIPv4({ interfaces: tableA }));

  for (const name of ['lo', 'docker0', 'br-2df47dc3d379', 'veth9a2b', 'tailscale0', 'tun0', 'utun3']) {
    assert.equal(isVirtualInterface(name), true, `${name} should be classified virtual`);
  }
  for (const name of ['eth0', 'enp0s31f6', 'wlan0', 'en0']) {
    assert.equal(isVirtualInterface(name), false, `${name} should be a usable physical adapter name`);
  }
  assert.deepEqual(
    localIPv4s({ eth0: [v4('192.168.1.50'), { address: '::1', family: 'IPv6', internal: true }] }),
    [{ address: '192.168.1.50', internal: false, iface: 'eth0' }],
  );
});

test('WSL eth0 on a 172.x address remains selectable alongside container bridges', () => {
  const wslTable: LanInterfaceTable = {
    lo: [v4('127.0.0.1', true)],
    docker0: [v4('172.17.0.1')],
    'br-a1b2c3': [v4('172.18.0.1')],
    eth0: [v4('172.20.5.10')],
  };
  assert.equal(selectLanIPv4({ interfaces: wslTable }), '172.20.5.10');
});

test('loopback-only hosts fail loudly with clear diagnostics', () => {
  const loopbackOnly: LanInterfaceTable = {
    lo: [v4('127.0.0.1', true), v4('10.255.255.254', true)],
  };
  assert.throws(
    () => selectLanIPv4({ interfaces: loopbackOnly }),
    (error: Error) => {
      assert.match(error.message, /No usable non-loopback LAN IPv4 found/);
      assert.match(error.message, /127\.0\.0\.1\(lo, internal\)/);
      assert.match(error.message, /10\.255\.255\.254\(lo, internal\)/);
      assert.match(error.message, /STAGEMIND_TEST_LAN_IP/);
      return true;
    },
  );
  assert.throws(
    () => selectLanIPv4({ interfaces: {} }),
    /No usable non-loopback LAN IPv4 found.*\(none\)/s,
  );
});

test('hosts with only virtual or container interfaces fail loudly instead of using a bridge address', () => {
  const virtualOnly: LanInterfaceTable = {
    docker0: [v4('172.17.0.1')],
    'br-2df47dc3d379': [v4('172.20.0.1')],
    veth0a1b: [v4('172.18.0.5')],
    tailscale0: [v4('100.64.0.10')],
    tun0: [v4('10.8.0.1')],
  };
  assert.throws(
    () => selectLanIPv4({ interfaces: virtualOnly }),
    (error: Error) => {
      assert.match(error.message, /No usable non-loopback LAN IPv4 found/);
      assert.match(error.message, /172\.17\.0\.1\(docker0\): virtual\/container interface/);
      assert.match(error.message, /virtual\/container interface/);
      return true;
    },
  );
});

test('explicit override must be a valid local non-loopback IPv4 address', () => {
  const table: LanInterfaceTable = {
    lo: [v4('127.0.0.1', true), v4('10.255.255.254', true)],
    eth0: [v4('192.168.1.50')],
    wlan0: [v4('10.0.0.23')],
    'lo-alias': [v4('127.0.0.2')],
  };

  assert.equal(selectLanIPv4({ interfaces: table, override: '10.0.0.23' }), '10.0.0.23');
  assert.equal(selectLanIPv4({ interfaces: table, override: '' }), '192.168.1.50');

  for (const bad of ['127.0.0.1', '127.0.0.2', '10.255.255.254']) {
    assert.throws(
      () => selectLanIPv4({ interfaces: table, override: bad }),
      /loopback\/internal/,
      `${bad} must be refused as loopback/internal`,
    );
  }

  assert.throws(
    () => selectLanIPv4({ interfaces: table, override: '10.0.0.40' }),
    /not a local interface address on this host/,
  );

  for (const malformed of [
    '10.0.0',
    '10.0.0.400',
    '10.0.0.1/24',
    '010.0.0.23',
    ' 10.0.0.23 ',
    'stagemind.local',
    '::1',
    'not-an-ip',
  ]) {
    assert.throws(
      () => selectLanIPv4({ interfaces: table, override: malformed }),
      /not a valid IPv4 address/,
      `${JSON.stringify(malformed)} must be refused as malformed`,
    );
  }
});

test('lanIPv4 honours the environment override when no explicit option is passed', () => {
  const table: LanInterfaceTable = {
    lo: [v4('127.0.0.1', true)],
    eth0: [v4('192.168.1.50')],
    wlan0: [v4('10.0.0.23')],
  };
  const previous = process.env.STAGEMIND_TEST_LAN_IP;
  try {
    process.env.STAGEMIND_TEST_LAN_IP = '10.0.0.23';
    assert.equal(lanIPv4({ interfaces: table }), '10.0.0.23');
    process.env.STAGEMIND_TEST_LAN_IP = '127.0.0.1';
    assert.throws(() => lanIPv4({ interfaces: table }), /loopback\/internal/);
    delete process.env.STAGEMIND_TEST_LAN_IP;
    assert.equal(lanIPv4({ interfaces: table }), '192.168.1.50');
  } finally {
    if (previous === undefined) delete process.env.STAGEMIND_TEST_LAN_IP;
    else process.env.STAGEMIND_TEST_LAN_IP = previous;
  }
});
