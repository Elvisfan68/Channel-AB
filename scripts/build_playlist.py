#!/usr/bin/env python3
"""Build playlist.json from Index.ods (Footage sheet) + yt-dlp durations."""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import time
import zipfile
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

YT = re.compile(
    r"(?:youtube\.com/watch\?v=|youtu\.be/|youtube\.com/embed/)([A-Za-z0-9_-]{11})"
)
NS = {
    "table": "urn:oasis:names:tc:opendocument:xmlns:table:1.0",
    "text": "urn:oasis:names:tc:opendocument:xmlns:text:1.0",
}


def cell_text(tc) -> str:
    texts = ["".join(n.itertext()) for n in tc.findall("text:p", NS)]
    return " | ".join(t for t in texts if t).strip()


def expand_row(tr):
    cells = []
    for tc in tr.findall("table:table-cell", NS):
        val = cell_text(tc)
        rep = tc.get(
            "{urn:oasis:names:tc:opendocument:xmlns:table:1.0}number-columns-repeated"
        )
        count = int(rep) if rep else 1
        if count > 50 and not val:
            cells.append("")
            continue
        for _ in range(min(count, 10)):
            cells.append(val)
    return cells


def parse_ods(ods: Path):
    with zipfile.ZipFile(ods) as z:
        root = ET.fromstring(z.read("content.xml"))

    order, meta, seen = [], {}, set()
    current_date = current_guests = ""

    for table in root.findall(".//table:table", NS):
        name = table.get("{urn:oasis:names:tc:opendocument:xmlns:table:1.0}name")
        if name != "Footage":
            continue
        for tr in table.findall("table:table-row", NS):
            cells = expand_row(tr)
            if not any(cells) or cells[0].lower() == "date":
                continue
            if cells[0].strip():
                current_date = cells[0].strip()
            if len(cells) > 1 and cells[1].strip():
                current_guests = cells[1].strip()
            desc = cells[2].strip() if len(cells) > 2 else ""
            m = YT.search(" ".join(cells))
            if not m:
                continue
            vid = m.group(1)
            if vid in seen:
                continue
            seen.add(vid)
            order.append(vid)
            meta[vid] = {
                "date": current_date,
                "guests": current_guests,
                "desc": desc,
            }
    return order, meta


def fetch_duration(vid: str, sleep_s: float):
    time.sleep(sleep_s)
    try:
        r = subprocess.run(
            [
                "yt-dlp",
                "--skip-download",
                "--no-warnings",
                "--print",
                "%(duration)s",
                f"https://www.youtube.com/watch?v={vid}",
            ],
            capture_output=True,
            text=True,
            timeout=60,
        )
        out = (r.stdout or "").strip().splitlines()
        if out and out[0].isdigit() and int(out[0]) > 0:
            return vid, int(out[0]), None
        err = (r.stderr or "").strip()
        return vid, None, (err.split("\n")[-1] if err else f"exit {r.returncode}")[:200]
    except Exception as e:
        return vid, None, str(e)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument(
        "--ods",
        type=Path,
        default=Path("/mnt/c/Users/colon/Downloads/Index.ods"),
    )
    ap.add_argument("--out", type=Path, default=Path("playlist.json"))
    ap.add_argument("--workers", type=int, default=3)
    ap.add_argument("--sleep", type=float, default=0.4)
    args = ap.parse_args()

    order, meta = parse_ods(args.ods)
    print(f"parsed {len(order)} unique Footage links from {args.ods}")

    existing = {}
    if args.out.exists():
        prev = json.loads(args.out.read_text())
        for it in prev.get("items", []):
            if it.get("id") and it.get("duration"):
                existing[it["id"]] = it["duration"]

    need = [v for v in order if v not in existing]
    print(f"cached durations {len(existing)}; fetching {len(need)}")

    durs = dict(existing)
    errors = []
    done = 0
    t0 = time.time()

    with ThreadPoolExecutor(max_workers=args.workers) as ex:
        futs = [ex.submit(fetch_duration, v, args.sleep) for v in need]
        for fut in as_completed(futs):
            vid, sec, err = fut.result()
            done += 1
            if sec:
                durs[vid] = sec
            else:
                errors.append({"id": vid, "error": err})
            if done % 25 == 0 or done == len(need):
                print(
                    f"{done}/{len(need)} ok={len(durs)} fail={len(errors)} "
                    f"{time.time() - t0:.0f}s",
                    flush=True,
                )

    items = [
        {"id": v, **meta[v], "duration": durs[v]} for v in order if v in durs
    ]
    payload = {
        "source": "Index.ods Footage",
        "items": items,
        "total_seconds": sum(i["duration"] for i in items),
    }
    args.out.write_text(json.dumps(payload, indent=2) + "\n")
    Path("fetch_errors.json").write_text(json.dumps(errors, indent=2) + "\n")
    print(
        f"wrote {args.out}: {len(items)} clips, "
        f"{payload['total_seconds'] / 3600:.1f}h loop; "
        f"{len(errors)} failed"
    )


if __name__ == "__main__":
    main()
