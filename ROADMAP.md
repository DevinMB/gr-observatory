# Grand Rapids Observatory — Roadmap

## Planned Next Features

### 1. 30-Day Rolling Diary & Usage Habits (SQLite in `/data`)
- **User Habits Log (30-day rolling retention):** Lightweight, privacy-friendly event logging to understand how people actually use the observatory:
  - Most-clicked MDOT cameras & corridors (`Skyline & Core`, `US-131`, `I-196`, `I-96`, `M-6`)
  - Frequency & timestamps of **Boom Check** and **Skyline Scan** triggers
  - Map layer toggles (`Cameras`, `Airspace`, `Radar`, `Seismic`, radar loop) and news filter usage
  - Peak usage times of day / daily active sessions
- **City Telemetry 30-Day Diary (optional companion):** Periodic snapshots (every 15–30 min) of Frost Quake risk, KGRR temperature/pressure, AQI/PM2.5, Grand River stage, Kp index, and local seismic/low-flyer spikes so past booms and trends can be reviewed over a 30-day window.
- **Auto-pruning:** Background task prunes records older than 30 days to keep DB size small (<10 MB).
- **Insights View:** Clean dark-glass drawer/page showing top cameras, feature usage breakdown, and 30-day activity timeline.

### 2. Built-in Feedback Button & Log
- **UI:** Subtle Apple-glass **Feedback** button in the top bar opening a quick modal with:
  - Category selector (`Feature Idea`, `Camera Request`, `Bug`, `Boom Report`)
  - Free-text note + optional name/neighborhood
  - Automatic context capture (active filter/camera/timestamp)
- **Storage & Review:** Saved to SQLite (`feedback` table) with an easy review endpoint/view (and optional webhook/Telegram alert later).

### 3. Container / Argus Note When Implementing
- Add `rusqlite` (`bundled` feature, zero external SQLite runtime deps) and mount a persistent `/data` volume in `compose.yml` (`DATA_DIR=/data`) while keeping the container root filesystem `read_only: true`.
