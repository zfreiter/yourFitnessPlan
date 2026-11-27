const lines = value => value.trim().split(/\r?\n/).map(line => line.trim()).filter(Boolean);

const loopbackRoute = /^(?:(?:local 127\.0\.0\.(?:0\/8|1) dev lo table local proto kernel scope host|broadcast 127\.255\.255\.255 dev lo table local proto kernel scope link) src 127\.0\.0\.1|local ::1 dev lo table local proto kernel metric 0 pref medium)$/;
const dummyRoute = /^(?:default dev dummy0 table 1002 proto static (?:scope link|metric 1024 pref medium)|fe80::\/64 dev dummy0 table 1002 proto kernel metric 256 pref medium|local fe80::[a-f\d:]+ dev dummy0 table local proto kernel metric 0 pref medium|multicast ff00::\/8 dev dummy0 table local proto kernel metric 256 pref medium)$/;
const ordinaryRule = /^\d+:\s+from all(?: fwmark 0x[a-f\d]+\/0x[a-f\d]+)?(?: iif lo)?(?: uidrange \d+-\d+)? (?:lookup (?:local|97|98|99)|unreachable)$/;
const dummyRule = /^\d+:\s+from all iif lo oif dummy0(?: uidrange 0-0)? lookup 1002$/;

function verifyNetworkIsolation({airplane, wifi, interfaces, addresses, globalAddresses, connectivity, routeTables, policies, lookups}) {
  if (airplane !== '1' || wifi !== '0' || globalAddresses !== '') {
    throw new Error('Require airplane mode, disabled Wi-Fi, and no global interface addresses');
  }

  const blocks = interfaces.trim().split(/\r?\n\s*\r?\n/);
  const interfaceNames = new Set();
  for (const block of blocks) {
    const [header, ...details] = lines(block);
    const name = header?.match(/^([\w.-]+)\s+Link encap:/)?.[1];
    const flags = details.filter(line => /\bMTU:\d+\s+Metric:\d+$/.test(line));
    if (!name || interfaceNames.has(name) || flags.length !== 1) throw new Error('Ambiguous Android interface state');
    interfaceNames.add(name);
    if (name === 'lo' ? !/\bLOOPBACK\b/.test(flags[0])
      : name === 'dummy0' ? !/\bNOARP\b/.test(flags[0])
      : /\b(?:UP|RUNNING)\b/.test(flags[0])) throw new Error('Unexpected active Android interface');
  }
  if (!interfaceNames.has('lo') || !interfaceNames.has('dummy0')) throw new Error('Missing loopback or dummy interface evidence');

  const addressLines = lines(addresses);
  const loopback4 = /^\d+: lo\s+inet 127\.0\.0\.1\/8 scope host\b/;
  const loopback6 = /^\d+: lo\s+inet6 ::1\/128 scope host\b/;
  const dummyLinkLocal = /^\d+: dummy0\s+inet6 fe80::[a-f\d:]+\/64 scope link\b/;
  if (!addressLines.some(line => loopback4.test(line)) || !addressLines.some(line => loopback6.test(line))
      || addressLines.some(line => ![loopback4, loopback6, dummyLinkLocal].some(pattern => pattern.test(line)))) {
    throw new Error('Unexpected or ambiguous Android interface address');
  }

  const defaultNetworks = [...connectivity.matchAll(/^Active default network: (.*)\r?$/gm)];
  const currentNetworks = [...connectivity.matchAll(/^Current Networks:\s*\r?\n([\s\S]*?)^Status for known UIDs:/gm)];
  if (defaultNetworks.length !== 1 || defaultNetworks[0][1].trim() !== 'none'
      || currentNetworks.length !== 1 || currentNetworks[0][1].trim()) {
    throw new Error('Android reports an active network or ambiguous connectivity state');
  }

  if (routeTables.length !== 2 || routeTables.some(table => !lines(table).length)) {
    throw new Error('Missing Android routing table output');
  }
  const unexpectedRoute = routeTables.flatMap(lines).find(line => !loopbackRoute.test(line) && !dummyRoute.test(line));
  if (unexpectedRoute) throw new Error('Unexpected Android route: ' + unexpectedRoute);
  if (policies.length !== 2 || policies.some(policy => !/^32000:\s+from all unreachable$/.test(lines(policy).at(-1) || '')
      || lines(policy).some(line => !ordinaryRule.test(line) && !dummyRule.test(line)))) {
    throw new Error('Unexpected Android policy routing');
  }
  if (lookups.length !== 2 || lookups.some(result => result.status !== 2 || result.stdout.trim()
      || result.stderr.trim() !== 'RTNETLINK answers: Network is unreachable')) {
    throw new Error('Cannot verify that external IPv4 and IPv6 routes are unreachable');
  }
}

module.exports = {verifyNetworkIsolation};
