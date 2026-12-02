#!/usr/bin/env node
/**
 * Fill missing / estimated durations via YouTube Android Innertube player API.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const playlistPath = path.join(root, 'playlist.json');
const errorsPath = path.join(root, 'fetch_errors.json');

const CONCURRENCY = 8;
const ONLY_ESTIMATED = !process.argv.includes('--all');

async function androidDuration(id) {
  const body = {
    context: {
      client: {
        clientName: 'ANDROID',
        clientVersion: '20.10.38',
        androidSdkVersion: 30,
        hl: 'en',
        gl: 'US',
      },
    },
    videoId: id,
    contentCheckOk: true,
    racyCheckOk: true,
  };
  const res = await fetch(
    'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent':
          'com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip',
        'X-YouTube-Client-Name': '3',
        'X-YouTube-Client-Version': '20.10.38',
      },
      body: JSON.stringify(body),
    }
  );
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const j = await res.json();
  const status = j?.playabilityStatus?.status;
  const reason = j?.playabilityStatus?.reason || status;
  const duration = Number(j?.videoDetails?.lengthSeconds || 0);
  if (duration > 0) return { duration, title: j.videoDetails?.title };
  const gone =
    status === 'ERROR' ||
    status === 'LOGIN_REQUIRED' ||
    /unavailable|private|blocked|copyright|removed/i.test(String(reason));
  const err = new Error(reason || 'no duration');
  err.gone = gone && status !== 'OK';
  throw err;
}

async function mapPool(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  async function worker() {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

const data = JSON.parse(fs.readFileSync(playlistPath, 'utf8'));
const targets = data.items.filter((it) =>
  ONLY_ESTIMATED ? it.estimated || !it.duration : true
);
console.log(
  `fetching ${targets.length} / ${data.items.length} (${ONLY_ESTIMATED ? 'estimated only' : 'all'})`
);

const known = Object.fromEntries(
  data.items.filter((it) => it.duration && !it.estimated).map((it) => [it.id, it.duration])
);
const errors = [];
const gone = [];
let done = 0;
const t0 = Date.now();

await mapPool(targets, CONCURRENCY, async (it) => {
  try {
    const { duration } = await androidDuration(it.id);
    known[it.id] = duration;
  } catch (e) {
    if (e.gone) gone.push({ id: it.id, error: String(e.message || e) });
    else errors.push({ id: it.id, error: String(e.message || e) });
  } finally {
    done += 1;
    if (done % 25 === 0 || done === targets.length) {
      const measured = Object.keys(known).length;
      console.log(
        `${done}/${targets.length} measured=${measured} fail=${errors.length} gone=${gone.length} ${((Date.now() - t0) / 1000).toFixed(0)}s`
      );
    }
  }
});

const items = [];
for (const it of data.items) {
  if (gone.some((g) => g.id === it.id)) continue;
  if (known[it.id]) {
    const { estimated, ...rest } = it;
    items.push({ ...rest, duration: known[it.id] });
  } else {
    items.push(it);
  }
}

const payload = {
  source: data.source || 'Index.ods Footage',
  items,
  total_seconds: items.reduce((s, it) => s + it.duration, 0),
  stats: {
    measured: items.filter((it) => !it.estimated).length,
    estimated: items.filter((it) => it.estimated).length,
    gone: gone.length,
  },
};

fs.writeFileSync(playlistPath, JSON.stringify(payload, null, 2) + '\n');
fs.writeFileSync(errorsPath, JSON.stringify({ retryable: errors, gone }, null, 2) + '\n');
console.log(
  `DONE measured=${payload.stats.measured} estimated=${payload.stats.estimated} gone=${payload.stats.gone} hours=${(payload.total_seconds / 3600).toFixed(1)}`
);
