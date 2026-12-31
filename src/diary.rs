use std::{
    fs,
    path::Path,
    sync::{Arc, Mutex},
};

use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use time::OffsetDateTime;

const RETENTION_SECS: i64 = 30 * 86_400;

#[derive(Clone)]
pub struct DiaryStore {
    conn: Arc<Mutex<Connection>>,
}

#[derive(Debug, Deserialize)]
pub struct HabitEventIn {
    pub kind: String,
    #[serde(default)]
    pub target: String,
    #[serde(default)]
    pub detail: String,
}

#[derive(Debug, Deserialize)]
pub struct FeedbackIn {
    pub category: String,
    pub message: String,
    #[serde(default)]
    pub neighborhood: String,
    #[serde(default)]
    pub context: String,
}

#[derive(Debug, Serialize)]
pub struct TelemetrySnapshot {
    pub ts: i64,
    #[serde(rename = "tempF")]
    pub temp_f: Option<f64>,
    #[serde(rename = "pressureHpa")]
    pub pressure_hpa: Option<f64>,
    #[serde(rename = "frostScore")]
    pub frost_score: Option<i64>,
    #[serde(rename = "frostLevel")]
    pub frost_level: String,
    pub aqi: Option<i64>,
    pub pm25: Option<f64>,
    #[serde(rename = "riverFt")]
    pub river_ft: Option<f64>,
    pub kp: Option<f64>,
    #[serde(rename = "acCount")]
    pub ac_count: Option<i64>,
    #[serde(rename = "lowFlyers")]
    pub low_flyers: Option<i64>,
    #[serde(rename = "localQuakes")]
    pub local_quakes: Option<i64>,
}

fn clamp_str(s: &str, max_chars: usize) -> String {
    s.trim().chars().take(max_chars).collect()
}

fn now_unix() -> i64 {
    OffsetDateTime::now_utc().unix_timestamp()
}

impl DiaryStore {
    pub fn open_dir(data_dir: &Path) -> Result<Self, String> {
        fs::create_dir_all(data_dir)
            .map_err(|e| format!("failed to create data dir {}: {e}", data_dir.display()))?;
        let db_path = data_dir.join("observatory.db");
        let conn = Connection::open(&db_path)
            .map_err(|e| format!("failed to open {}: {e}", db_path.display()))?;
        Self::init(conn)
    }

    pub fn open_in_memory() -> Result<Self, String> {
        let conn = Connection::open_in_memory().map_err(|e| format!("in-memory sqlite: {e}"))?;
        Self::init(conn)
    }

    fn init(conn: Connection) -> Result<Self, String> {
        conn.execute_batch(
            r#"
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA busy_timeout = 5000;

            CREATE TABLE IF NOT EXISTS habit_events (
                id      INTEGER PRIMARY KEY AUTOINCREMENT,
                ts      INTEGER NOT NULL,
                kind    TEXT NOT NULL,
                target  TEXT NOT NULL DEFAULT '',
                detail  TEXT NOT NULL DEFAULT ''
            );
            CREATE INDEX IF NOT EXISTS idx_habit_ts ON habit_events(ts);
            CREATE INDEX IF NOT EXISTS idx_habit_kind ON habit_events(kind);

            CREATE TABLE IF NOT EXISTS telemetry_diary (
                id           INTEGER PRIMARY KEY AUTOINCREMENT,
                ts           INTEGER NOT NULL,
                temp_f       REAL,
                pressure_hpa REAL,
                frost_score  INTEGER,
                frost_level  TEXT NOT NULL DEFAULT '',
                aqi          INTEGER,
                pm25         REAL,
                river_ft     REAL,
                kp           REAL,
                ac_count     INTEGER,
                low_flyers   INTEGER,
                local_quakes INTEGER
            );
            CREATE INDEX IF NOT EXISTS idx_telemetry_ts ON telemetry_diary(ts);

            CREATE TABLE IF NOT EXISTS feedback (
                id           INTEGER PRIMARY KEY AUTOINCREMENT,
                ts           INTEGER NOT NULL,
                category     TEXT NOT NULL,
                message      TEXT NOT NULL,
                neighborhood TEXT NOT NULL DEFAULT '',
                context      TEXT NOT NULL DEFAULT ''
            );
            CREATE INDEX IF NOT EXISTS idx_feedback_ts ON feedback(ts);
            "#,
        )
        .map_err(|e| format!("sqlite schema init failed: {e}"))?;

        // Idempotent migration for existing v1.1 SQLite files
        let _ = conn.execute("ALTER TABLE telemetry_diary ADD COLUMN pressure_hpa REAL", []);

        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
        })
    }

    pub fn record_event(&self, ev: &HabitEventIn) -> Result<(), String> {
        self.record_event_at(now_unix(), ev)
    }

    pub fn record_event_at(&self, ts: i64, ev: &HabitEventIn) -> Result<(), String> {
        let allowed = matches!(
            ev.kind.as_str(),
            "page_view"
                | "camera_open"
                | "camera_filter"
                | "boom_check"
                | "skyline_scan"
                | "layer_toggle"
                | "radar_loop"
                | "news_filter"
                | "aircraft_focus"
                | "quick_link"
                | "manual_sync"
        );
        if !allowed {
            return Err("unsupported event kind".into());
        }
        let target = clamp_str(&ev.target, 120);
        let detail = clamp_str(&ev.detail, 200);
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        conn.execute(
            "INSERT INTO habit_events (ts, kind, target, detail) VALUES (?1, ?2, ?3, ?4)",
            params![ts, ev.kind, target, detail],
        )
        .map_err(|e| format!("insert habit_event: {e}"))?;
        Ok(())
    }

    pub fn record_feedback(&self, fb: &FeedbackIn) -> Result<i64, String> {
        let msg = clamp_str(&fb.message, 1500);
        if msg.len() < 3 {
            return Err("Feedback message must be at least 3 characters.".into());
        }
        let category = match fb.category.trim() {
            "Feature Idea" | "Camera Request" | "Bug" | "Boom Report" | "General" => {
                fb.category.trim().to_string()
            }
            _ => "General".to_string(),
        };
        let neighborhood = clamp_str(&fb.neighborhood, 80);
        let context = clamp_str(&fb.context, 240);
        let ts = now_unix();

        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        conn.execute(
            "INSERT INTO feedback (ts, category, message, neighborhood, context) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![ts, category, msg, neighborhood, context],
        )
        .map_err(|e| format!("insert feedback: {e}"))?;
        Ok(conn.last_insert_rowid())
    }

    pub fn record_telemetry_snapshot(&self, snap: &TelemetrySnapshot) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        conn.execute(
            "INSERT INTO telemetry_diary (ts, temp_f, pressure_hpa, frost_score, frost_level, aqi, pm25, river_ft, kp, ac_count, low_flyers, local_quakes)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                snap.ts,
                snap.temp_f,
                snap.pressure_hpa,
                snap.frost_score,
                clamp_str(&snap.frost_level, 24),
                snap.aqi,
                snap.pm25,
                snap.river_ft,
                snap.kp,
                snap.ac_count,
                snap.low_flyers,
                snap.local_quakes,
            ],
        )
        .map_err(|e| format!("insert telemetry_diary: {e}"))?;
        Ok(())
    }

    pub fn prune_older_than_30d(&self) -> Result<(usize, usize), String> {
        let cutoff = now_unix() - RETENTION_SECS;
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        let ev_deleted = conn
            .execute("DELETE FROM habit_events WHERE ts < ?1", params![cutoff])
            .map_err(|e| format!("prune habit_events: {e}"))?;
        let tel_deleted = conn
            .execute("DELETE FROM telemetry_diary WHERE ts < ?1", params![cutoff])
            .map_err(|e| format!("prune telemetry_diary: {e}"))?;
        Ok((ev_deleted, tel_deleted))
    }

    pub fn summary(&self) -> Result<Value, String> {
        let cutoff = now_unix() - RETENTION_SECS;
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;

        let total_events: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM habit_events WHERE ts >= ?1",
                params![cutoff],
                |r| r.get(0),
            )
            .unwrap_or(0);

        let active_days: i64 = conn
            .query_row(
                "SELECT COUNT(DISTINCT date(ts - 18000, 'unixepoch')) FROM habit_events WHERE ts >= ?1",
                params![cutoff],
                |r| r.get(0),
            )
            .unwrap_or(0);

        // Events by kind
        let mut by_kind = Vec::new();
        {
            let mut stmt = conn
                .prepare("SELECT kind, COUNT(*) AS c FROM habit_events WHERE ts >= ?1 GROUP BY kind ORDER BY c DESC")
                .map_err(|e| format!("query by_kind: {e}"))?;
            let rows = stmt
                .query_map(params![cutoff], |r| {
                    Ok(json!({ "kind": r.get::<_, String>(0)?, "count": r.get::<_, i64>(1)? }))
                })
                .map_err(|e| format!("map by_kind: {e}"))?;
            for row in rows.flatten() {
                by_kind.push(row);
            }
        }

        // Top cameras
        let mut top_cameras = Vec::new();
        {
            let mut stmt = conn
                .prepare(
                    "SELECT target, COUNT(*) AS c FROM habit_events
                     WHERE ts >= ?1 AND kind = 'camera_open' AND target != ''
                     GROUP BY target ORDER BY c DESC LIMIT 8",
                )
                .map_err(|e| format!("query top_cameras: {e}"))?;
            let rows = stmt
                .query_map(params![cutoff], |r| {
                    Ok(json!({ "camera": r.get::<_, String>(0)?, "count": r.get::<_, i64>(1)? }))
                })
                .map_err(|e| format!("map top_cameras: {e}"))?;
            for row in rows.flatten() {
                top_cameras.push(row);
            }
        }

        // Top corridor filters / quick links
        let mut top_filters = Vec::new();
        {
            let mut stmt = conn
                .prepare(
                    "SELECT target, COUNT(*) AS c FROM habit_events
                     WHERE ts >= ?1 AND kind IN ('camera_filter', 'quick_link') AND target != ''
                     GROUP BY target ORDER BY c DESC LIMIT 8",
                )
                .map_err(|e| format!("query top_filters: {e}"))?;
            let rows = stmt
                .query_map(params![cutoff], |r| {
                    Ok(json!({ "label": r.get::<_, String>(0)?, "count": r.get::<_, i64>(1)? }))
                })
                .map_err(|e| format!("map top_filters: {e}"))?;
            for row in rows.flatten() {
                top_filters.push(row);
            }
        }

        // 24-hour activity histogram (Grand Rapids local EST = UTC-5)
        let mut hourly = [0i64; 24];
        {
            let mut stmt = conn
                .prepare(
                    "SELECT CAST(strftime('%H', ts - 18000, 'unixepoch') AS INTEGER) AS hr, COUNT(*)
                     FROM habit_events WHERE ts >= ?1 GROUP BY hr",
                )
                .map_err(|e| format!("query hourly: {e}"))?;
            let rows = stmt
                .query_map(params![cutoff], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))
                .map_err(|e| format!("map hourly: {e}"))?;
            for (hr, cnt) in rows.flatten() {
                if (0..24).contains(&hr) {
                    hourly[hr as usize] = cnt;
                }
            }
        }

        // Daily activity (last 30 days)
        let mut daily = Vec::new();
        {
            let mut stmt = conn
                .prepare(
                    "SELECT date(ts - 18000, 'unixepoch') AS day, COUNT(*) AS c
                     FROM habit_events WHERE ts >= ?1
                     GROUP BY day ORDER BY day DESC LIMIT 30",
                )
                .map_err(|e| format!("query daily: {e}"))?;
            let rows = stmt
                .query_map(params![cutoff], |r| {
                    Ok(json!({ "day": r.get::<_, String>(0)?, "count": r.get::<_, i64>(1)? }))
                })
                .map_err(|e| format!("map daily: {e}"))?;
            for row in rows.flatten() {
                daily.push(row);
            }
            daily.reverse();
        }

        // 30-day City Telemetry extremes + recent snapshots
        let (snap_count, min_temp, max_frost, max_aqi): (i64, Option<f64>, Option<i64>, Option<i64>) =
            conn.query_row(
                "SELECT COUNT(*), MIN(temp_f), MAX(frost_score), MAX(aqi)
                 FROM telemetry_diary WHERE ts >= ?1",
                params![cutoff],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap_or((0, None, None, None));

        let mut recent_telemetry = Vec::new();
        {
            let mut stmt = conn
                .prepare(
                    "SELECT ts, temp_f, pressure_hpa, frost_score, frost_level, aqi, pm25, river_ft, kp, ac_count, low_flyers, local_quakes
                     FROM telemetry_diary WHERE ts >= ?1 ORDER BY ts DESC LIMIT 96",
                )
                .map_err(|e| format!("query recent_telemetry: {e}"))?;
            let rows = stmt
                .query_map(params![cutoff], |r| {
                    Ok(TelemetrySnapshot {
                        ts: r.get(0)?,
                        temp_f: r.get(1)?,
                        pressure_hpa: r.get(2)?,
                        frost_score: r.get(3)?,
                        frost_level: r.get(4)?,
                        aqi: r.get(5)?,
                        pm25: r.get(6)?,
                        river_ft: r.get(7)?,
                        kp: r.get(8)?,
                        ac_count: r.get(9)?,
                        low_flyers: r.get(10)?,
                        local_quakes: r.get(11)?,
                    })
                })
                .map_err(|e| format!("map recent_telemetry: {e}"))?;
            for row in rows.flatten() {
                recent_telemetry.push(row);
            }
        }

        // Feedback entries (most recent 50)
        let feedback_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM feedback", [], |r| r.get(0))
            .unwrap_or(0);
        let mut feedback_items = Vec::new();
        {
            let mut stmt = conn
                .prepare(
                    "SELECT id, ts, category, message, neighborhood, context
                     FROM feedback ORDER BY ts DESC LIMIT 50",
                )
                .map_err(|e| format!("query feedback: {e}"))?;
            let rows = stmt
                .query_map([], |r| {
                    Ok(json!({
                        "id": r.get::<_, i64>(0)?,
                        "ts": r.get::<_, i64>(1)?,
                        "category": r.get::<_, String>(2)?,
                        "message": r.get::<_, String>(3)?,
                        "neighborhood": r.get::<_, String>(4)?,
                        "context": r.get::<_, String>(5)?,
                    }))
                })
                .map_err(|e| format!("map feedback: {e}"))?;
            for row in rows.flatten() {
                feedback_items.push(row);
            }
        }

        Ok(json!({
            "windowDays": 30,
            "habits": {
                "totalEvents": total_events,
                "activeDays": active_days,
                "byKind": by_kind,
                "topCameras": top_cameras,
                "topFilters": top_filters,
                "hourlyEst": hourly,
                "daily": daily,
            },
            "cityDiary": {
                "snapshotCount": snap_count,
                "minTempF": min_temp,
                "maxFrostScore": max_frost,
                "maxAqi": max_aqi,
                "recent": recent_telemetry,
            },
            "feedback": {
                "total": feedback_count,
                "items": feedback_items,
            }
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn habits_pruning_and_feedback_work() {
        let store = DiaryStore::open_in_memory().unwrap();
        let now = now_unix();
        // Old event (35 days ago) should be pruned
        store
            .record_event_at(
                now - 35 * 86_400,
                &HabitEventIn {
                    kind: "boom_check".into(),
                    target: "".into(),
                    detail: "".into(),
                },
            )
            .unwrap();
        // Recent events stay
        store
            .record_event_at(
                now,
                &HabitEventIn {
                    kind: "camera_open".into(),
                    target: "US-131 @ Pearl St".into(),
                    detail: "2120".into(),
                },
            )
            .unwrap();
        store
            .record_event_at(
                now,
                &HabitEventIn {
                    kind: "boom_check".into(),
                    target: "banner".into(),
                    detail: "".into(),
                },
            )
            .unwrap();

        let (pruned_ev, _) = store.prune_older_than_30d().unwrap();
        assert_eq!(pruned_ev, 1);

        let fid = store
            .record_feedback(&FeedbackIn {
                category: "Boom Report".into(),
                message: "Heard three booms in Creston around 8:40 AM!".into(),
                neighborhood: "Creston".into(),
                context: "filter=skyline".into(),
            })
            .unwrap();
        assert!(fid > 0);

        let sum = store.summary().unwrap();
        assert_eq!(sum["habits"]["totalEvents"], 2);
        assert_eq!(sum["habits"]["topCameras"][0]["camera"], "US-131 @ Pearl St");
        assert_eq!(sum["feedback"]["total"], 1);
        assert_eq!(sum["feedback"]["items"][0]["neighborhood"], "Creston");
    }
}
