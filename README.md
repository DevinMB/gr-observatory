# Grand Rapids Observatory

Dark-mode Apple-style Mission Control dashboard for **Grand Rapids / Kent County, Michigan** — built in **Rust** (`axum` + `reqwest/rustls`, zero OpenSSL runtime dependencies) with a single stripped binary, built-in `--healthcheck`, and hardened non-root Docker image ready for **Argus** on `butts-lab`.

## Live Data Feeds
- **88 MDOT Mi Drive Cameras** across Kent County (US-131, I-196, I-96, M-6 + 17 downtown/skyline core cameras) with auto-refreshing thumbnails, fullscreen 5s live view, and 6-cam **Skyline Scan**
- **ADS-B Airspace** (`ADSB.lol`, 40 nm around `KGRR` + military proximity within 150 mi; flags low flyers `<4.5k ft`, helicopters, military, emergency squawks)
- **Seismic & Frost Quake (Cryoseism) Telemetry** (`USGS` regional events + `Open-Meteo` topsoil temp/moisture & 36h freeze-drop risk model)
- **Weather, Doppler Radar & Smoke/AQI** (`NWS KGRR` obs + Kent County alerts, `RainViewer` animated radar, `Open-Meteo` US AQI / PM2.5 / PM10 / CO / Ozone)
- **City Systems & Local News Wire** (`USGS 04119000` Grand River stage/flow, `NOAA SWPC` Aurora Kp index, `WOOD TV8` + `FOX 17` + `MLive GR` RSS with incident keyword tagging)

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
- **Port:** `4190` (configurable via `PORT` / `HOST`)
- **Secrets required:** None (all upstream feeds are public, unauthenticated APIs)

## Recommended `butts-lab` Container Specs (3–4 Users)
Because the backend is a single compiled Rust binary (~6.3 MB) with shared in-memory TTL caching across all users and zero database/disk state:

- **Proxmox LXC (if running dedicated LXC for Docker/app):**
  - **vCPU:** `1 vCPU` *(plenty; uses <1% idle, brief <5% spikes during cache refreshes)*
  - **RAM:** `256 MB` *(512 MB comfortable if running Docker engine inside the LXC; the Rust binary itself uses **~20–25 MB RSS** with all caches warm!)*
  - **Disk:** `4 GB` *(8 GB if building Docker images locally inside the LXC; runtime image is only ~90 MB)*
- **Docker Container Limits (if running on an existing Docker host LXC alongside other Argus apps):**
  - **CPU limit:** `0.5` cores (`0.1` reservation)
  - **Memory limit:** `128 MB` (`32 MB` reservation)
  - **Storage / Volumes:** None (`read_only: true` — 100% stateless!)
