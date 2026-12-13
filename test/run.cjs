// Manual smoke test: node test/run.cjs [videoId|url]   (run `npm run build` first)
// The lib uses the native Cordova HTTP plugin, which does not exist in Node,
// so it is replaced here by a minimal fetch based stand-in.
const Module = require('module');

class FetchHTTP {
  async get(url, params, headers) {
    const r = await fetch(url, { headers });
    return { status: r.status, data: await r.text() };
  }
  async sendRequest(url, opts) {
    const r = await fetch(url, { method: (opts.method || 'get').toUpperCase(), headers: opts.headers, body: JSON.stringify(opts.data) });
    return { status: r.status, data: await r.text() };
  }
}

const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === '@awesome-cordova-plugins/http/ngx') return { HTTP: FetchHTTP };
  return origLoad.call(this, request, ...rest);
};

const yt = require('../lib');
const arg = process.argv[2] || 'y5kIrbG2gRc';
const videoId = (arg.match(/(?:v=|youtu\.be\/)([\w-]{11})/) || [])[1] || arg;
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/125 Safari/537.36';

(async () => {
  const fn = yt.info || yt.searchVideo;
  const v = await fn(videoId, 'video');
  if (!v) throw new Error('no result (see error above)');
  const formats = v.formats || [];
  const d = (v.player_response && v.player_response.videoDetails) || {};
  console.log('OK  title:', d.title);
  const clients = [...new Set(formats.filter(f => f.url).map(f => new URL(f.url).searchParams.get('c')))];
  console.log('    formats:', formats.length, '| with url:', formats.filter(f => f.url).length, '| client:', clients.join(','));
  console.log('\nStreams:');
  for (const f of formats) {
    console.log(`  ${f.itag}\t${(f.mimeType || '').split(';')[0]}\t${f.qualityLabel || f.audioQuality || ''}\t${f.url}`);
  }
  const pick = (n, f) => console.log(`  ${n}:`, f ? `itag ${f.itag} ${f.mimeType} ${f.qualityLabel || ''}` : f);
  console.log('\nPicks:');
  pick('audio', v.audio);
  pick('video', v.video);
  console.log('  hls:', v.hls ? v.hls.slice(0, 80) + '...' : v.hls);
  // browser-like requests: plain GET and Range: bytes=0-
  const f = formats.find(x => x.url);
  if (f) {
    for (const [n, h] of [['plain GET', {}], ['Range bytes=0-', { Range: 'bytes=0-' }]]) {
      const r = await fetch(f.url, { headers: { 'User-Agent': BROWSER_UA, ...h } });
      await r.body.cancel();
      console.log(`    ${n}: HTTP ${r.status}`);
    }
  }
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
