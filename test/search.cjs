// Manual smoke test for ../ionic-youtube-search:
//   node test/search.cjs [query] [under|between|over] [--fallback]
//   (run `npm run build` in ../ionic-youtube-search first)
// The lib uses the native Cordova HTTP plugin, which does not exist in Node,
// so it is replaced here by a minimal fetch based stand-in.
// --fallback blocks the HTML request to exercise the InnerTube fallback.
const Module = require('module');
const args = process.argv.slice(2);
const blockHtml = args.includes('--fallback');
const [query = 'sido', duration] = args.filter(a => a !== '--fallback');

class FetchHTTP {
  setDataSerializer() {}
  async get(url, params, headers) {
    if (blockHtml) throw new Error('HTML request blocked (--fallback)');
    const r = await fetch(url, { headers });
    return { status: r.status, data: await r.text() };
  }
  async post(url, body, headers) {
    const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
    return { status: r.status, data: await r.text() };
  }
}

const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === '@awesome-cordova-plugins/http/ngx') return { HTTP: FetchHTTP };
  return origLoad.call(this, request, ...rest);
};

const yt = require('../../ionic-youtube-search/lib');

(async () => {
  const t = Date.now();
  const res = await yt.search(query, duration ? { duration } : undefined);
  console.log(`"${query}"${duration ? ' [' + duration + ']' : ''}${blockHtml ? ' [innertube fallback]' : ''}: ${res.length} results in ${Date.now() - t} ms\n`);
  res.forEach((v, i) =>
    console.log(`${String(i + 1).padStart(2)}. ${v.id.videoId}  ${String(v.snippet.duration).padStart(8)}  ${String(v.views).padStart(11)} views  ${v.title}`));
  if (!res.length) process.exit(1);
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
