# Channel AB

Nonstop, globally synced American Bandstand stream from the Footage links in `Index.ods`.

Plain page: Start / Resync, the player, and clip info. No CRT chrome.

## Ads / sync

YouTube controls ads on embeds — there is no supported way to turn them off. Ads pause or stall playback and break clock sync.

This player uses a shared wall-clock schedule (`Date.now()` → clip + offset). Every second it compares `getCurrentTime()` to that schedule and seeks when drift exceeds ~2.5s. An ad may interrupt briefly; afterward everyone snaps back. Use **Resync** if needed.

## Run locally

```bash
cd Channel-AB
python3 -m http.server 8080
```

Open http://localhost:8080 and press **Start**.

## Playlist

`playlist.json` is built from the Footage sheet. Durations come from `yt-dlp` when YouTube allows it; the rest use median estimates by clip type (`INT`, `PFM`, `DNC`, …) so the loop still covers the full index. Re-run the builder later to replace estimates with real lengths:

```bash
python3 scripts/build_playlist.py --ods /path/to/Index.ods
```
