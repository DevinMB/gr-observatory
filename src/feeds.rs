use serde_json::{Value, json};
use time::{Date, Month, OffsetDateTime, PrimitiveDateTime, Time, format_description::well_known::Rfc3339};

const GR_LAT: f64 = 42.9634;
const GR_LON: f64 = -85.6681;

fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

// ---------- Astronomy (Sun Elevation/Azimuth + Moon Phase for Grand Rapids) ----------
pub fn compute_astronomy(
    now_utc: OffsetDateTime,
    sunrise: Option<&str>,
    sunset: Option<&str>,
    daylight_secs: Option<f64>,
) -> Value {
    let unix_secs = now_utc.unix_timestamp() as f64;
    // Julian Date
    let jd = unix_secs / 86400.0 + 2440587.5;
    let n = jd - 2451545.0;

    // Mean longitude & mean anomaly of Sun (degrees)
    let l_deg = (280.460 + 0.9856474 * n).rem_euclid(360.0);
    let g_rad = (357.528 + 0.9856003 * n).rem_euclid(360.0).to_radians();
    let lambda_rad = (l_deg + 1.915 * g_rad.sin() + 0.020 * (2.0 * g_rad).sin()).to_radians();
    let eps_rad = (23.439 - 0.0000004 * n).to_radians();

    let sin_dec = eps_rad.sin() * lambda_rad.sin();
    let dec = sin_dec.asin();
    let ra_rad = (eps_rad.cos() * lambda_rad.sin()).atan2(lambda_rad.cos());

    // Greenwich Mean Sidereal Time (degrees)
    let gmst_deg = (280.46061837 + 360.98564736629 * n).rem_euclid(360.0);
    let lst_rad = (gmst_deg + GR_LON).rem_euclid(360.0).to_radians();
    let ha = lst_rad - ra_rad;

    let lat_rad = GR_LAT.to_radians();
    let sin_alt = lat_rad.sin() * dec.sin() + lat_rad.cos() * dec.cos() * ha.cos();
    let elev_deg = sin_alt.clamp(-1.0, 1.0).asin().to_degrees();

    let cos_az = (dec.sin() - lat_rad.sin() * sin_alt) / (lat_rad.cos() * elev_deg.to_radians().cos().max(1e-6));
    let mut az_deg = cos_az.clamp(-1.0, 1.0).acos().to_degrees();
    if ha.sin() > 0.0 {
        az_deg = 360.0 - az_deg;
    }

    let sky_phase = if elev_deg >= 6.0 {
        "Daylight"
    } else if elev_deg >= -0.8 {
        "Golden Hour"
    } else if elev_deg >= -6.0 {
        "Civil Twilight"
    } else if elev_deg >= -12.0 {
        "Nautical Twilight"
    } else if elev_deg >= -18.0 {
        "Astronomical Twilight"
    } else {
        "Night"
    };

    // Moon phase (synodic period 29.53058867 days from known New Moon JD 2451550.1)
    let synodic = 29.53058867;
    let age_days = (jd - 2451550.1).rem_euclid(synodic);
    let phase_frac = age_days / synodic;
    let illum_pct = ((1.0 - (phase_frac * std::f64::consts::TAU).cos()) * 50.0).round() as i64;

    let moon_name = if !(0.03..0.97).contains(&phase_frac) {
        "New Moon"
    } else if phase_frac < 0.22 {
        "Waxing Crescent"
    } else if phase_frac < 0.28 {
        "First Quarter"
    } else if phase_frac < 0.47 {
        "Waxing Gibbous"
    } else if phase_frac < 0.53 {
        "Full Moon"
    } else if phase_frac < 0.72 {
        "Waning Gibbous"
    } else if phase_frac < 0.78 {
        "Last Quarter"
    } else {
        "Waning Crescent"
    };

    json!({
        "solarElevationDeg": round1(elev_deg),
        "solarAzimuthDeg": round1(az_deg),
        "skyPhase": sky_phase,
        "sunrise": sunrise,
        "sunset": sunset,
        "daylightHrs": daylight_secs.map(|s| round2(s / 3600.0)),
        "moonPhaseName": moon_name,
        "moonIllumPct": illum_pct,
        "moonPhaseFrac": round2(phase_frac),
        "moonAgeDays": round1(age_days),
    })
}

// ---------- KGRR Aviation METAR ----------
pub fn parse_metar(raw_json: &Value) -> Option<Value> {
    let first = raw_json.as_array()?.first()?;
    let flt_cat = first.get("fltCat").and_then(Value::as_str).unwrap_or("VFR");
    let raw_ob = first.get("rawOb").and_then(Value::as_str).unwrap_or("");
    let obs_time = first.get("obsTime").and_then(Value::as_i64);
    let altim_hpa = first.get("altim").and_then(Value::as_f64);
    let altim_inhg = altim_hpa.map(|h| round2(h * 0.02953));
    let pres_tend = first.get("presTend").and_then(Value::as_f64);
    let pres_trend_label = match pres_tend {
        Some(t) if t >= 0.6 => "Rising",
        Some(t) if t <= -0.6 => "Falling",
        Some(_) => "Steady",
        None => "—",
    };

    let mut ceiling_ft: Option<i64> = None;
    let mut clouds_out: Vec<Value> = Vec::new();
    if let Some(arr) = first.get("clouds").and_then(Value::as_array) {
        for c in arr {
            let cover = c.get("cover").and_then(Value::as_str).unwrap_or("");
            let base = c.get("base").and_then(Value::as_i64);
            if matches!(cover, "BKN" | "OVC" | "VV")
                && let Some(b) = base
            {
                ceiling_ft = Some(ceiling_ft.map_or(b, |prev| prev.min(b)));
            }
            clouds_out.push(json!({ "cover": cover, "base": base }));
        }
    }

    Some(json!({
        "station": first.get("icaoId").and_then(Value::as_str).unwrap_or("KGRR"),
        "fltCat": flt_cat,
        "rawOb": raw_ob,
        "obsTime": obs_time,
        "ceilingFt": ceiling_ft,
        "cover": first.get("cover").and_then(Value::as_str).unwrap_or(""),
        "wxString": first.get("wxString").and_then(Value::as_str).unwrap_or(""),
        "visibMi": first.get("visib").and_then(Value::as_f64),
        "altimInHg": altim_inhg,
        "altimHpa": altim_hpa,
        "presTendHpa": pres_tend,
        "presTrendLabel": pres_trend_label,
        "wdir": first.get("wdir").and_then(Value::as_i64),
        "wspdKt": first.get("wspd").and_then(Value::as_i64),
        "wgstKt": first.get("wgst").and_then(Value::as_i64),
        "clouds": clouds_out,
    }))
}

// ---------- NOAA NDBC Lake Michigan Coastal Stations (HLNM4 + MKGM4) ----------
#[derive(Debug, Clone)]
pub struct NdbcObs {
    pub observed_at: String,
    pub wind_dir: Option<f64>,
    pub wind_mph: Option<f64>,
    pub gust_mph: Option<f64>,
    pub air_temp_f: Option<f64>,
    pub water_temp_f: Option<f64>,
}

fn parse_ndbc_num(s: &str) -> Option<f64> {
    if s == "MM" || s.is_empty() {
        None
    } else {
        s.parse::<f64>().ok()
    }
}

pub fn parse_ndbc_latest(raw: &str) -> Option<NdbcObs> {
    // Columns: YY MM DD hh mm WDIR WSPD GST WVHT DPD APD MWD PRES ATMP WTMP DEWP VIS PTDY TIDE
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let cols: Vec<&str> = trimmed.split_whitespace().collect();
        if cols.len() < 15 {
            continue;
        }
        let yr: i32 = cols[0].parse().ok()?;
        let mo: u8 = cols[1].parse().ok()?;
        let dy: u8 = cols[2].parse().ok()?;
        let hr: u8 = cols[3].parse().ok()?;
        let mn: u8 = cols[4].parse().ok()?;

        let month = Month::try_from(mo).ok()?;
        let dt = PrimitiveDateTime::new(
            Date::from_calendar_date(yr, month, dy).ok()?,
            Time::from_hms(hr, mn, 0).ok()?,
        )
        .assume_utc();

        let ms_to_mph = |v: f64| round1(v * 2.23694);
        let c_to_f = |c: f64| round1(c * 9.0 / 5.0 + 32.0);

        return Some(NdbcObs {
            observed_at: dt.format(&Rfc3339).unwrap_or_default(),
            wind_dir: parse_ndbc_num(cols[5]),
            wind_mph: parse_ndbc_num(cols[6]).map(ms_to_mph),
            gust_mph: parse_ndbc_num(cols[7]).map(ms_to_mph),
            air_temp_f: parse_ndbc_num(cols[13]).map(c_to_f),
            water_temp_f: parse_ndbc_num(cols[14]).map(c_to_f),
        });
    }
    None
}

pub fn build_lake_michigan(
    holland_txt: Option<&str>,
    muskegon_txt: Option<&str>,
    gr_temp_f: Option<f64>,
    gr_wind_dir: Option<f64>,
) -> Value {
    let holland = holland_txt.and_then(parse_ndbc_latest);
    let muskegon = muskegon_txt.and_then(parse_ndbc_latest);

    let water_f = holland
        .as_ref()
        .and_then(|h| h.water_temp_f)
        .or_else(|| muskegon.as_ref().and_then(|m| m.water_temp_f));
    let lake_wind_mph = muskegon
        .as_ref()
        .and_then(|m| m.wind_mph)
        .or_else(|| holland.as_ref().and_then(|h| h.wind_mph));
    let lake_gust_mph = muskegon
        .as_ref()
        .and_then(|m| m.gust_mph)
        .or_else(|| holland.as_ref().and_then(|h| h.gust_mph));
    let lake_wind_dir = muskegon
        .as_ref()
        .and_then(|m| m.wind_dir)
        .or_else(|| holland.as_ref().and_then(|h| h.wind_dir))
        .or(gr_wind_dir);
    let obs_at = muskegon
        .as_ref()
        .map(|m| m.observed_at.clone())
        .or_else(|| holland.as_ref().map(|h| h.observed_at.clone()));

    let delta_t = match (water_f, gr_temp_f) {
        (Some(w), Some(a)) => Some(round1(w - a)),
        _ => None,
    };

    // Onshore Lake Michigan wind fetch for Grand Rapids is roughly 210° (SSW) through 350° (NNW)
    let onshore = lake_wind_dir.is_some_and(|d| (210.0..=350.0).contains(&d));
    let freezing = gr_temp_f.is_some_and(|t| t <= 34.0);

    let (level, summary) = match (delta_t, freezing, onshore) {
        (Some(dt), true, true) if dt >= 22.0 => (
            "Active",
            format!("Strong lake-air ΔT ({dt:.1}°F) with onshore flow — prime lake-effect snow machine."),
        ),
        (Some(dt), true, true) if dt >= 13.0 => (
            "Watch",
            format!("Onshore flow over warmer Lake Michigan (ΔT {dt:.1}°F) supports lake-effect bands."),
        ),
        (Some(dt), true, false) if dt >= 15.0 => (
            "Offshore",
            format!("Cold air over lake (ΔT {dt:.1}°F), but wind direction keeps bands offshore."),
        ),
        (Some(dt), _, _) if dt < 8.0 => (
            "Inactive",
            "Minimal lake-air temperature contrast; lake-effect snow engine is dormant.".to_string(),
        ),
        _ => (
            "Low",
            "Marginal lake-effect conditions along the West Michigan shoreline.".to_string(),
        ),
    };

    json!({
        "stations": "NDBC HLNM4 (Holland) & MKGM4 (Muskegon)",
        "waterTempF": water_f,
        "hollandAirF": holland.as_ref().and_then(|h| h.air_temp_f),
        "muskegonAirF": muskegon.as_ref().and_then(|m| m.air_temp_f),
        "lakeWindMph": lake_wind_mph,
        "lakeGustMph": lake_gust_mph,
        "lakeWindDir": lake_wind_dir,
        "onshoreFetch": onshore,
        "deltaTF": delta_t,
        "lakeEffectLevel": level,
        "summary": summary,
        "observedAt": obs_at,
    })
}

// ---------- The Rapid Live Bus Fleet (Avail InfoPoint JSON) ----------
fn parse_ms_json_date(s: &str) -> Option<i64> {
    // Format: "/Date(1798729144000-0500)/"
    let start = s.find('(')? + 1;
    let rest = &s[start..];
    let end = rest.find(['+', '-', ')'])?;
    rest[..end].parse::<i64>().ok()
}

pub fn parse_rapid_transit(routes_json: &Value, updated_iso: String) -> Value {
    let mut buses = Vec::new();
    let mut active_routes = 0usize;
    let mut on_time = 0usize;
    let mut late = 0usize;

    if let Some(routes) = routes_json.as_array() {
        for r in routes {
            let abbr = r
                .get("RouteAbbreviation")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            let name = r
                .get("LongName")
                .and_then(Value::as_str)
                .unwrap_or(abbr)
                .trim();
            let color_raw = r.get("Color").and_then(Value::as_str).unwrap_or("0a84ff");
            let color = if color_raw.starts_with('#') {
                color_raw.to_string()
            } else {
                format!("#{color_raw}")
            };

            let Some(vehicles) = r.get("Vehicles").and_then(Value::as_array) else {
                continue;
            };
            if !vehicles.is_empty() {
                active_routes += 1;
            }
            for v in vehicles {
                let (Some(lat), Some(lon)) = (
                    v.get("Latitude").and_then(Value::as_f64),
                    v.get("Longitude").and_then(Value::as_f64),
                ) else {
                    continue;
                };
                if lat.abs() < 1.0 || lon.abs() < 1.0 {
                    continue;
                }
                let op_status = v.get("OpStatus").and_then(Value::as_str).unwrap_or("ONTIME");
                if op_status.eq_ignore_ascii_case("LATE") {
                    late += 1;
                } else {
                    on_time += 1;
                }
                let updated_ms = v
                    .get("LastUpdated")
                    .and_then(Value::as_str)
                    .and_then(parse_ms_json_date);

                buses.push(json!({
                    "id": v.get("VehicleId").and_then(Value::as_i64).unwrap_or(0),
                    "name": v.get("Name").and_then(Value::as_str).unwrap_or(""),
                    "routeAbbr": abbr,
                    "routeName": name,
                    "color": color,
                    "destination": v.get("Destination").and_then(Value::as_str).unwrap_or(""),
                    "direction": v.get("DirectionLong").and_then(Value::as_str).unwrap_or(""),
                    "heading": v.get("Heading").and_then(Value::as_f64).unwrap_or(0.0),
                    "speedMph": v.get("Speed").and_then(Value::as_f64).unwrap_or(0.0).round() as i64,
                    "opStatus": op_status,
                    "lastStop": v.get("LastStop").and_then(Value::as_str).unwrap_or(""),
                    "lat": lat,
                    "lon": lon,
                    "updatedAtMs": updated_ms,
                }));
            }
        }
    }

    let total = buses.len();
    let on_time_pct = if total > 0 {
        ((on_time as f64 / total as f64) * 100.0).round() as i64
    } else {
        100
    };

    json!({
        "updatedAt": updated_iso,
        "busCount": total,
        "routeCount": active_routes,
        "onTimeCount": on_time,
        "lateCount": late,
        "onTimePct": on_time_pct,
        "buses": buses,
    })
}

// ---------- Consumers Energy Kent County Outages (ArcGIS CEOutageMap) ----------
fn polygon_centroid(geom: Option<&Value>) -> Option<(f64, f64)> {
    let geom = geom?;
    if let (Some(x), Some(y)) = (geom.get("x").and_then(Value::as_f64), geom.get("y").and_then(Value::as_f64)) {
        return Some((y, x));
    }
    let ring = geom.get("rings")?.as_array()?.first()?.as_array()?;
    if ring.is_empty() {
        return None;
    }
    let (mut sum_lon, mut sum_lat, mut cnt) = (0.0, 0.0, 0usize);
    for pt in ring {
        if let Some(arr) = pt.as_array()
            && arr.len() >= 2
            && let (Some(lon), Some(lat)) = (arr[0].as_f64(), arr[1].as_f64())
        {
            sum_lon += lon;
            sum_lat += lat;
            cnt += 1;
        }
    }
    if cnt == 0 {
        None
    } else {
        Some((sum_lat / cnt as f64, sum_lon / cnt as f64))
    }
}

pub fn parse_consumers_outages(
    county_json: Option<&Value>,
    jobs_json: Option<&Value>,
    updated_iso: String,
) -> Value {
    let attrs = county_json
        .and_then(|v| v.pointer("/features/0/attributes"));

    let total_customers = attrs
        .and_then(|a| a.get("CUSTOMER_COUNT").and_then(Value::as_i64))
        .unwrap_or(0);
    let customers_out = attrs
        .and_then(|a| a.get("OUTAGE_COUNT").and_then(Value::as_i64))
        .unwrap_or(0);
    let pct_out = attrs
        .and_then(|a| a.get("PCT_CUSTOMERS_OUT").and_then(Value::as_f64))
        .unwrap_or(0.0);

    let mut jobs = Vec::new();
    if let Some(feats) = jobs_json.and_then(|v| v.get("features").and_then(Value::as_array)) {
        for f in feats {
            let Some(a) = f.get("attributes") else { continue };
            let (lat, lon) = polygon_centroid(f.get("geometry")).unzip();
            jobs.push(json!({
                "id": a.get("JOB_ID").and_then(Value::as_str).unwrap_or(""),
                "customers": a.get("CUSTOMER_COUNT").and_then(Value::as_i64).unwrap_or(0),
                "cause": a.get("CAUSE_DESC").and_then(Value::as_str).unwrap_or("Investigating"),
                "outageTimeMs": a.get("OUTAGE_TIME").and_then(Value::as_i64),
                "etrMs": a.get("EST_TIME_RESTORATION").and_then(Value::as_i64),
                "crewAssigned": a.get("CREW_ASSIGNED").and_then(Value::as_i64).unwrap_or(0) > 0,
                "lat": lat,
                "lon": lon,
            }));
        }
    }
    jobs.sort_by(|a, b| {
        b.get("customers")
            .and_then(Value::as_i64)
            .unwrap_or(0)
            .cmp(&a.get("customers").and_then(Value::as_i64).unwrap_or(0))
    });

    json!({
        "updatedAt": updated_iso,
        "county": "Kent",
        "totalCustomers": total_customers,
        "customersOut": customers_out,
        "pctOut": round2(pct_out),
        "activeJobs": jobs.len(),
        "jobs": jobs,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ndbc_parses_holland_water_temp() {
        let sample = "#YY  MM DD hh mm WDIR WSPD GST  WVHT   DPD   APD MWD   PRES  ATMP  WTMP  DEWP  VIS PTDY  TIDE\n\
                      #yr  mo dy hr mn degT m/s  m/s     m   sec   sec degT   hPa  degC  degC  degC  nmi  hPa    ft\n\
                      2026 12 31 14 00 150  2.6  4.1    MM    MM    MM  MM 1023.3   0.6   3.8    MM   MM +0.0    MM\n";
        let obs = parse_ndbc_latest(sample).unwrap();
        assert!((obs.water_temp_f.unwrap() - 38.8).abs() < 0.2);
        assert!((obs.wind_mph.unwrap() - 5.8).abs() < 0.2);
    }

    #[test]
    fn astronomy_computes_valid_bounds() {
        let now = OffsetDateTime::from_unix_timestamp(1798729200).unwrap();
        let a = compute_astronomy(now, Some("2026-12-31T08:14"), Some("2026-12-31T17:18"), Some(32640.0));
        let elev = a["solarElevationDeg"].as_f64().unwrap();
        assert!((-90.0..=90.0).contains(&elev));
        let illum = a["moonIllumPct"].as_i64().unwrap();
        assert!((0..=100).contains(&illum));
    }

    #[test]
    fn metar_extracts_ceiling_and_altim() {
        let sample = json!([{
            "icaoId": "KGRR",
            "fltCat": "MVFR",
            "rawOb": "METAR KGRR 311453Z",
            "obsTime": 1798728780,
            "altim": 1023.5,
            "presTend": -1.2,
            "clouds": [{"cover": "SCT", "base": 10000}, {"cover": "BKN", "base": 14000}]
        }]);
        let m = parse_metar(&sample).unwrap();
        assert_eq!(m["ceilingFt"], 14000);
        assert_eq!(m["presTrendLabel"], "Falling");
        assert!((m["altimInHg"].as_f64().unwrap() - 30.22).abs() < 0.02);
    }

    #[test]
    fn rapid_parses_ms_date_and_vehicles() {
        let sample = json!([{
            "RouteAbbreviation": "LL",
            "LongName": "Laker Line",
            "Color": "004987",
            "Vehicles": [{
                "VehicleId": 6007,
                "Name": "6007",
                "Destination": "Valley Campus",
                "DirectionLong": "Outbound",
                "Heading": 314,
                "Speed": 25,
                "OpStatus": "ONTIME",
                "LastStop": "Monroe/Louis",
                "Latitude": 42.963,
                "Longitude": -85.678,
                "LastUpdated": "/Date(1798729144000-0500)/"
            }]
        }]);
        let out = parse_rapid_transit(&sample, "2026-12-31T15:00:00Z".into());
        assert_eq!(out["busCount"], 1);
        assert_eq!(out["buses"][0]["updatedAtMs"], 1798729144000i64);
    }

    #[test]
    fn consumers_outages_computes_centroid() {
        let county = json!({"features":[{"attributes":{"COUNTY_NAME":"KENT","CUSTOMER_COUNT":308278,"OUTAGE_COUNT":11,"PCT_CUSTOMERS_OUT":0.1}}]});
        let jobs = json!({"features":[{"attributes":{"JOB_ID":"abc","CUSTOMER_COUNT":9,"CAUSE_DESC":"Equipment issue detected","CREW_ASSIGNED":1},"geometry":{"rings":[[[-85.7,42.9],[-85.6,42.9],[-85.6,43.0],[-85.7,43.0]]]}}]});
        let out = parse_consumers_outages(Some(&county), Some(&jobs), "2026-12-31T15:00:00Z".into());
        assert_eq!(out["customersOut"], 11);
        assert_eq!(out["activeJobs"], 1);
        assert!((out["jobs"][0]["lat"].as_f64().unwrap() - 42.95).abs() < 0.01);
    }
}
