// Manual smoke test for ../youtube-search (node lib):
//   node test/search-node.mjs [query] [under|between|over]
//   (run `npm run build` in ../youtube-search first)
import { search } from '../../youtube-search/lib/index.js';

const [query = 'sido', duration] = process.argv.slice(2);
const t = Date.now();
const res = await search(query, duration ? { duration } : undefined);
console.log(`"${query}"${duration ? ' [' + duration + ']' : ''}: ${res.length} results in ${Date.now() - t} ms\n`);
res.forEach((v, i) =>
  console.log(`${String(i + 1).padStart(2)}. ${v.id.videoId}  ${String(v.snippet.duration).padStart(8)}  ${String(v.views).padStart(11)} views  ${v.title}`));
if (!res.length) process.exit(1);
