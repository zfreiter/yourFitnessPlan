const http = require('node:http');

const metro = 'http://127.0.0.1:8082';
const maxManifestBytes = 64 * 1024;

function verifyManifest(manifest, nonce) {
  let bundle;
  try {
    bundle = new URL(manifest?.launchAsset?.url);
  } catch {
    throw new Error('Standalone Metro manifest has an invalid bundle URL');
  }
  const client = manifest.extra?.expoClient;
  if (!/^[a-f0-9]{32}$/.test(nonce) || client?.extra?.stage4d1Run !== nonce
      || client.slug !== 'stage-4d1-native-migration'
      || bundle.origin !== metro || bundle.pathname !== '/entry.bundle'
      || bundle.username || bundle.password || bundle.hash
      || bundle.searchParams.getAll('platform').join(',') !== 'android'
      || bundle.searchParams.getAll('dev').join(',') !== 'true') {
    throw new Error('Port 8082 did not identify the nonce-bound standalone Android migration bundle');
  }
}

function requestManifest(nonce, {get = http.get, timeoutMs = 10000} = {}) {
  return new Promise((resolve, reject) => {
    let stage = 'connecting';
    let request;
    const finish = error => {
      clearTimeout(deadline);
      if (error) {
        reject(error);
        request?.destroy();
      } else resolve();
    };
    const deadline = setTimeout(() => finish(new Error(`Standalone Metro manifest timed out while ${stage}`)), timeoutMs);
    request = get({
      hostname: '127.0.0.1', family: 4, port: 8082, path: '/', agent: false,
      headers: {'expo-platform': 'android', accept: 'application/expo+json'},
    }, response => {
      if (response.statusCode !== 200) {
        return finish(new Error(`Standalone Metro manifest returned HTTP ${response.statusCode}`));
      }
      if (response.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/expo+json'
          || (response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity')) {
        return finish(new Error('Standalone Metro manifest has an unexpected response type or encoding'));
      }
      stage = 'reading response body';
      let bytes = 0;
      const chunks = [];
      response.on('data', chunk => {
        bytes += chunk.length;
        if (bytes > maxManifestBytes) return finish(new Error('Standalone Metro manifest exceeds the response size limit'));
        chunks.push(chunk);
      });
      response.on('error', () => finish(new Error('Standalone Metro manifest response body was interrupted')));
      response.on('end', () => {
        let manifest;
        try {
          manifest = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          return finish(new Error('Standalone Metro manifest is not valid JSON'));
        }
        try {
          verifyManifest(manifest, nonce);
          finish();
        } catch (error) {
          finish(error);
        }
      });
    });
    request.on('socket', socket => {
      if (!socket.connecting) stage = 'waiting for response headers';
      else socket.once('connect', () => { stage = 'waiting for response headers'; });
    });
    request.on('error', error => {
      const code = /^[A-Z0-9_]+$/.test(error.code) ? ` (${error.code})` : '';
      finish(new Error(`Standalone Metro manifest failed while ${stage}${code}`));
    });
  });
}

module.exports = {metro, requestManifest, verifyManifest};
