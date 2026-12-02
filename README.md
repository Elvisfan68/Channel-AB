# Channel AB

Nonstop, globally synced American Bandstand stream from the Footage links in `Index.ods`.

One page with two modes:

- **Channel AB** — live multi-station TV guide. Click a station row to tune and join that channel’s wall-clock schedule.
- **ABTube** — browse/search the full clip library and play on demand.

## Stations

Each station has its own playlist and loop length. Sync is `Date.now() % that station’s loop`, so everyone on the same station sees the same clip at the same offset. Stations are independent of each other.

| Station | Schedule |
| --- | --- |
| **AB** | Full library, sequential |
| **AB+** | Clips ≥ 18 minutes only (mostly full broadcasts), seeded random |
| **AB-2** | Full library, seeded random |
| **AB³** | Full library, seeded random |
| **AB.IV** | Full library, seeded random |

The guide packs short clips into chunks so slots stay readable; hover a slot for clip-by-clip details. Full broadcasts show as dates like `May 27 1967 Broadcast`.

## Ads / sync

YouTube controls ads on embeds — there is no supported way to turn them off. Ads pause or stall playback and break clock sync.

This player uses a shared wall-clock schedule (`Date.now()` → clip + offset). Every second it compares `getCurrentTime()` to that schedule and seeks when drift exceeds ~2.5s. An ad may interrupt briefly; afterward everyone snaps back. Use **Resync** if needed.

## Run locally

```bash
cd Channel-AB
python3 -m http.server 8080
```

Open http://localhost:8080 and press **Start** (or click a guide station).

Also hosted at `/bandstand` on [hawksndoves](https://github.com/Elvisfan68/hawksndoves).

## Playlist

`playlist.json` is built from the Footage sheet. Durations come from `yt-dlp` when YouTube allows it; the rest use median estimates by clip type (`INT`, `PFM`, `DNC`, …) so the loop still covers the full index. Re-run the builder later to replace estimates with real lengths:

```bash
python3 scripts/build_playlist.py --ods /path/to/Index.ods
```
