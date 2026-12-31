mod diary;
mod feeds;

use std::{
    collections::{HashMap, HashSet, hash_map::DefaultHasher},
    env,
    hash::{Hash, Hasher},
    net::SocketAddr,
    path::PathBuf,
    sync::Arc,
    time::{Duration, Instant},
};

use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderName, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use diary::{DiaryStore, FeedbackIn, HabitEventIn, TelemetrySnapshot};
use feeds::{
    build_lake_michigan, compute_astronomy, parse_consumers_outages, parse_metar,
    parse_rapid_transit,
};
use regex::Regex;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use time::{
    OffsetDateTime,
    format_description::well_known::{Rfc2822, Rfc3339},
};
use tokio::sync::RwLock;
use tower_http::{
    compression::CompressionLayer,
    services::{ServeDir, ServeFile},
    set_header::SetResponseHeaderLayer,
};
use tracing::{error, info, warn};

const GR_LAT: f64 = 42.9634;
const GR_LON: f64 = -85.6681;
const UA: &str = "GrandRapidsObservatory/1.0 (+https://github.com/DevinMB/gr-observatory)";
const BROWSER_UA: &str = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36";

const SKYLINE_PRIORITY_IDS: &[u64] = &[
    2120, 2183, 2104, 3675, 3424, 503, 504, 505, 513, 510, 509, 514, 3441, 3442, 2101, 4201,
];

#[derive(Clone)]
struct CacheEntry {
    stored_at: Instant,
    value: Value,
}

#[derive(Clone, Serialize)]
struct CamFrameMeta {
    #[serde(skip_serializing)]
    hash: u64,
    #[serde(rename = "changedAt")]
    changed_at: i64,
    #[serde(rename = "checkedAt")]
    checked_at: i64,
}

#[derive(Clone)]
struct AppState {
    http: Client,
    cache: Arc<RwLock<HashMap<String, CacheEntry>>>,
    cam_frames: Arc<RwLock<HashMap<u64, CamFrameMeta>>>,
    diary: DiaryStore,
    started_at: Instant,
    commit: String,
    skyline_ids: Arc<HashSet<u64>>,
    re_id: Regex,
    re_img: Regex,
    re_lat: Regex,
    re_lon: Regex,
    re_item: Regex,
    re_title: Regex,
    re_link: Regex,
    re_pubdate: Regex,
    re_desc: Regex,
    re_tags: Regex,
    re_cdata: Regex,
    re_incident: Regex,
}

impl AppState {
    fn new(diary: DiaryStore) -> Self {
        let http = Client::builder()
            .timeout(Duration::from_secs(20))
            .connect_timeout(Duration::from_secs(10))
            .pool_max_idle_per_host(8)
            .build()
            .expect("failed to build reqwest client");

        Self {
            http,
            cache: Arc::new(RwLock::new(HashMap::new())),
            cam_frames: Arc::new(RwLock::new(HashMap::new())),
            diary,
            started_at: Instant::now(),
            commit: env::var("APP_COMMIT").unwrap_or_else(|_| "dev".into()),
            skyline_ids: Arc::new(SKYLINE_PRIORITY_IDS.iter().copied().collect()),
            re_id: Regex::new(r"id=(\d+)").unwrap(),
            re_img: Regex::new(r#"src=["']([^"']+)["']"#).unwrap(),
            re_lat: Regex::new(r"lat=([-\d.]+)").unwrap(),
            re_lon: Regex::new(r"lon=([-\d.]+)").unwrap(),
            re_item: Regex::new(r"(?is)<item\b[^>]*>([\s\S]*?)</item>").unwrap(),
            re_title: Regex::new(r"(?is)<title[^>]*>([\s\S]*?)</title>").unwrap(),
            re_link: Regex::new(r"(?is)<link[^>]*>([\s\S]*?)</link>").unwrap(),
            re_pubdate: Regex::new(r"(?is)<pubDate[^>]*>([\s\S]*?)</pubDate>").unwrap(),
            re_desc: Regex::new(r"(?is)<description[^>]*>([\s\S]*?)</description>").unwrap(),
            re_tags: Regex::new(r"<[^>]+>").unwrap(),
            re_cdata: Regex::new(r"(?s)<!\[CDATA\[([\s\S]*?)\]\]>").unwrap(),
            re_incident: Regex::new(
                r"(?i)\b(boom|booms|explosion|explosions|blast|shake|shaking|shook|quake|earthquake|frost quake|cryoseism|fire|smoke|flames|outage|power|transformer|crash|shooting|police|evacuat|emergency|tornado|blizzard|warning)\b",
            )
            .unwrap(),
        }
    }

    async fn cached<F, Fut>(&self, key: &str, ttl: Duration, fetch: F) -> Result<Value, String>
    where
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = Result<Value, String>>,
    {
        let existing = {
            let guard = self.cache.read().await;
            guard.get(key).cloned()
        };
        if let Some(entry) = &existing
            && entry.stored_at.elapsed() < ttl
        {
            return Ok(entry.value.clone());
        }
        match fetch().await {
            Ok(val) => {
                let mut guard = self.cache.write().await;
                guard.insert(
                    key.to_string(),
                    CacheEntry {
                        stored_at: Instant::now(),
                        value: val.clone(),
                    },
                );
                Ok(val)
            }
            Err(err) => {
                if let Some(stale) = existing {
                    warn!("upstream error for {key} ({err}), serving stale cache");
                    Ok(stale.value)
                } else {
                    Err(err)
                }
            }
        }
    }

    async fn fetch_json(&self, url: &str) -> Result<Value, String> {
        let resp = self
            .http
            .get(url)
            .header(header::USER_AGENT, UA)
            .header(header::ACCEPT, "application/json, application/geo+json, */*")
            .send()
            .await
            .map_err(|e| format!("{url}: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("{url}: HTTP {}", resp.status()));
        }
        resp.json::<Value>()
            .await
            .map_err(|e| format!("{url}: json decode: {e}"))
    }

    async fn fetch_text(&self, url: &str) -> Result<String, String> {
        let resp = self
            .http
            .get(url)
            .header(header::USER_AGENT, BROWSER_UA)
            .send()
            .await
            .map_err(|e| format!("{url}: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("{url}: HTTP {}", resp.status()));
        }
        resp.text()
            .await
            .map_err(|e| format!("{url}: text decode: {e}"))
    }
}

fn now_iso() -> String {
    OffsetDateTime::now_utc()
        .format(&Rfc3339)
        .unwrap_or_else(|_| "1970-01-01T00:00:00Z".into())
}

fn haversine_miles(lat1: f64, lon1: f64, lat2: f64, lon2: f64) -> f64 {
    const R: f64 = 3958.8;
    let d_lat = (lat2 - lat1).to_radians();
    let d_lon = (lon2 - lon1).to_radians();
    let a = (d_lat / 2.0).sin().powi(2)
        + lat1.to_radians().cos() * lat2.to_radians().cos() * (d_lon / 2.0).sin().powi(2);
    R * 2.0 * a.sqrt().atan2((1.0 - a).sqrt())
}

fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

// ---------- Healthcheck ----------
async fn api_health(State(st): State<AppState>) -> impl IntoResponse {
    Json(json!({
        "status": "ok",
        "service": "gr-observatory",
        "version": env!("CARGO_PKG_VERSION"),
        "commit": st.commit,
        "diary": "ok",
        "uptimeSecs": st.started_at.elapsed().as_secs(),
    }))
}

async fn run_healthcheck(port: u16) -> i32 {
    let url = format!("http://127.0.0.1:{port}/api/health");
    let client = match Client::builder().timeout(Duration::from_secs(3)).build() {
        Ok(c) => c,
        Err(_) => return 1,
    };
    match client.get(url).send().await {
        Ok(r) if r.status().is_success() => 0,
        _ => 1,
    }
}

// ---------- Cameras ----------
#[derive(Debug, Clone, Serialize, Deserialize)]
struct CameraInfo {
    id: u64,
    title: String,
    route: String,
    location: String,
    direction: String,
    lat: f64,
    lon: f64,
    #[serde(rename = "distMi")]
    dist_mi: f64,
    skyline: bool,
    #[serde(rename = "imgUrl")]
    img_url: String,
}

async fn fetch_cameras(st: &AppState) -> Result<Value, String> {
    st.cached("cameras", Duration::from_secs(600), || async {
        let (list, map_pts) = tokio::try_join!(
            st.fetch_json("https://mdotjboss.state.mi.us/MiDrive/camera/list"),
            st.fetch_json("https://mdotjboss.state.mi.us/MiDrive/camera/AllForMap"),
        )?;

        let mut coords: HashMap<u64, (f64, f64, Option<String>)> = HashMap::new();
        if let Some(arr) = map_pts.as_array() {
            for p in arr {
                if let (Some(id), Some(lat), Some(lon)) = (
                    p.get("id").and_then(Value::as_u64),
                    p.get("latitude").and_then(Value::as_f64),
                    p.get("longitude").and_then(Value::as_f64),
                ) {
                    let title = p.get("title").and_then(Value::as_str).map(String::from);
                    coords.insert(id, (lat, lon, title));
                }
            }
        }

        let mut cams: Vec<CameraInfo> = Vec::new();
        if let Some(arr) = list.as_array() {
            for item in arr {
                let county = item.get("county").and_then(Value::as_str).unwrap_or("");
                if !county.to_ascii_lowercase().contains("kent") {
                    continue;
                }
                let Some(id) = st
                    .re_id
                    .captures(county)
                    .and_then(|c| c.get(1))
                    .and_then(|m| m.as_str().parse::<u64>().ok())
                else {
                    continue;
                };
                let image_html = item.get("image").and_then(Value::as_str).unwrap_or("");
                let Some(raw_img) = st
                    .re_img
                    .captures(image_html)
                    .and_then(|c| c.get(1))
                    .map(|m| m.as_str().replace("&amp;", "&"))
                else {
                    continue;
                };
                let img_url = if raw_img.starts_with('/') {
                    format!("https://mdotjboss.state.mi.us{raw_img}")
                } else {
                    raw_img
                };

                let (lat, lon, map_title) = if let Some((la, lo, t)) = coords.get(&id) {
                    (*la, *lo, t.clone())
                } else {
                    let la = st
                        .re_lat
                        .captures(county)
                        .and_then(|c| c.get(1))
                        .and_then(|m| m.as_str().parse::<f64>().ok());
                    let lo = st
                        .re_lon
                        .captures(county)
                        .and_then(|c| c.get(1))
                        .and_then(|m| m.as_str().parse::<f64>().ok());
                    match (la, lo) {
                        (Some(la), Some(lo)) => (la, lo, None),
                        _ => continue,
                    }
                };

                let dist_mi = round1(haversine_miles(GR_LAT, GR_LON, lat, lon));
                let route = item
                    .get("route")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let location = item
                    .get("location")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .trim_start_matches('@')
                    .trim()
                    .to_string();
                let title = map_title.unwrap_or_else(|| format!("{route} @ {location}"));
                let direction = item
                    .get("direction")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let skyline = st.skyline_ids.contains(&id) || dist_mi <= 2.4;

                cams.push(CameraInfo {
                    id,
                    title,
                    route,
                    location,
                    direction,
                    lat,
                    lon,
                    dist_mi,
                    skyline,
                    img_url,
                });
            }
        }

        cams.sort_by(|a, b| {
            let ap = if st.skyline_ids.contains(&a.id) { 0 } else { 1 };
            let bp = if st.skyline_ids.contains(&b.id) { 0 } else { 1 };
            ap.cmp(&bp)
                .then_with(|| a.dist_mi.total_cmp(&b.dist_mi))
                .then_with(|| a.id.cmp(&b.id))
        });

        Ok(json!({
            "updatedAt": now_iso(),
            "count": cams.len(),
            "cameras": cams,
        }))
    })
    .await
}

async fn api_cameras(State(st): State<AppState>) -> Response {
    match fetch_cameras(&st).await {
        Ok(v) => Json(v).into_response(),
        Err(e) => {
            error!("cameras error: {e}");
            (StatusCode::BAD_GATEWAY, Json(json!({ "error": e }))).into_response()
        }
    }
}

async fn api_camera_image(State(st): State<AppState>, Path(id): Path<u64>) -> Response {
    let cams_val = match fetch_cameras(&st).await {
        Ok(v) => v,
        Err(e) => return (StatusCode::BAD_GATEWAY, e).into_response(),
    };
    let img_url = cams_val
        .get("cameras")
        .and_then(Value::as_array)
        .and_then(|arr| {
            arr.iter()
                .find(|c| c.get("id").and_then(Value::as_u64) == Some(id))
        })
        .and_then(|c| c.get("imgUrl").and_then(Value::as_str))
        .map(String::from);

    let Some(img_url) = img_url else {
        return (StatusCode::NOT_FOUND, "Camera not found").into_response();
    };

    let sep = if img_url.contains('?') { '&' } else { '?' };
    let ts = OffsetDateTime::now_utc().unix_timestamp_nanos() / 1_000_000;
    let url = format!("{img_url}{sep}_t={ts}");

    match st
        .http
        .get(&url)
        .header(header::USER_AGENT, UA)
        .header(header::REFERER, "https://mdotjboss.state.mi.us/")
        .send()
        .await
    {
        Ok(resp) if resp.status().is_success() => {
            let ct = resp
                .headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("image/jpeg")
                .to_string();
            match resp.bytes().await {
                Ok(bytes) => {
                    let mut hasher = DefaultHasher::new();
                    bytes.as_ref().hash(&mut hasher);
                    let frame_hash = hasher.finish();
                    let now_sec = OffsetDateTime::now_utc().unix_timestamp();

                    let (changed_at, checked_at) = {
                        let mut guard = st.cam_frames.write().await;
                        let entry = guard.entry(id).or_insert(CamFrameMeta {
                            hash: frame_hash,
                            changed_at: now_sec,
                            checked_at: now_sec,
                        });
                        if entry.hash != frame_hash {
                            entry.hash = frame_hash;
                            entry.changed_at = now_sec;
                        }
                        entry.checked_at = now_sec;
                        (entry.changed_at, entry.checked_at)
                    };

                    (
                        StatusCode::OK,
                        [
                            (
                                header::CONTENT_TYPE,
                                HeaderValue::from_str(&ct)
                                    .unwrap_or_else(|_| HeaderValue::from_static("image/jpeg")),
                            ),
                            (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
                            (
                                HeaderName::from_static("x-frame-changed-at"),
                                HeaderValue::from_str(&changed_at.to_string())
                                    .unwrap_or_else(|_| HeaderValue::from_static("0")),
                            ),
                            (
                                HeaderName::from_static("x-frame-checked-at"),
                                HeaderValue::from_str(&checked_at.to_string())
                                    .unwrap_or_else(|_| HeaderValue::from_static("0")),
                            ),
                        ],
                        bytes,
                    )
                        .into_response()
                }
                Err(e) => (StatusCode::BAD_GATEWAY, format!("read error: {e}")).into_response(),
            }
        }
        Ok(resp) => (
            StatusCode::BAD_GATEWAY,
            format!("upstream status {}", resp.status()),
        )
            .into_response(),
        Err(e) => (StatusCode::BAD_GATEWAY, format!("fetch error: {e}")).into_response(),
    }
}

async fn api_camera_freshness(State(st): State<AppState>) -> impl IntoResponse {
    let guard = st.cam_frames.read().await;
    let map: HashMap<String, CamFrameMeta> = guard
        .iter()
        .map(|(k, v)| (k.to_string(), v.clone()))
        .collect();
    Json(json!({
        "now": OffsetDateTime::now_utc().unix_timestamp(),
        "frames": map,
    }))
}

// ---------- Telemetry (NWS, Frost Quake, AQI/Smoke, Grand River, Aurora Kp) ----------
fn compute_frost_quake(hourly: Option<&Value>, current_temp_f: f64) -> Value {
    let Some(hourly) = hourly else {
        return json!({ "level": "Unknown", "score": 0, "summary": "No soil telemetry available." });
    };
    let temps: Vec<Option<f64>> = hourly
        .get("temperature_2m")
        .and_then(Value::as_array)
        .map(|a| a.iter().map(Value::as_f64).collect())
        .unwrap_or_default();
    if temps.is_empty() {
        return json!({ "level": "Unknown", "score": 0, "summary": "No soil telemetry available." });
    }
    let get_arr = |k: &str| -> Vec<Option<f64>> {
        hourly
            .get(k)
            .and_then(Value::as_array)
            .map(|a| a.iter().map(Value::as_f64).collect())
            .unwrap_or_default()
    };
    let soil0 = get_arr("soil_temperature_0cm");
    let soil6 = get_arr("soil_temperature_6cm");
    let moist = get_arr("soil_moisture_0_to_1cm");
    let precip = get_arr("precipitation");

    let now_idx = (temps.len() - 1).min(48);
    let start_36 = now_idx.saturating_sub(36);
    let recent_temps: Vec<f64> = temps[start_36..=now_idx]
        .iter()
        .filter_map(|v| *v)
        .collect();
    let start_48 = now_idx.saturating_sub(48);
    let recent_precip: f64 = precip
        .get(start_48..=now_idx)
        .unwrap_or(&[])
        .iter()
        .filter_map(|v| *v)
        .sum();

    let max_recent_f = recent_temps
        .iter()
        .copied()
        .reduce(f64::max)
        .unwrap_or(current_temp_f);
    let min_recent_f = recent_temps
        .iter()
        .copied()
        .reduce(f64::min)
        .unwrap_or(current_temp_f);
    let drop_f = (max_recent_f - current_temp_f).max(0.0);

    let cur_soil0 = soil0.get(now_idx).copied().flatten();
    let cur_soil6 = soil6.get(now_idx).copied().flatten();
    let cur_moist = moist.get(now_idx).copied().flatten();

    let mut score: u32 = 0;
    let mut factors: Vec<String> = Vec::new();

    if current_temp_f <= 15.0 {
        score += 35;
        factors.push(format!("Deep freeze ({:.0}°F)", current_temp_f));
    } else if current_temp_f <= 25.0 {
        score += 22;
        factors.push(format!("Hard freeze ({:.0}°F)", current_temp_f));
    } else if current_temp_f <= 32.0 {
        score += 10;
        factors.push(format!("At/below freezing ({:.0}°F)", current_temp_f));
    }

    if drop_f >= 20.0 {
        score += 30;
        factors.push(format!("Rapid {:.0}°F drop in 36h", drop_f));
    } else if drop_f >= 12.0 {
        score += 18;
        factors.push(format!("{:.0}°F cooldown in 36h", drop_f));
    } else if drop_f >= 6.0 {
        score += 8;
    }

    if let Some(m) = cur_moist {
        if m >= 0.30 {
            score += 25;
            factors.push(format!("Saturated topsoil ({}%)", (m * 100.0).round() as i32));
        } else if m >= 0.22 {
            score += 15;
            factors.push(format!("Damp topsoil ({}%)", (m * 100.0).round() as i32));
        } else if recent_precip >= 2.0 {
            score += 15;
            factors.push(format!("Recent moisture ({:.1}mm / 48h)", recent_precip));
        }
    } else if recent_precip >= 2.0 {
        score += 15;
        factors.push(format!("Recent moisture ({:.1}mm / 48h)", recent_precip));
    }

    if max_recent_f > 33.0 && current_temp_f < 28.0 {
        score += 15;
        factors.push("Crossed freeze-thaw threshold".into());
    }

    let score = score.min(100);
    let level = if score >= 70 {
        "High"
    } else if score >= 45 {
        "Elevated"
    } else if score >= 25 {
        "Moderate"
    } else {
        "Low"
    };

    let summary = if score >= 45 {
        "Conditions favor cryoseisms (frost quakes): saturated soil rapidly freezing can produce loud, house-shaking booms."
    } else {
        "Low probability of cryoseisms right now; booms are more likely aircraft, utility/transformer, or industrial."
    };

    json!({
        "level": level,
        "score": score,
        "dropF": round1(drop_f),
        "maxRecentF": round1(max_recent_f),
        "minRecentF": round1(min_recent_f),
        "soil0F": cur_soil0.map(round1),
        "soil6F": cur_soil6.map(round1),
        "soilMoisturePct": cur_moist.map(|m| (m * 100.0).round() as i32),
        "precip48hMm": round1(recent_precip),
        "factors": factors,
        "summary": summary,
    })
}

async fn fetch_telemetry(st: &AppState) -> Result<Value, String> {
    st.cached("telemetry", Duration::from_secs(120), || async {
            let om_wx_url = format!(
                "https://api.open-meteo.com/v1/forecast?latitude={GR_LAT}&longitude={GR_LON}&current=temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,wind_speed_10m,wind_direction_10m,wind_gusts_10m,pressure_msl,cloud_cover,weather_code&hourly=temperature_2m,pressure_msl,soil_temperature_0cm,soil_temperature_6cm,soil_moisture_0_to_1cm,precipitation&daily=sunrise,sunset,daylight_duration&past_days=2&forecast_days=1&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=America%2FDetroit"
            );
            let om_aqi_url = format!(
                "https://air-quality-api.open-meteo.com/v1/air-quality?latitude={GR_LAT}&longitude={GR_LON}&current=us_aqi,pm10,pm2_5,carbon_monoxide,nitrogen_dioxide,ozone"
            );

            let (nws_obs, nws_alerts, om_wx, om_aqi, usgs_river, noaa_kp, metar_res, ndbc_hln, ndbc_mkg) = tokio::join!(
                st.fetch_json("https://api.weather.gov/stations/KGRR/observations/latest"),
                st.fetch_json("https://api.weather.gov/alerts/active?zone=MIZ057"),
                st.fetch_json(&om_wx_url),
                st.fetch_json(&om_aqi_url),
                st.fetch_json("https://waterservices.usgs.gov/nwis/iv/?format=json&sites=04119000&parameterCd=00060,00065&siteStatus=all"),
                st.fetch_json("https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json"),
                st.fetch_json("https://aviationweather.gov/api/data/metar?ids=KGRR&format=json&hours=4"),
                st.fetch_text("https://www.ndbc.noaa.gov/data/realtime2/HLNM4.txt"),
                st.fetch_text("https://www.ndbc.noaa.gov/data/realtime2/MKGM4.txt"),
            );

            let p = nws_obs.as_ref().ok().and_then(|v| v.get("properties"));
            let om = om_wx.as_ref().ok();
            let om_cur = om.and_then(|v| v.get("current"));
            let c_to_f = |v: Option<f64>| v.map(|c| round1(c * 9.0 / 5.0 + 32.0));

            let temp_f = om_cur
                .and_then(|c| c.get("temperature_2m").and_then(Value::as_f64))
                .or_else(|| c_to_f(p.and_then(|x| x.pointer("/temperature/value").and_then(Value::as_f64))));
            let feels_like_f = om_cur
                .and_then(|c| c.get("apparent_temperature").and_then(Value::as_f64))
                .or_else(|| {
                    c_to_f(
                        p.and_then(|x| {
                            x.pointer("/windChill/value")
                                .and_then(Value::as_f64)
                                .or_else(|| x.pointer("/heatIndex/value").and_then(Value::as_f64))
                        }),
                    )
                });
            let visibility_mi = p
                .and_then(|x| x.pointer("/visibility/value").and_then(Value::as_f64))
                .map(|m| round1(m / 1609.34));
            let pressure_hpa = om_cur
                .and_then(|c| c.get("pressure_msl").and_then(Value::as_f64))
                .or_else(|| {
                    p.and_then(|x| x.pointer("/barometricPressure/value").and_then(Value::as_f64))
                        .map(|pa| round1(pa / 100.0))
                });
            let humidity_pct = om_cur
                .and_then(|c| c.get("relative_humidity_2m").and_then(Value::as_f64))
                .or_else(|| p.and_then(|x| x.pointer("/relativeHumidity/value").and_then(Value::as_f64)))
                .map(|h| h.round() as i32);
            let wind_mph = om_cur
                .and_then(|c| c.get("wind_speed_10m").and_then(Value::as_f64))
                .or_else(|| {
                    p.and_then(|x| x.pointer("/windSpeed/value").and_then(Value::as_f64))
                        .map(|kmh| round1(kmh * 0.621371))
                });

            let weather = json!({
                "station": "KGRR (Gerald R. Ford Intl)",
                "description": p.and_then(|x| x.get("textDescription").and_then(Value::as_str)).unwrap_or("Live Conditions"),
                "tempF": temp_f,
                "feelsLikeF": feels_like_f,
                "humidityPct": humidity_pct,
                "windMph": wind_mph,
                "windGustMph": om_cur.and_then(|c| c.get("wind_gusts_10m").and_then(Value::as_f64)),
                "windDirDeg": om_cur.and_then(|c| c.get("wind_direction_10m").and_then(Value::as_f64))
                    .or_else(|| p.and_then(|x| x.pointer("/windDirection/value").and_then(Value::as_f64))),
                "pressureHpa": pressure_hpa,
                "visibilityMi": visibility_mi,
                "cloudCoverPct": om_cur.and_then(|c| c.get("cloud_cover").and_then(Value::as_f64)),
                "weatherCode": om_cur.and_then(|c| c.get("weather_code").and_then(Value::as_i64)),
                "precipMm": om_cur.and_then(|c| c.get("precipitation").and_then(Value::as_f64)),
                "observedAt": p.and_then(|x| x.get("timestamp").and_then(Value::as_str)).map(String::from).unwrap_or_else(now_iso),
            });

            let metar = metar_res.as_ref().ok().and_then(parse_metar);
            let lake_michigan = build_lake_michigan(
                ndbc_hln.as_deref().ok(),
                ndbc_mkg.as_deref().ok(),
                temp_f,
                weather.get("windDirDeg").and_then(Value::as_f64),
            );

            // Daily sunrise/sunset (past_days=2 => index 2 is today!)
            let daily = om.and_then(|v| v.get("daily"));
            let today_idx = daily
                .and_then(|d| d.get("sunrise").and_then(Value::as_array))
                .map(|a| a.len().saturating_sub(1))
                .unwrap_or(0);
            let sunrise = daily
                .and_then(|d| d.get("sunrise").and_then(Value::as_array))
                .and_then(|a| a.get(today_idx))
                .and_then(Value::as_str);
            let sunset = daily
                .and_then(|d| d.get("sunset").and_then(Value::as_array))
                .and_then(|a| a.get(today_idx))
                .and_then(Value::as_str);
            let daylight_secs = daily
                .and_then(|d| d.get("daylight_duration").and_then(Value::as_array))
                .and_then(|a| a.get(today_idx))
                .and_then(Value::as_f64);
            let astronomy = compute_astronomy(OffsetDateTime::now_utc(), sunrise, sunset, daylight_secs);

            // 24h hourly series for instant sparklines (slice ending at hour 48 = now)
            let extract_24h = |key: &str| -> Vec<f64> {
                om.and_then(|v| v.pointer(&format!("/hourly/{key}")))
                    .and_then(Value::as_array)
                    .map(|arr| {
                        let end = arr.len().min(49);
                        let start = end.saturating_sub(24);
                        arr[start..end].iter().filter_map(Value::as_f64).collect()
                    })
                    .unwrap_or_default()
            };
            let sparklines = json!({
                "temp24h": extract_24h("temperature_2m"),
                "pressure24h": extract_24h("pressure_msl"),
            });

            let frost_quake = compute_frost_quake(om.and_then(|v| v.get("hourly")), temp_f.unwrap_or(32.0));

            let alerts: Vec<Value> = nws_alerts
                .as_ref()
                .ok()
                .and_then(|v| v.get("features").and_then(Value::as_array))
                .map(|arr| {
                    arr.iter()
                        .map(|f| {
                            let props = f.get("properties");
                            json!({
                                "id": f.get("id"),
                                "event": props.and_then(|p| p.get("event")),
                                "severity": props.and_then(|p| p.get("severity")),
                                "headline": props.and_then(|p| p.get("headline")),
                                "description": props.and_then(|p| p.get("description").and_then(Value::as_str)).unwrap_or("").chars().take(400).collect::<String>(),
                                "expires": props.and_then(|p| p.get("expires")),
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();

            let air_quality = om_aqi
                .as_ref()
                .ok()
                .and_then(|v| v.get("current"))
                .map(|cur| {
                    let pm25 = cur.get("pm2_5").and_then(Value::as_f64);
                    let co = cur.get("carbon_monoxide").and_then(Value::as_f64);
                    let smoke_flag = pm25.unwrap_or(0.0) >= 35.0 || co.unwrap_or(0.0) >= 600.0;
                    json!({
                        "usAqi": cur.get("us_aqi"),
                        "pm25": pm25,
                        "pm10": cur.get("pm10"),
                        "co": co,
                        "no2": cur.get("nitrogen_dioxide"),
                        "ozone": cur.get("ozone"),
                        "smokeFlag": smoke_flag,
                    })
                });

            let river = usgs_river.as_ref().ok().map(|v| {
                let mut gage_ft: Option<f64> = None;
                let mut flow_cfs: Option<f64> = None;
                let mut obs_time: Option<String> = None;
                if let Some(ts) = v.pointer("/value/timeSeries").and_then(Value::as_array) {
                    for s in ts {
                        let code = s.pointer("/variable/variableCode/0/value").and_then(Value::as_str);
                        let latest = s.pointer("/values/0/value/0");
                        let val = latest
                            .and_then(|l| l.get("value").and_then(Value::as_str))
                            .and_then(|s| s.parse::<f64>().ok());
                        if let Some(num) = val
                            && num > -999.0
                        {
                            let dt = latest.and_then(|l| l.get("dateTime").and_then(Value::as_str)).map(String::from);
                            if code == Some("00065") {
                                gage_ft = Some(num);
                                obs_time = dt;
                            } else if code == Some("00060") {
                                flow_cfs = Some(num);
                                if obs_time.is_none() {
                                    obs_time = dt;
                                }
                            }
                        }
                    }
                }
                json!({
                    "site": "Grand River at Grand Rapids (04119000)",
                    "gageFt": gage_ft,
                    "flowCfs": flow_cfs,
                    "floodStageFt": 18,
                    "observedAt": obs_time,
                })
            });

            let space_weather = noaa_kp
                .as_ref()
                .ok()
                .and_then(Value::as_array)
                .and_then(|arr| arr.iter().rev().find(|r| r.is_object()))
                .map(|latest| {
                    let kp = latest
                        .get("Kp")
                        .or_else(|| latest.get("kp"))
                        .and_then(|v| v.as_f64().or_else(|| v.as_str().and_then(|s| s.parse().ok())))
                        .unwrap_or(0.0);
                    let aurora_mi = if kp >= 6.0 {
                        "Likely Visible in GR"
                    } else if kp >= 5.0 {
                        "Possible on Horizon (G1)"
                    } else if kp >= 4.0 {
                        "Active (Northern MI)"
                    } else {
                        "Quiet"
                    };
                    json!({
                        "kp": kp,
                        "auroraMI": aurora_mi,
                        "timeTag": latest.get("time_tag"),
                    })
                });

            Ok(json!({
                "updatedAt": now_iso(),
                "weather": weather,
                "metar": metar,
                "lakeMichigan": lake_michigan,
                "astronomy": astronomy,
                "sparklines": sparklines,
                "frostQuake": frost_quake,
                "alerts": alerts,
                "airQuality": air_quality,
                "river": river,
                "spaceWeather": space_weather,
            }))
        })
        .await
}

async fn api_telemetry(State(st): State<AppState>) -> Response {
    match fetch_telemetry(&st).await {
        Ok(v) => Json(v).into_response(),
        Err(e) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": e }))).into_response(),
    }
}

// ---------- Airspace (ADSB.lol) ----------
async fn fetch_airspace(st: &AppState) -> Result<Value, String> {
    st.cached("airspace", Duration::from_secs(10), || async {
            let local_url = format!("https://api.adsb.lol/v2/lat/{GR_LAT}/lon/{GR_LON}/dist/40");
            let (local_res, mil_res) = tokio::join!(
                st.fetch_json(&local_url),
                st.fetch_json("https://api.adsb.lol/v2/mil"),
            );

            let mut mil_hexes: HashSet<String> = HashSet::new();
            let mut nearby_mil: Vec<Value> = Vec::new();
            if let Ok(mil_val) = mil_res
                && let Some(arr) = mil_val.get("ac").and_then(Value::as_array)
            {
                for a in arr {
                    if let Some(h) = a.get("hex").and_then(Value::as_str) {
                        mil_hexes.insert(h.to_ascii_lowercase());
                    }
                    if let (Some(lat), Some(lon)) = (
                        a.get("lat").and_then(Value::as_f64),
                        a.get("lon").and_then(Value::as_f64),
                    ) {
                        let dist = haversine_miles(GR_LAT, GR_LON, lat, lon);
                        if dist <= 150.0 {
                            let flight = a
                                .get("flight")
                                .and_then(Value::as_str)
                                .or_else(|| a.get("r").and_then(Value::as_str))
                                .or_else(|| a.get("hex").and_then(Value::as_str))
                                .unwrap_or("MIL")
                                .trim()
                                .to_string();
                            nearby_mil.push(json!({
                                "hex": a.get("hex"),
                                "flight": flight,
                                "type": a.get("t").and_then(Value::as_str).unwrap_or("MIL"),
                                "desc": a.get("desc").and_then(Value::as_str).unwrap_or(""),
                                "altFt": a.get("alt_baro").and_then(Value::as_i64),
                                "speedKt": a.get("gs").and_then(Value::as_f64).map(|s| s.round() as i64),
                                "distMi": round1(dist),
                                "lat": lat,
                                "lon": lon,
                                "track": a.get("track").and_then(Value::as_f64).unwrap_or(0.0),
                            }));
                        }
                    }
                }
            }
            nearby_mil.sort_by(|a, b| {
                a.get("distMi")
                    .and_then(Value::as_f64)
                    .unwrap_or(999.0)
                    .total_cmp(&b.get("distMi").and_then(Value::as_f64).unwrap_or(999.0))
            });
            nearby_mil.truncate(8);

            let heli_re = Regex::new(r"(?i)H60|EC35|EC45|B407|B429|B06|R44|R66|S76|AW13|AS50").unwrap();
            let mut aircraft: Vec<Value> = Vec::new();
            let mut low_flyers = 0usize;
            let mut helicopters = 0usize;
            let mut mil_local = 0usize;
            let mut emergencies = 0usize;

            if let Ok(local_val) = local_res
                && let Some(arr) = local_val.get("ac").and_then(Value::as_array)
            {
                for a in arr {
                    let (Some(lat), Some(lon)) = (
                        a.get("lat").and_then(Value::as_f64),
                        a.get("lon").and_then(Value::as_f64),
                    ) else {
                        continue;
                    };
                    let hex = a.get("hex").and_then(Value::as_str).unwrap_or("");
                    let alt_ft = a
                        .get("alt_baro")
                        .and_then(|v| v.as_i64().or_else(|| if v.as_str() == Some("ground") { Some(0) } else { None }));
                    let speed_kt = a.get("gs").and_then(Value::as_f64).map(|s| s.round() as i64);
                    let db_flags = a.get("dbFlags").and_then(Value::as_u64).unwrap_or(0);
                    let is_mil = (db_flags & 1) != 0 || mil_hexes.contains(&hex.to_ascii_lowercase());
                    let ac_type = a.get("t").and_then(Value::as_str).unwrap_or("");
                    let is_heli = a.get("category").and_then(Value::as_str) == Some("A7") || heli_re.is_match(ac_type);
                    let squawk = a.get("squawk").and_then(Value::as_str).unwrap_or("");
                    let is_emergency = matches!(squawk, "7700" | "7600" | "7500");
                    let is_low = alt_ft.is_some_and(|alt| alt > 0 && alt <= 4500);
                    let is_fast = speed_kt.is_some_and(|s| s >= 450);

                    if is_low { low_flyers += 1; }
                    if is_heli { helicopters += 1; }
                    if is_mil { mil_local += 1; }
                    if is_emergency { emergencies += 1; }

                    let flight = a
                        .get("flight")
                        .and_then(Value::as_str)
                        .or_else(|| a.get("r").and_then(Value::as_str))
                        .unwrap_or(hex)
                        .trim()
                        .to_string();

                    aircraft.push(json!({
                        "hex": hex,
                        "flight": if flight.is_empty() { "UNKNOWN".to_string() } else { flight },
                        "reg": a.get("r").and_then(Value::as_str).unwrap_or(""),
                        "type": ac_type,
                        "desc": a.get("desc").and_then(Value::as_str).unwrap_or(""),
                        "altFt": alt_ft,
                        "speedKt": speed_kt,
                        "track": a.get("track").and_then(Value::as_f64).unwrap_or(0.0),
                        "squawk": squawk,
                        "lat": lat,
                        "lon": lon,
                        "distMi": round1(haversine_miles(GR_LAT, GR_LON, lat, lon)),
                        "isMil": is_mil,
                        "isHeli": is_heli,
                        "isEmergency": is_emergency,
                        "isLow": is_low,
                        "isFast": is_fast,
                    }));
                }
            }

            aircraft.sort_by(|a, b| {
                a.get("distMi")
                    .and_then(Value::as_f64)
                    .unwrap_or(999.0)
                    .total_cmp(&b.get("distMi").and_then(Value::as_f64).unwrap_or(999.0))
            });

            Ok(json!({
                "updatedAt": now_iso(),
                "count": aircraft.len(),
                "lowFlyers": low_flyers,
                "helicopters": helicopters,
                "militaryLocal": mil_local,
                "emergencies": emergencies,
                "aircraft": aircraft,
                "nearbyMil": nearby_mil,
            }))
        })
        .await
}

async fn api_airspace(State(st): State<AppState>) -> Response {
    match fetch_airspace(&st).await {
        Ok(v) => Json(v).into_response(),
        Err(e) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": e }))).into_response(),
    }
}

// ---------- Seismic (USGS) ----------
async fn fetch_seismic(st: &AppState) -> Result<Value, String> {
    st.cached("seismic", Duration::from_secs(120), || async {
            let start = OffsetDateTime::now_utc() - time::Duration::days(30);
            let start_date = format!("{:04}-{:02}-{:02}", start.year(), start.month() as u8, start.day());
            let reg_url = format!(
                "https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&latitude={GR_LAT}&longitude={GR_LON}&maxradiuskm=450&starttime={start_date}&orderby=time&limit=20"
            );
            let wide_url = format!(
                "https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&latitude={GR_LAT}&longitude={GR_LON}&maxradiuskm=1200&minmagnitude=2.0&starttime={start_date}&orderby=time&limit=10"
            );
            let (reg_res, wide_res) = tokio::join!(st.fetch_json(&reg_url), st.fetch_json(&wide_url));

            let map_quake = |f: &Value| -> Option<Value> {
                let coords = f.pointer("/geometry/coordinates").and_then(Value::as_array)?;
                let lon = coords.first().and_then(Value::as_f64).unwrap_or(0.0);
                let lat = coords.get(1).and_then(Value::as_f64).unwrap_or(0.0);
                let depth_km = round1(coords.get(2).and_then(Value::as_f64).unwrap_or(0.0));
                let props = f.get("properties")?;
                Some(json!({
                    "id": f.get("id").and_then(Value::as_str).unwrap_or(""),
                    "mag": props.get("mag"),
                    "place": props.get("place").and_then(Value::as_str).unwrap_or("Unknown"),
                    "time": props.get("time").and_then(Value::as_i64).unwrap_or(0),
                    "type": props.get("type").and_then(Value::as_str).unwrap_or("earthquake"),
                    "url": props.get("url").and_then(Value::as_str).unwrap_or(""),
                    "felt": props.get("felt").and_then(Value::as_i64).unwrap_or(0),
                    "lat": lat,
                    "lon": lon,
                    "depthKm": depth_km,
                    "distMi": haversine_miles(GR_LAT, GR_LON, lat, lon).round() as i64,
                }))
            };

            let regional: Vec<Value> = reg_res
                .ok()
                .and_then(|v| v.get("features").and_then(Value::as_array).cloned())
                .unwrap_or_default()
                .iter()
                .filter_map(map_quake)
                .collect();
            let wider: Vec<Value> = wide_res
                .ok()
                .and_then(|v| v.get("features").and_then(Value::as_array).cloned())
                .unwrap_or_default()
                .iter()
                .filter_map(map_quake)
                .collect();

            let now_ms = OffsetDateTime::now_utc().unix_timestamp() * 1000;
            let local_24h = regional
                .iter()
                .filter(|q| now_ms - q.get("time").and_then(Value::as_i64).unwrap_or(0) < 86_400_000)
                .count();
            let reg_count = regional.len();

            let mut seen: HashSet<String> = HashSet::new();
            let mut events: Vec<Value> = Vec::new();
            for q in regional.into_iter().chain(wider.into_iter()) {
                let id = q.get("id").and_then(Value::as_str).unwrap_or("").to_string();
                if seen.insert(id) {
                    events.push(q);
                }
            }
            events.sort_by(|a, b| {
                b.get("time")
                    .and_then(Value::as_i64)
                    .unwrap_or(0)
                    .cmp(&a.get("time").and_then(Value::as_i64).unwrap_or(0))
            });
            events.truncate(15);

            Ok(json!({
                "updatedAt": now_iso(),
                "local24hCount": local_24h,
                "regionalCount30d": reg_count,
                "events": events,
            }))
        })
        .await
}

async fn api_seismic(State(st): State<AppState>) -> Response {
    match fetch_seismic(&st).await {
        Ok(v) => Json(v).into_response(),
        Err(e) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": e }))).into_response(),
    }
}

// ---------- 30-Day Diary & Feedback ----------
async fn api_record_event(
    State(st): State<AppState>,
    Json(ev): Json<HabitEventIn>,
) -> Response {
    match st.diary.record_event(&ev) {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
    }
}

async fn api_record_feedback(
    State(st): State<AppState>,
    Json(fb): Json<FeedbackIn>,
) -> Response {
    match st.diary.record_feedback(&fb) {
        Ok(id) => (
            StatusCode::CREATED,
            Json(json!({ "id": id, "status": "saved" })),
        )
            .into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
    }
}

async fn api_diary(State(st): State<AppState>) -> Response {
    match st.diary.summary() {
        Ok(v) => Json(v).into_response(),
        Err(e) => {
            error!("diary summary error: {e}");
            (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response()
        }
    }
}

async fn run_telemetry_diary_loop(st: AppState) {
    tokio::time::sleep(Duration::from_secs(8)).await;
    let mut ticker = tokio::time::interval(Duration::from_secs(900));
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        ticker.tick().await;
        let (tel_res, air_res, seis_res) = tokio::join!(
            fetch_telemetry(&st),
            fetch_airspace(&st),
            fetch_seismic(&st),
        );

        let tel = tel_res.ok();
        let air = air_res.ok();
        let seis = seis_res.ok();

        let snap = TelemetrySnapshot {
            ts: OffsetDateTime::now_utc().unix_timestamp(),
            temp_f: tel
                .as_ref()
                .and_then(|v| v.pointer("/weather/tempF").and_then(Value::as_f64)),
            pressure_hpa: tel
                .as_ref()
                .and_then(|v| v.pointer("/weather/pressureHpa").and_then(Value::as_f64)),
            frost_score: tel
                .as_ref()
                .and_then(|v| v.pointer("/frostQuake/score").and_then(Value::as_i64)),
            frost_level: tel
                .as_ref()
                .and_then(|v| v.pointer("/frostQuake/level").and_then(Value::as_str))
                .unwrap_or("")
                .to_string(),
            aqi: tel
                .as_ref()
                .and_then(|v| v.pointer("/airQuality/usAqi").and_then(Value::as_i64)),
            pm25: tel
                .as_ref()
                .and_then(|v| v.pointer("/airQuality/pm25").and_then(Value::as_f64)),
            river_ft: tel
                .as_ref()
                .and_then(|v| v.pointer("/river/gageFt").and_then(Value::as_f64)),
            kp: tel
                .as_ref()
                .and_then(|v| v.pointer("/spaceWeather/kp").and_then(Value::as_f64)),
            ac_count: air
                .as_ref()
                .and_then(|v| v.get("count").and_then(Value::as_i64)),
            low_flyers: air
                .as_ref()
                .and_then(|v| v.get("lowFlyers").and_then(Value::as_i64)),
            local_quakes: seis
                .as_ref()
                .and_then(|v| v.get("local24hCount").and_then(Value::as_i64)),
        };

        if let Err(e) = st.diary.record_telemetry_snapshot(&snap) {
            warn!("failed to record telemetry snapshot: {e}");
        }
        match st.diary.prune_older_than_30d() {
            Ok((ev, tel_del)) if ev > 0 || tel_del > 0 => {
                info!("pruned expired 30d diary rows: events={ev}, telemetry={tel_del}");
            }
            Err(e) => warn!("failed to prune 30d diary: {e}"),
            _ => {}
        }
    }
}

// ---------- Consumers Energy Outages (Kent County) ----------
async fn api_outages(State(st): State<AppState>) -> Response {
    let res = st
        .cached("outages", Duration::from_secs(90), || async {
            let county_url = "https://www.consumersenergy.com/arcgispublic/rest/services/CEOutageMap/MapServer/3/query?where=COUNTY_NAME%3D%27KENT%27&outFields=COUNTY_NAME,CUSTOMER_COUNT,OUTAGE_COUNT,PCT_CUSTOMERS_OUT,CRITICAL_COUNT,PRIORITY_COUNT&returnGeometry=false&f=json";
            let jobs_url = "https://www.consumersenergy.com/arcgispublic/rest/services/CEOutageMap/MapServer/5/query?where=1%3D1&geometry=-85.95,42.75,-85.30,43.22&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects&outFields=JOB_ID,CUSTOMER_COUNT,CAUSE_DESC,OUTAGE_TIME,EST_TIME_RESTORATION,CREW_ASSIGNED&outSR=4326&f=json";
            let (county_res, jobs_res) =
                tokio::join!(st.fetch_json(county_url), st.fetch_json(jobs_url));
            Ok(parse_consumers_outages(
                county_res.as_ref().ok(),
                jobs_res.as_ref().ok(),
                now_iso(),
            ))
        })
        .await;

    match res {
        Ok(v) => Json(v).into_response(),
        Err(e) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": e }))).into_response(),
    }
}

// ---------- The Rapid Live Bus Fleet ----------
async fn api_transit(State(st): State<AppState>) -> Response {
    let res = st
        .cached("transit", Duration::from_secs(15), || async {
            let raw = st
                .fetch_json("https://connect.ridetherapid.org/InfoPoint/rest/Routes/GetVisibleRoutes")
                .await?;
            Ok(parse_rapid_transit(&raw, now_iso()))
        })
        .await;

    match res {
        Ok(v) => Json(v).into_response(),
        Err(e) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": e }))).into_response(),
    }
}

// ---------- Radar (RainViewer) ----------
async fn api_radar(State(st): State<AppState>) -> Response {
    let res = st
        .cached("radar", Duration::from_secs(120), || async {
            let data = st
                .fetch_json("https://api.rainviewer.com/public/weather-maps.json")
                .await?;
            let host = data
                .get("host")
                .and_then(Value::as_str)
                .unwrap_or("https://tilecache.rainviewer.com");
            let past = data
                .pointer("/radar/past")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let nowcast = data
                .pointer("/radar/nowcast")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();

            let mut frames: Vec<Value> = Vec::new();
            for f in past.iter().rev().take(6).rev().chain(nowcast.iter().take(3)) {
                frames.push(json!({
                    "time": f.get("time"),
                    "path": f.get("path"),
                }));
            }
            Ok(json!({ "host": host, "frames": frames }))
        })
        .await;

    match res {
        Ok(v) => Json(v).into_response(),
        Err(e) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": e }))).into_response(),
    }
}

// ---------- Local News RSS ----------
fn decode_xml(st: &AppState, raw: &str) -> String {
    let s = st.re_cdata.replace_all(raw, "$1");
    let s = st.re_tags.replace_all(&s, "");
    s.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&#039;", "'")
        .replace("&apos;", "'")
        .replace("&#8217;", "’")
        .replace("&#8216;", "‘")
        .replace("&#8220;", "“")
        .replace("&#8221;", "”")
        .replace("&#8211;", "–")
        .replace("&#8212;", "—")
        .trim()
        .to_string()
}

fn parse_rss(st: &AppState, xml: &str, source: &str) -> Vec<Value> {
    let mut items = Vec::new();
    for cap in st.re_item.captures_iter(xml).take(14) {
        let block = cap.get(1).map(|m| m.as_str()).unwrap_or("");
        let title = st
            .re_title
            .captures(block)
            .and_then(|c| c.get(1))
            .map(|m| decode_xml(st, m.as_str()))
            .unwrap_or_default();
        let link = st
            .re_link
            .captures(block)
            .and_then(|c| c.get(1))
            .map(|m| decode_xml(st, m.as_str()))
            .unwrap_or_default();
        if title.is_empty() || link.is_empty() {
            continue;
        }
        let pub_date = st
            .re_pubdate
            .captures(block)
            .and_then(|c| c.get(1))
            .map(|m| decode_xml(st, m.as_str()))
            .unwrap_or_default();
        let desc: String = st
            .re_desc
            .captures(block)
            .and_then(|c| c.get(1))
            .map(|m| decode_xml(st, m.as_str()))
            .unwrap_or_default()
            .chars()
            .take(180)
            .collect();
        let ts = OffsetDateTime::parse(&pub_date, &Rfc2822)
            .map(|dt| dt.unix_timestamp() * 1000)
            .unwrap_or(0);
        let is_incident = st.re_incident.is_match(&title) || st.re_incident.is_match(&desc);
        items.push(json!({
            "source": source,
            "title": title,
            "link": link,
            "pubDate": pub_date,
            "ts": ts,
            "desc": desc,
            "isIncident": is_incident,
        }));
    }
    items
}

async fn api_news(State(st): State<AppState>) -> Response {
    let res = st
        .cached("news", Duration::from_secs(120), || async {
            let (wood, fox, mlive) = tokio::join!(
                st.fetch_text("https://www.woodtv.com/feed/"),
                st.fetch_text("https://www.fox17online.com/news/local-news/grand-rapids.rss"),
                st.fetch_text("https://www.mlive.com/arc/outboundfeeds/rss/category/news/grand-rapids/"),
            );

            let mut items = Vec::new();
            if let Ok(x) = wood { items.extend(parse_rss(&st, &x, "WOOD TV8")); }
            if let Ok(x) = fox { items.extend(parse_rss(&st, &x, "FOX 17")); }
            if let Ok(x) = mlive { items.extend(parse_rss(&st, &x, "MLive GR")); }

            items.sort_by(|a, b| {
                b.get("ts")
                    .and_then(Value::as_i64)
                    .unwrap_or(0)
                    .cmp(&a.get("ts").and_then(Value::as_i64).unwrap_or(0))
            });
            let incident_count = items
                .iter()
                .filter(|i| i.get("isIncident").and_then(Value::as_bool).unwrap_or(false))
                .count();
            items.truncate(30);

            Ok(json!({
                "updatedAt": now_iso(),
                "incidentCount": incident_count,
                "items": items,
            }))
        })
        .await;

    match res {
        Ok(v) => Json(v).into_response(),
        Err(e) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": e }))).into_response(),
    }
}

fn run_self_test(static_dir: &std::path::Path) -> i32 {
    let d = haversine_miles(42.9634, -85.6681, 42.8808, -85.5228);
    if !(8.5..=10.5).contains(&d) {
        eprintln!("self-test failed: unexpected haversine distance {d}");
        return 1;
    }
    let mut temps = vec![38.0; 30];
    temps.extend(vec![14.0; 20]);
    let hourly = json!({
        "temperature_2m": temps,
        "soil_temperature_0cm": vec![28.0; 50],
        "soil_temperature_6cm": vec![30.0; 50],
        "soil_moisture_0_to_1cm": vec![0.34; 50],
        "precipitation": vec![0.2; 50],
    });
    let fq = compute_frost_quake(Some(&hourly), 14.0);
    if fq["level"] != "High" {
        eprintln!("self-test failed: frost quake model returned {fq}");
        return 1;
    }
    if !static_dir.join("index.html").is_file() {
        eprintln!("self-test failed: missing {}", static_dir.join("index.html").display());
        return 1;
    }
    let diary = match DiaryStore::open_in_memory() {
        Ok(d) => d,
        Err(e) => {
            eprintln!("self-test failed: diary init: {e}");
            return 1;
        }
    };
    if let Err(e) = diary.record_event(&HabitEventIn {
        kind: "boom_check".into(),
        target: "self_test".into(),
        detail: "".into(),
    }) {
        eprintln!("self-test failed: record_event: {e}");
        return 1;
    }
    if let Err(e) = diary.record_feedback(&FeedbackIn {
        category: "General".into(),
        message: "Self-test feedback entry".into(),
        neighborhood: "Downtown".into(),
        context: "self_test".into(),
    }) {
        eprintln!("self-test failed: record_feedback: {e}");
        return 1;
    }
    match diary.summary() {
        Ok(s) if s["habits"]["totalEvents"] == 1 && s["feedback"]["total"] == 1 => {}
        other => {
            eprintln!("self-test failed: unexpected diary summary {other:?}");
            return 1;
        }
    }
    println!("gr-observatory self-test passed");
    0
}

#[tokio::main]
async fn main() {
    let port: u16 = env::var("PORT")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(4190);

    let static_dir = PathBuf::from(env::var("STATIC_DIR").unwrap_or_else(|_| "public".into()));
    let data_dir = PathBuf::from(env::var("DATA_DIR").unwrap_or_else(|_| "data".into()));

    if env::args().any(|a| a == "--self-test") {
        std::process::exit(run_self_test(&static_dir));
    }

    if env::args().any(|a| a == "--healthcheck") {
        std::process::exit(run_healthcheck(port).await);
    }

    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "gr_observatory=info".into()),
        )
        .init();

    let host = env::var("HOST").unwrap_or_else(|_| "0.0.0.0".into());

    let diary = DiaryStore::open_dir(&data_dir).expect("failed to initialize 30-day diary SQLite DB");
    let state = AppState::new(diary);
    tokio::spawn(run_telemetry_diary_loop(state.clone()));

    let static_service = ServeDir::new(&static_dir)
        .not_found_service(ServeFile::new(static_dir.join("index.html")));

    let app = Router::new()
        .route("/api/health", get(api_health))
        .route("/api/cameras", get(api_cameras))
        .route("/api/camera-image/{id}", get(api_camera_image))
        .route("/api/camera-freshness", get(api_camera_freshness))
        .route("/api/telemetry", get(api_telemetry))
        .route("/api/airspace", get(api_airspace))
        .route("/api/seismic", get(api_seismic))
        .route("/api/outages", get(api_outages))
        .route("/api/transit", get(api_transit))
        .route("/api/radar", get(api_radar))
        .route("/api/news", get(api_news))
        .route("/api/event", post(api_record_event))
        .route("/api/feedback", post(api_record_feedback))
        .route("/api/diary", get(api_diary))
        .fallback_service(static_service)
        .with_state(state)
        .layer(CompressionLayer::new())
        .layer(SetResponseHeaderLayer::overriding(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            header::X_FRAME_OPTIONS,
            HeaderValue::from_static("SAMEORIGIN"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            header::REFERRER_POLICY,
            HeaderValue::from_static("strict-origin-when-cross-origin"),
        ));

    let addr: SocketAddr = format!("{host}:{port}").parse().expect("invalid HOST/PORT");
    info!(
        "Grand Rapids Observatory (Rust v{}) listening on http://{} (static={}, data={})",
        env!("CARGO_PKG_VERSION"),
        addr,
        static_dir.display(),
        data_dir.display()
    );

    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("failed to bind TCP listener");

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .expect("server error");
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            sig.recv().await;
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
    info!("shutdown signal received, draining connections");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn haversine_gr_to_airport() {
        let d = haversine_miles(42.9634, -85.6681, 42.8808, -85.5228);
        assert!(d > 8.5 && d < 10.5, "expected ~9.3 mi, got {d}");
    }

    #[test]
    fn frost_quake_risk_scores_high_on_flash_freeze() {
        let mut temps = vec![38.0; 30];
        temps.extend(vec![14.0; 20]);
        let hourly = json!({
            "temperature_2m": temps,
            "soil_temperature_0cm": vec![28.0; 50],
            "soil_temperature_6cm": vec![30.0; 50],
            "soil_moisture_0_to_1cm": vec![0.34; 50],
            "precipitation": vec![0.2; 50],
        });
        let res = compute_frost_quake(Some(&hourly), 14.0);
        assert_eq!(res["level"], "High");
        assert!(res["score"].as_u64().unwrap() >= 80);
    }

    #[test]
    fn rss_parses_incident_keywords() {
        let st = AppState::new(DiaryStore::open_in_memory().unwrap());
        let xml = r#"<rss><channel><item><title>Three loud booms shake Grand Rapids homes</title><link>https://example.com/1</link><pubDate>Thu, 31 Dec 2026 13:00:00 GMT</pubDate><description>Residents report frost quake.</description></item></channel></rss>"#;
        let items = parse_rss(&st, xml, "TEST");
        assert_eq!(items.len(), 1);
        assert_eq!(items[0]["isIncident"], true);
    }
}
