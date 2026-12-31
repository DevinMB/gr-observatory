# Grand Rapids Observatory

Dark-mode Apple-style Mission Control dashboard for **Grand Rapids / Kent County, Michigan** — built in **Rust** (`axum` + `reqwest/rustls`, zero OpenSSL runtime dependencies) with a single stripped binary, built-in `--healthcheck`, and hardened non-root Docker image ready for **Argus** on `butts-lab`.

## Live Data Feeds (v1.2)
- **Virtualized Grand Rapids Skyline** — interactive atmospheric panorama of downtown GR landmarks (River House, Plaza Towers, Amway Grand, JW Marriott, McKay Tower, Blue Bridge) driven by live solar elevation, cloud cover, precipitation, smoke haze, NOAA Aurora Kp, ADS-B airspace, and Grand River flow
- **88 MDOT Mi Drive Cameras** across Kent County with real frame-change SHA/hash freshness timestamps (no fake "LIVE" badges), fullscreen 5s lightbox, and 6-cam **Skyline Scan**
- **Consumers Energy Kent County Outages** (`CEOutageMap` ArcGIS API) — live customer outage totals, active job causes/ETRs, map markers, and **Boom Check** integration
- **KGRR Aviation METAR + 3h Barometer Trend** (`aviationweather.gov`) — flight category (`VFR/MVFR/IFR`), cloud ceiling, altimeter `inHg`, pressure trend, and raw METAR
- **Lake Michigan Lake-Effect Snow Engine** (`NOAA NDBC` Holland `HLNM4` & Muskegon `MKGM4`) — live Lake Michigan water temp, Lake-to-GR ΔT, shore wind/gusts, and onshore fetch classification
- **The Rapid Live Bus Fleet** (`ridetherapid.org`) — live ~75 buses across 25 routes with on-time fleet metrics and toggleable map layer
- **Sun, Moon & Daylight Telemetry** + **24h/30d Sparklines** + **ADS-B Airspace** (`ADSB.lol`) + **USGS Seismic & Frost Quake Model** + **RainViewer Radar** + **Local News Wire** (`WOOD TV8`, `FOX 17`, `MLive GR`)
- **30-Day Rolling Diary & In-App Feedback** (bundled SQLite `rusqlite` `0.44` in `${DATA_DIR}/observatory.db` with WAL mode)
- **True HDR Wide-Gamut Dark Mode** (`Display-P3` + `dynamic-range: high` obsidian glass UI)

## Local Run
```bash
cargo run --release
# Open http://127.0.0.1:4190
```

## Docker / Argus Deployment
```bash
docker compose -f compose.yml up -d --build
```
- **Image:** Multi-stage `rust:1-bookworm` → `debian:bookworm-slim` (non-root `1000:1000`, `read_only: true`, `cap_drop: [ALL]`, built-in `HEALTHCHECK` via `/app/gr-observatory --healthcheck`)
- **Health endpoint:** `GET /api/health`
- **Persistent volume:** `gr-observatory-data:/data` (stores `observatory.db` — a few MB over 30 days)
- **Port:** `4190` (configurable via `PORT` / `HOST`)
- **Secrets required:** None (all upstream feeds are public, unauthenticated APIs)

## Recommended `butts-lab` Specs (3–4 Users)
- **Dedicated VM (`gr-observatory`, VM 112):** `2 vCPU`, `1.5 GB RAM`, `16 GB` disk (Ubuntu 24.04 + Docker + QEMU guest agent)
- **Docker Container Limits:**
  - **CPU limit:** `0.5` cores (`0.1` reservation)
  - **Memory limit:** `160 MB` (`32 MB` reservation)
  - **Storage / Volumes:** Named volume mounted at `/data` (`read_only: true` rootfs)
