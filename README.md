# Grand Rapids Observatory

Dark-mode Apple-style Mission Control dashboard for **Grand Rapids / Kent County, Michigan** — built in **Rust** (`axum` + `reqwest/rustls`, zero OpenSSL runtime dependencies) with a single stripped binary, built-in `--healthcheck`, and hardened non-root Docker image ready for **Argus** on `butts-lab`.

## Live Data Feeds
- **88 MDOT Mi Drive Cameras** across Kent County (US-131, I-196, I-96, M-6 + 17 downtown/skyline core cameras) with auto-refreshing thumbnails, fullscreen 5s live view, and 6-cam **Skyline Scan**
- **ADS-B Airspace** (`ADSB.lol`, 40 nm around `KGRR` + military proximity within 150 mi; flags low flyers `<4.5k ft`, helicopters, military, emergency squawks)
- **Seismic & Frost Quake (Cryoseism) Telemetry** (`USGS` regional events + `Open-Meteo` topsoil temp/moisture & 36h freeze-drop risk model)
- **Weather, Doppler Radar & Smoke/AQI** (`NWS KGRR` obs + Kent County alerts, `RainViewer` animated radar, `Open-Meteo` US AQI / PM2.5 / PM10 / CO / Ozone)
- **City Systems & Local News Wire** (`USGS 04119000` Grand River stage/flow, `NOAA SWPC` Aurora Kp index, `WOOD TV8` + `FOX 17` + `MLive GR` RSS with incident keyword tagging)
- **30-Day Rolling Diary & In-App Feedback** (bundled SQLite in `${DATA_DIR}/observatory.db` with WAL mode):
  - Lightweight anonymous interaction habits (top cameras, corridor filters, Boom Checks, Skyline Scans, 24h EST peak-activity chart) auto-pruned after 30 days
  - Periodic 15-minute Grand Rapids telemetry diary (temp, Frost Quake risk, AQI/PM2.5, Grand River stage, Kp, aircraft/low flyers, local USGS quakes) auto-pruned after 30 days
  - Built-in **Feedback** button (`Feature Idea`, `Camera Request`, `Boom Report`, `Bug`, `General`) persisted permanently and viewable in the **30d Diary** modal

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
