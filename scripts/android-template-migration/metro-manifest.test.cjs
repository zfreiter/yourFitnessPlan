const http = require('node:http');
const {test} = require('node:test');
const {deepEqual, rejects} = require('node:assert/strict');
const {requestManifest} = require('./metro-manifest.cjs');

const nonce = 'a'.repeat(32);
const valid = {launchAsset: {url: 'http://127.0.0.1:8082/entry.bundle?platform=android&dev=true'},
  extra: {expoClient: {slug: 'stage-4d1-native-migration', extra: {stage4d1Run: nonce}}}};

async function useServer(handler, scenario, timeoutMs = 1000) {
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    await scenario(() => requestManifest(nonce, {timeoutMs, get: (options, callback) => {
      deepEqual(options, {hostname: '127.0.0.1', family: 4, port: 8082, path: '/', agent: false,
        headers: {'expo-platform': 'android', accept: 'application/expo+json'}});
      return http.get({...options, port: server.address().port}, callback);
    }}));
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

function send(response, data, status = 200, type = 'application/expo+json') {
  response.writeHead(status, {'content-type': type});
  response.end(data);
}

test('accepts the matching standalone manifest', () => useServer(
  (_, res) => send(res, JSON.stringify(valid)), read => read(),
));
test('rejects nonce and standalone entry mismatches', async () => {
  for (const manifest of [
    {...valid, extra: {expoClient: {...valid.extra.expoClient, extra: {stage4d1Run: 'b'.repeat(32)}}}},
    {...valid, launchAsset: {url: 'http://127.0.0.1:8082/main.bundle?platform=android&dev=true'}},
    {...valid, launchAsset: {url: valid.launchAsset.url + '&dev=false'}},
  ]) await useServer((_, res) => send(res, JSON.stringify(manifest)),
    read => rejects(read, /nonce-bound standalone/));
});
test('distinguishes header and body timeouts', async () => {
  await useServer(() => {}, read => rejects(read, /waiting for response headers/), 100);
  await useServer((_, res) => {
    res.writeHead(200, {'content-type': 'application/expo+json'});
    res.write('{');
  }, read => rejects(read, /reading response body/), 100);
});
test('rejects malformed JSON and unexpected response types', async () => {
  await useServer((_, res) => send(res, '{'), read => rejects(read, /not valid JSON/));
  await useServer((_, res) => send(res, '{}', 200, 'text/html'), read => rejects(read, /unexpected response type/));
  await useServer((_, res) => send(res, '{}'), read => rejects(read, /invalid bundle URL/));
  await useServer((_, res) => send(res, ' '.repeat(65537)), read => rejects(read, /size limit/));
});
test('refuses redirects without contacting the redirect target', () => useServer((_, res) => {
  res.writeHead(302, {location: '/elsewhere'});
  res.end();
}, read => rejects(read, /HTTP 302/)));
