const {test} = require('node:test');
const {doesNotThrow, throws} = require('node:assert/strict');
const {verifyNetworkIsolation} = require('./network-isolation.cjs');

function isolated() {
  return {
    airplane: '1', wifi: '0', globalAddresses: '',
    interfaces: 'lo Link encap:UNSPEC\n UP LOOPBACK RUNNING MTU:65536 Metric:1\n\ndummy0 Link encap:UNSPEC\n UP RUNNING NOARP MTU:1500 Metric:1\n\nwlan0 Link encap:UNSPEC\n BROADCAST MULTICAST MTU:1500 Metric:1',
    addresses: '1: lo inet 127.0.0.1/8 scope host lo\n1: lo inet6 ::1/128 scope host\n2: dummy0 inet6 fe80::12/64 scope link',
    connectivity: 'Active default network: none\n\nCurrent Networks:\n\nStatus for known UIDs:',
    routeTables: [
      'default dev dummy0 table 1002 proto static scope link\nlocal 127.0.0.1 dev lo table local proto kernel scope host src 127.0.0.1\nbroadcast 127.255.255.255 dev lo table local proto kernel scope link src 127.0.0.1',
      'default dev dummy0 table 1002 proto static metric 1024 pref medium\nlocal ::1 dev lo table local proto kernel metric 0 pref medium',
    ],
    policies: Array(2).fill('0: from all lookup local\n17000: from all iif lo oif dummy0 lookup 1002\n32000: from all unreachable'),
    lookups: Array(2).fill({status: 2, stdout: '', stderr: 'RTNETLINK answers: Network is unreachable'}),
  };
}

test('allows the observed dummy routes on an isolated emulator', () => doesNotThrow(() => verifyNetworkIsolation(isolated())));
test('rejects global IPv4 and IPv6 addresses', () => {
  for (const address of ['10.0.2.17/24', '2001:db8::17/64']) {
    throws(() => verifyNetworkIsolation({...isolated(), globalAddresses: address}), /global/);
  }
});
test('rejects Wi-Fi enabled, active Wi-Fi and cellular agents, and a usable interface', () => {
  throws(() => verifyNetworkIsolation({...isolated(), wifi: '1'}), /disabled Wi-Fi/);
  for (const transport of ['WIFI', 'CELLULAR']) {
    const state = isolated();
    state.connectivity = state.connectivity.replace('Current Networks:\n', 'Current Networks:\n  NetworkAgentInfo ' + transport + '\n');
    throws(() => verifyNetworkIsolation(state), /active network/);
  }
  const state = isolated();
  state.interfaces = state.interfaces.replace('BROADCAST MULTICAST', 'UP BROADCAST MULTICAST');
  throws(() => verifyNetworkIsolation(state), /active Android interface/);
});
test('rejects functional IPv4 or IPv6 routes even alongside dummy defaults', () => {
  const external = ['default via 10.0.2.2 dev wlan0 table 1016', 'default via fe80::2 dev wlan0 table 1016'];
  for (const [index, route] of external.entries()) {
    const state = isolated();
    state.routeTables[index] += '\n' + route;
    throws(() => verifyNetworkIsolation(state), /Unexpected Android route/);
  }
});
test('fails closed on unexpected route, policy, lookup, or connectivity output', () => {
  const state = isolated();
  throws(() => verifyNetworkIsolation({...state, routeTables: ['unknown format', state.routeTables[1]]}), /Unexpected Android route/);
  throws(() => verifyNetworkIsolation({...state, policies: ['0: from all lookup 1002\n32000: from all unreachable', state.policies[1]]}), /policy routing/);
  throws(() => verifyNetworkIsolation({...state, lookups: [{status: 0, stdout: '192.0.2.1 dev dummy0', stderr: ''}, state.lookups[1]]}), /unreachable/);
  throws(() => verifyNetworkIsolation({...state, connectivity: 'Active default network: none'}), /ambiguous connectivity/);
});
