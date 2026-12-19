mod graph;
mod mlp;
mod router;

use std::{
    cmp::Ordering,
    collections::HashMap,
    f64::consts::PI,
    path::Path,
    sync::{Arc, RwLock},
    time::Instant,
};

use pyo3::exceptions::PyRuntimeError;
use pyo3::prelude::*;
use serde::Serialize;

use crate::{
    graph::{
        load_binary_graph, load_edge_opendata, load_json, BinaryGraph, EdgeOpenData,
        ImpactZoneSeed, LiveEdgeCache, PhnomPenhData, RainfallModel, HW_TABLE,
    },
    mlp::MlpModel,
    router::plan_routes_inner,
};

#[derive(Serialize)]
struct FloodSpotOut {
    id: i64,
    name: String,
    name_km: String,
    lat: f64,
    lng: f64,
    depths_cm: Vec<i32>,
    elevation_m: f64,
    wetland_dist_m: f64,
}

#[derive(Serialize)]
struct FloodImpactZoneOut {
    id: i64,
    name: String,
    name_km: String,
    khan: String,
    lat: f64,
    lng: f64,
    elevation_m: f64,
    local_dep_m: f64,
    impact_prob: f64,
    impact_pct: u32,
    severity: String,
    predicted_depth_cm: i32,
}

#[derive(Serialize)]
struct TrafficSegmentOut {
    name: String,
    highway: String,
    start: [f64; 2],
    end: [f64; 2],
    elevation_m: f64,
    flood_cm: i32,
    congestion: f64,
    level: String,
    color: String,
    est_speed_kmh: f64,
    moto_share: f64,
    tuk_share: f64,
    car_share: f64,
}

#[derive(Serialize)]
struct EngineStats {
    road_nodes: usize,
    road_edges: usize,
    training_hours: usize,
    impact_zones: usize,
    comp_walk_nodes: usize,
    comp_moto_nodes: usize,
    comp_car_nodes: usize,
    road_classes: HashMap<String, usize>,
    hourly_mean_mm_hr: HashMap<String, f64>,
}

#[inline]
fn hw_rank_traffic(hw_id: u8) -> f64 {
    match hw_id {
        0 => 1.0,
        1 => 0.90,
        2 => 0.75,
        3 => 0.55,
        _ => 0.35,
    }
}

#[inline]
fn traffic_color(congestion: f64) -> (&'static str, &'static str) {
    if congestion >= 0.78 {
        ("severe", "#DC2626")
    } else if congestion >= 0.62 {
        ("heavy", "#F97316")
    } else if congestion >= 0.44 {
        ("moderate", "#F59E0B")
    } else {
        ("smooth", "#22C55E")
    }
}

#[inline]
#[allow(clippy::too_many_arguments)]
fn predict_depth_cm(
    flood_mlp: &MlpModel,
    elevation_m: f64,
    local_dep_m: f64,
    wetland_dist_m: f64,
    waterway_dist_km: f64,
    flood2013_dist_km: f64,
    rain_now: f64,
    rain_3h: f64,
    basin_factor: f64,
) -> i32 {
    if rain_now < 0.4 && rain_3h < 2.0 {
        return 0;
    }
    let val = flood_mlp.predict_scalar(&[
        elevation_m,
        local_dep_m,
        wetland_dist_m / 1000.0,
        waterway_dist_km,
        flood2013_dist_km,
        rain_now,
        rain_3h,
        basin_factor,
    ]);
    val.round().clamp(0.0, 90.0) as i32
}

#[inline]
#[allow(clippy::too_many_arguments)]
fn predict_traffic(
    traffic_mlp: &MlpModel,
    hw_id: u8,
    cbd_km: f64,
    moto_share: f64,
    rain_mm_hr: f64,
    flood_cm: i32,
    step: usize,
    base_hour: f64,
    is_weekend: bool,
) -> (f64, f64) {
    let step_hours = match step {
        1 => 0.25,
        2 => 0.50,
        3 => 0.75,
        4 => 1.00,
        _ => 0.0,
    };
    let hour = (base_hour + step_hours) % 24.0;
    let step_norm = ((step as f64) / 4.0).min(1.0);
    let (o0, o1) = traffic_mlp.predict_pair(&[
        (2.0 * PI * hour / 24.0).sin(),
        (2.0 * PI * hour / 24.0).cos(),
        if is_weekend { 1.0 } else { 0.0 },
        hw_rank_traffic(hw_id),
        cbd_km,
        moto_share,
        rain_mm_hr,
        flood_cm as f64,
        step_norm,
    ]);
    let cong = ((o0.clamp(0.06, 0.99)) * 100.0).round() / 100.0;
    let speed = ((o1.clamp(0.14, 1.0)) * 100.0).round() / 100.0;
    (cong, speed)
}

struct EngineInner {
    graph: BinaryGraph,
    edge_opendata: Vec<EdgeOpenData>,
    rainfall_model: RainfallModel,
    rainfall_mlp: MlpModel,
    flood_mlp: MlpModel,
    traffic_mlp: MlpModel,
    impact_mlp: MlpModel,
    route_cost_mlp: MlpModel,
    impact_zones: Vec<ImpactZoneSeed>,
    pp_data: PhnomPenhData,
    cache: RwLock<LiveEdgeCache>,
}

impl EngineInner {
    fn recompute_all_edges(&self, steps_rain_mm: &[f64], base_hour: f64, is_weekend: bool) -> (usize, f64) {
        let t0 = Instant::now();
        let edge_count = self.graph.edges.len();
        let mut flood_cm = vec![0_i16; 5 * edge_count];
        let mut congestion = vec![0.35_f32; 5 * edge_count];
        let mut speed_ratio = vec![0.75_f32; 5 * edge_count];

        for step in 0..5 {
            let rain_mm = steps_rain_mm.get(step).copied().unwrap_or_else(|| {
                steps_rain_mm.first().copied().unwrap_or(0.0)
            });
            let rain_3h = rain_mm * (1.2 + 0.35 * (step as f64));
            let off = step * edge_count;

            for (idx, edge) in self.graph.edges.iter().enumerate() {
                let od = &self.edge_opendata[idx];
                let d_cm = predict_depth_cm(
                    &self.flood_mlp,
                    edge.elev_m,
                    edge.dep_m,
                    od.waterbody_dist_m,
                    od.waterway_dist_km,
                    od.flow_exposure_km,
                    rain_mm,
                    rain_3h,
                    od.basin_factor,
                );
                let (cong, spd) = predict_traffic(
                    &self.traffic_mlp,
                    edge.hw_id,
                    edge.cbd_km,
                    edge.moto_share,
                    rain_mm,
                    d_cm,
                    step,
                    base_hour,
                    is_weekend,
                );
                flood_cm[off + idx] = d_cm as i16;
                congestion[off + idx] = cong as f32;
                speed_ratio[off + idx] = spd as f32;
            }
        }

        if let Ok(mut guard) = self.cache.write() {
            guard.flood_cm = flood_cm;
            guard.congestion = congestion;
            guard.speed_ratio = speed_ratio;
        }
        let elapsed_ms = ((t0.elapsed().as_secs_f64() * 1000.0) * 100.0).round() / 100.0;
        (edge_count, elapsed_ms)
    }
}

#[pyclass(frozen)]
pub struct ChrokEngine {
    inner: Arc<EngineInner>,
}

#[pymethods]
impl ChrokEngine {
    #[new]
    fn new(models_dir: &str) -> PyResult<Self> {
        let dir = Path::new(models_dir);
        let graph = load_binary_graph(&dir.join("phnom_penh_graph.bin")).map_err(PyRuntimeError::new_err)?;
        let rainfall_model: RainfallModel =
            load_json(&dir.join("rainfall_model.json")).map_err(PyRuntimeError::new_err)?;
        let rainfall_mlp: MlpModel =
            load_json(&dir.join("rainfall_mlp.json")).map_err(PyRuntimeError::new_err)?;
        let flood_mlp: MlpModel =
            load_json(&dir.join("flood_mlp.json")).map_err(PyRuntimeError::new_err)?;
        let traffic_mlp: MlpModel =
            load_json(&dir.join("traffic_mlp.json")).map_err(PyRuntimeError::new_err)?;
        let impact_mlp: MlpModel =
            load_json(&dir.join("impact_mlp.json")).map_err(PyRuntimeError::new_err)?;
        let route_cost_mlp: MlpModel =
            load_json(&dir.join("route_cost_mlp.json")).map_err(PyRuntimeError::new_err)?;
        let impact_zones: Vec<ImpactZoneSeed> =
            load_json(&dir.join("phnom_penh_impact_zones.json")).map_err(PyRuntimeError::new_err)?;
        let pp_data: PhnomPenhData =
            load_json(&dir.join("phnom_penh_data.json")).map_err(PyRuntimeError::new_err)?;

        let edge_count = graph.edges.len();
        let edge_opendata = load_edge_opendata(&dir.join("phnom_penh_edge_opendata.bin"), edge_count);
        let inner = Arc::new(EngineInner {
            graph,
            edge_opendata,
            rainfall_model,
            rainfall_mlp,
            flood_mlp,
            traffic_mlp,
            impact_mlp,
            route_cost_mlp,
            impact_zones,
            pp_data,
            cache: RwLock::new(LiveEdgeCache {
                edge_count,
                flood_cm: vec![0; 5 * edge_count],
                congestion: vec![0.35; 5 * edge_count],
                speed_ratio: vec![0.75; 5 * edge_count],
            }),
        });
        inner.recompute_all_edges(&[0.0; 5], 12.0, false);
        Ok(Self { inner })
    }

    /// Update precomputed flood & traffic predictions across ALL 137k+ edges for all 5 steps (called every 2s).
    fn tick_predictions(
        &self,
        py: Python<'_>,
        steps_rain_mm: Vec<f64>,
        hour: f64,
        is_weekend: bool,
    ) -> (usize, f64) {
        let inner = Arc::clone(&self.inner);
        py.allow_threads(move || inner.recompute_all_edges(&steps_rain_mm, hour, is_weekend))
    }

    /// Plan 1-3 distinct neural A* routes with vehicle-aware costs & strongly connected road snapping.
    #[allow(clippy::too_many_arguments)]
    fn plan_routes(
        &self,
        py: Python<'_>,
        origin_lat: f64,
        origin_lng: f64,
        dest_lat: f64,
        dest_lng: f64,
        vehicle: &str,
        step: usize,
    ) -> PyResult<String> {
        let inner = Arc::clone(&self.inner);
        let veh = vehicle.to_string();
        let s = step.min(4);
        let res = py.allow_threads(move || {
            let guard = inner.cache.read().map_err(|_| "cache poisoned".to_string())?;
            let routes = plan_routes_inner(
                &inner.graph,
                &guard,
                &inner.route_cost_mlp,
                origin_lat,
                origin_lng,
                dest_lat,
                dest_lng,
                &veh,
                s,
            );
            serde_json::to_string(&routes).map_err(|e| format!("serialize routes: {e}"))
        });
        res.map_err(PyRuntimeError::new_err)
    }

    #[allow(clippy::too_many_arguments)]
    fn predict_rain_mlp(
        &self,
        r0: f64,
        r1: f64,
        r2: f64,
        r3sum: f64,
        r6sum: f64,
        rh: f64,
        temp: f64,
        wind: f64,
        hour: f64,
        month: u32,
    ) -> [f64; 3] {
        let features = [
            r0,
            r1,
            r2,
            r3sum,
            r6sum,
            rh / 100.0,
            temp / 40.0,
            wind / 40.0,
            (2.0 * PI * hour / 24.0).sin(),
            (2.0 * PI * hour / 24.0).cos(),
            (2.0 * PI * (month as f64) / 12.0).sin(),
            (2.0 * PI * (month as f64) / 12.0).cos(),
        ];
        let out = self.inner.rainfall_mlp.predict(&features);
        let r = |idx: usize| {
            let v = out.get(idx).copied().unwrap_or(0.0).max(0.0);
            (v * 100.0).round() / 100.0
        };
        [r(0), r(1), r(2)]
    }

    fn predict_spots(&self, py: Python<'_>, steps_rain_mm: Vec<f64>) -> PyResult<String> {
        let inner = Arc::clone(&self.inner);
        let res = py.allow_threads(move || {
            let out: Vec<FloodSpotOut> = inner
                .pp_data
                .spots
                .iter()
                .map(|s| FloodSpotOut {
                    id: s.id,
                    name: s.name.clone(),
                    name_km: s.name_km.clone(),
                    lat: s.lat,
                    lng: s.lng,
                    depths_cm: (0..5)
                        .map(|idx| {
                            let r = steps_rain_mm.get(idx).copied().unwrap_or(0.0);
                            let rain_3h = r * (1.2 + 0.35 * (idx as f64));
                            predict_depth_cm(
                                &inner.flood_mlp,
                                s.elevation_m,
                                s.local_dep_m,
                                s.wetland_dist_m,
                                s.waterway_dist_km,
                                s.flood2013_dist_km,
                                r,
                                rain_3h,
                                s.basin_factor,
                            )
                        })
                        .collect(),
                    elevation_m: s.elevation_m,
                    wetland_dist_m: s.wetland_dist_m,
                })
                .collect();
            serde_json::to_string(&out).map_err(|e| format!("serialize spots: {e}"))
        });
        res.map_err(PyRuntimeError::new_err)
    }

    fn predict_impact(&self, py: Python<'_>, rain_now: f64, rain_3h: f64) -> PyResult<String> {
        if !rain_now.is_finite() || !rain_3h.is_finite() {
            return Err(pyo3::exceptions::PyValueError::new_err(
                "rain_now and rain_3h must be finite numbers",
            ));
        }
        let inner = Arc::clone(&self.inner);
        let res = py.allow_threads(move || {
            let mut zones: Vec<FloodImpactZoneOut> = inner
                .impact_zones
                .iter()
                .map(|z| {
                    let out = inner.impact_mlp.predict_scalar(&[
                        z.elevation_m,
                        z.local_dep_m,
                        z.slope_deg,
                        z.waterway_dist_km,
                        z.wetland_dist_km,
                        z.flood2013_dist_km,
                        z.impervious,
                        rain_now,
                        rain_3h,
                    ]);
                    let safe_out = if out.is_finite() { out.clamp(0.01, 0.99) } else { 0.01 };
                    let prob = (safe_out * 100.0).round() / 100.0;
                    let severity = if prob >= 0.75 {
                        "Critical"
                    } else if prob >= 0.50 {
                        "High"
                    } else if prob >= 0.25 {
                        "Moderate"
                    } else {
                        "Low"
                    };
                    let depth = predict_depth_cm(
                        &inner.flood_mlp,
                        z.elevation_m,
                        z.local_dep_m,
                        z.wetland_dist_km * 1000.0,
                        z.waterway_dist_km,
                        z.flood2013_dist_km,
                        rain_now,
                        rain_3h,
                        1.0 + z.local_dep_m * 0.08,
                    );
                    FloodImpactZoneOut {
                        id: z.id,
                        name: z.name.clone(),
                        name_km: z.name_km.clone(),
                        khan: z.khan.clone(),
                        lat: z.lat,
                        lng: z.lng,
                        elevation_m: z.elevation_m,
                        local_dep_m: z.local_dep_m,
                        impact_prob: prob,
                        impact_pct: (prob * 100.0).round() as u32,
                        severity: severity.to_string(),
                        predicted_depth_cm: depth,
                    }
                })
                .collect();
            zones.sort_by(|a, b| b.impact_prob.partial_cmp(&a.impact_prob).unwrap_or(Ordering::Equal));
            serde_json::to_string(&zones).map_err(|e| format!("serialize impact: {e}"))
        });
        res.map_err(PyRuntimeError::new_err)
    }

    fn get_traffic_segments(&self, py: Python<'_>, step: usize) -> PyResult<String> {
        let inner = Arc::clone(&self.inner);
        let s = step.min(4);
        let res = py.allow_threads(move || {
            let guard = inner.cache.read().map_err(|_| "cache poisoned".to_string())?;
            let off = s * guard.edge_count;
            let out: Vec<TrafficSegmentOut> = inner
                .graph
                .edges
                .iter()
                .enumerate()
                .filter(|(idx, e)| {
                    (e.hw_id == 1 || e.hw_id == 2 || (e.hw_id == 3 && idx % 3 == 0)) && e.len_m >= 35.0
                })
                .take(650)
                .map(|(idx, e)| {
                    let p1 = inner.graph.nodes[e.u];
                    let p2 = inner.graph.nodes[e.v];
                    let flood_cm = guard.flood_cm[off + idx] as i32;
                    let cong = ((guard.congestion[off + idx] as f64) * 100.0).round() / 100.0;
                    let speed_ratio = guard.speed_ratio[off + idx] as f64;
                    let (level, color) = traffic_color(cong);
                    let est_speed_kmh = ((e.speed_kmh * speed_ratio).max(5.5) * 10.0).round() / 10.0;
                    let tuk_share = 0.11;
                    let car_share = ((1.0 - e.moto_share - tuk_share).max(0.05) * 100.0).round() / 100.0;
                    let name = inner
                        .graph
                        .names
                        .get(e.name_id as usize)
                        .filter(|nm| !nm.is_empty())
                        .cloned()
                        .unwrap_or_else(|| e.hw().replace('_', " "));
                    TrafficSegmentOut {
                        name,
                        highway: e.hw().to_string(),
                        start: [p1[1], p1[0]],
                        end: [p2[1], p2[0]],
                        elevation_m: e.elev_m,
                        flood_cm,
                        congestion: cong,
                        level: level.to_string(),
                        color: color.to_string(),
                        est_speed_kmh,
                        moto_share: e.moto_share,
                        tuk_share,
                        car_share,
                    }
                })
                .collect();
            serde_json::to_string(&out).map_err(|e| format!("serialize traffic: {e}"))
        });
        res.map_err(PyRuntimeError::new_err)
    }

    fn get_seed_places(&self) -> PyResult<String> {
        let mut items = self.inner.pp_data.places.clone();
        items.extend(self.inner.pp_data.shelters.clone());
        serde_json::to_string(&items).map_err(|e| PyRuntimeError::new_err(e.to_string()))
    }

    fn stats(&self) -> PyResult<String> {
        let mut road_classes: HashMap<String, usize> = HashMap::new();
        for e in &self.inner.graph.edges {
            *road_classes.entry(HW_TABLE.get(e.hw_id as usize).copied().unwrap_or("other").to_string()).or_insert(0) += 1;
        }
        let s = EngineStats {
            road_nodes: self.inner.graph.nodes.len(),
            road_edges: self.inner.graph.edges.len(),
            training_hours: self.inner.rainfall_model.training_hours,
            impact_zones: self.inner.impact_zones.len(),
            comp_walk_nodes: self.inner.graph.comp_walk.iter().filter(|&&b| b).count(),
            comp_moto_nodes: self.inner.graph.comp_moto.iter().filter(|&&b| b).count(),
            comp_car_nodes: self.inner.graph.comp_car.iter().filter(|&&b| b).count(),
            road_classes,
            hourly_mean_mm_hr: self.inner.rainfall_model.hourly_mean_mm_hr.clone(),
        };
        serde_json::to_string(&s).map_err(|e| PyRuntimeError::new_err(e.to_string()))
    }
}

#[pymodule]
fn chrok_core(m: &Bound<'_, PyModule>) -> PyResult<()> {
    m.add_class::<ChrokEngine>()?;
    Ok(())
}
