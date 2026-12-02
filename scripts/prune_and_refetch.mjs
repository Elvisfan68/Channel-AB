#!/usr/bin/env node
/**
 * Re-check every Footage link from Index.ods.
 * Drop dead/private/blocked videos; refresh durations for live ones.
 */
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ods = process.argv[2] || '/mnt/c/Users/colon/Downloads/Index.ods';

const py = `
import zipfile, xml.etree.ElementTree as ET, re, json, sys
ods = sys.argv[1]
with zipfile.ZipFile(ods) as z:
    root = ET.fromstring(z.read('content.xml'))
ns = {'table':'urn:oasis:names:tc:opendocument:xmlns:table:1.0','text':'urn:oasis:names:tc:opendocument:xmlns:text:1.0'}
YT=re.compile(r'(?:youtube\\.com/watch\\?v=|youtu\\.be/|youtube\\.com/embed/)([A-Za-z0-9_-]{11})')
def cell_text(tc):
  return ' | '.join(t for t in (''.join(n.itertext()) for n in tc.findall('text:p', ns)) if t).strip()
def expand_row(tr):
  cells=[]
  for tc in tr.findall('table:table-cell', ns):
    val=cell_text(tc)
    rep=tc.get('{urn:oasis:names:tc:opendocument:xmlns:table:1.0}number-columns-repeated')
    count=int(rep) if rep else 1
    if count>50 and not val:
      cells.append(''); continue
    for _ in range(min(count,10)): cells.append(val)
  return cells
order=[]; meta={}; seen=set(); current_date=current_guests=''
for table in root.findall('.//table:table', ns):
  if table.get('{urn:oasis:names:tc:opendocument:xmlns:table:1.0}name')!='Footage': continue
  for tr in table.findall('table:table-row', ns):
    cells=expand_row(tr)
    if not any(cells) or cells[0].lower()=='date': continue
    if cells[0].strip(): current_date=cells[0].strip()
    if len(cells)>1 and cells[1].strip(): current_guests=cells[1].strip()
    desc=cells[2].strip() if len(cells)>2 else ''
    m=YT.search(' '.join(cells))
    if not m: continue
    vid=m.group(1)
    if vid in seen: continue
    seen.add(vid); order.append(vid)
    meta[vid]={'date':current_date,'guests':current_guests,'desc':desc}
print(json.dumps({'order':order,'meta':meta}))
`;

const parsed = JSON.parse(
  spawnSync('python3', ['-c', py, ods], {
    encoding: 'utf8',
    maxBuffer: 30 * 1024 * 1024,
  }).stdout
);
const { order, meta } = parsed;
console.log(`index links ${order.length}`);

async function androidInfo(id) {
  try {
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
        signal: AbortSignal.timeout(20000),
      }
    );
    if (!res.ok) return { ok: false, soft: true, reason: `HTTP ${res.status}` };
    const j = await res.json();
    const status = j?.playabilityStatus?.status;
    const reason = j?.playabilityStatus?.reason || status || 'unknown';
    const duration = Number(j?.videoDetails?.lengthSeconds || 0);
    const channel = j?.videoDetails?.author || '';
    if (status === 'OK' && duration > 0) {
      return { ok: true, duration, channel };
    }
    const hard = /unavailable|private|blocked|copyright|removed|not available/i.test(
      String(reason)
    );
    const soft = /bot|sign in|login|rate|timeout/i.test(String(reason));
    return { ok: false, hard, soft: soft || !hard, reason, channel };
  } catch (e) {
    return { ok: false, soft: true, reason: String(e.message || e) };
  }
}

function ytdlpInfo(id) {
  const r = spawnSync(
    'yt-dlp',
    [
      '--skip-download',
      '--no-warnings',
      '--extractor-args',
      'youtube:player_client=android',
      '--print',
      '%(duration)s\t%(channel)s',
      `https://www.youtube.com/watch?v=${id}`,
    ],
    { encoding: 'utf8', timeout: 70000 }
  );
  const line = (r.stdout || '').trim().split('\n')[0] || '';
  const [durStr, ...channelParts] = line.split('\t');
  if (durStr && /^\d+$/.test(durStr) && Number(durStr) > 0) {
    return { ok: true, duration: Number(durStr), channel: channelParts.join('\t') || '' };
  }
  const err = ((r.stderr || '').trim().split('\n').pop() || `exit ${r.status}`).slice(0, 220);
  const hard = /unavailable|private|blocked|copyright|removed|not available/i.test(err);
  return { ok: false, hard, soft: !hard, reason: err };
}

async function mapPool(items, limit, fn) {
  let i = 0;
  async function worker() {
    while (i < items.length) {
      const idx = i++;
      await fn(items[idx], idx);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => worker())
  );
}

const live = new Map();
const dead = [];
let done = 0;
const t0 = Date.now();

await mapPool(order, 8, async (id) => {
  let info = await androidInfo(id);
  if (!info.ok && (info.soft || !info.hard)) {
    info = ytdlpInfo(id);
  }
  if (info.ok) {
    live.set(id, { duration: info.duration, channel: info.channel || '' });
  } else if (info.hard) {
    dead.push({ id, error: info.reason || 'dead' });
  } else {
    // inconclusive — try yt-dlp once more later
    dead.push({ id, error: info.reason || 'unknown', retry: true });
  }
  done += 1;
  if (done % 50 === 0 || done === order.length) {
    console.log(
      `${done}/${order.length} live=${live.size} deadish=${dead.length} ${((Date.now() - t0) / 1000).toFixed(0)}s`
    );
  }
});

const retry = dead.filter((d) => d.retry).map((d) => d.id);
const hardDead = dead.filter((d) => !d.retry);
console.log(`retrying inconclusive ${retry.length}`);
for (const id of retry) {
  const info = ytdlpInfo(id);
  if (info.ok) live.set(id, { duration: info.duration, channel: info.channel || '' });
  else hardDead.push({ id, error: info.reason || 'dead' });
}

const items = [];
for (const id of order) {
  if (!live.has(id)) continue;
  const { duration, channel } = live.get(id);
  const row = { id, ...meta[id], duration };
  if (channel) row.channel = channel;
  items.push(row);
}

const payload = {
  source: 'Index.ods Footage',
  items,
  total_seconds: items.reduce((s, it) => s + it.duration, 0),
  stats: {
    measured: items.length,
    estimated: 0,
    dead: hardDead.length,
  },
};

fs.writeFileSync(
  path.join(root, 'playlist.json'),
  JSON.stringify(payload, null, 2) + '\n'
);
fs.writeFileSync(
  path.join(root, 'fetch_errors.json'),
  JSON.stringify({ dead: hardDead }, null, 2) + '\n'
);

console.log(
  `DONE live=${items.length} dead=${hardDead.length} hours=${(payload.total_seconds / 3600).toFixed(1)}`
);
console.log('dead sample', hardDead.slice(0, 10));
