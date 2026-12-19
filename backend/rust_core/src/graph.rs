use std::{
    collections::{HashMap, VecDeque},
    fs,
    io::Read,
    path::Path,
};

use serde::{Deserialize, Serialize};

use crate::mlp::MlpModel;

pub const HW_TABLE: [&str; 13] = [
    "motorway",      // 0
    "trunk",         // 1
    "primary",       // 2
    "secondary",     // 3
    "tertiary",      // 4
    "unclassified",  // 5
    "residential",   // 6
    "living_street", // 7
    "service",       // 8
    "track",         // 9
    "path",          // 10
    "footway",       // 11
    "pedestrian",    // 12
];

#[derive(Clone)]
pub struct RoadEdge {
    pub u: usize,
    pub v: usize,
    pub len_m: f64,
    pub elev_m: f64,
    pub dep_m: f64,
    pub cbd_km: f64,
    pub hw_id: u8,
    pub oneway: bool,
    pub speed_kmh: f64,
    pub moto_share: f64,
    pub name_id: u16,
}

impl RoadEdge {
    #[inline]
    pub fn hw(&self) -> &'static str {
        HW_TABLE.get(self.hw_id as usize).copied().unwrap_or("residential")
    }
}

#[derive(Clone, Deserialize)]
pub struct RainfallModel {
    pub training_hours: usize,
    pub hourly_mean_mm_hr: HashMap<String, f64>,
}

#[derive(Clone, Deserialize)]
pub struct SpotSeed {
    pub id: i64,
    pub name: String,
    pub name_km: String,
    pub lat: f64,
    pub lng: f64,
    pub basin_factor: f64,
    pub elevation_m: f64,
    pub wetland_dist_m: f64,
    #[serde(default)]
    pub local_dep_m: f64,
    #[serde(default = "default_km")]
    pub waterway_dist_km: f64,
    #[serde(default = "default_km")]
    pub flood2013_dist_km: f64,
}

fn default_km() -> f64 {
    1.5
}

#[derive(Clone, Deserialize, Serialize)]
pub struct PlaceSeed {
    pub kind: String,
    pub id: i64,
    pub name: String,
    pub name_km: String,
    pub sub: Option<String>,
    pub ty: Option<String>,
    pub lat: f64,
    pub lng: f64,
    pub elevation_m: f64,
}

#[derive(Clone, Deserialize)]
pub struct PhnomPenhData {
    pub spots: Vec<SpotSeed>,
    pub places: Vec<PlaceSeed>,
    pub shelters: Vec<PlaceSeed>,
}

#[derive(Clone, Deserialize)]
pub struct ImpactZoneSeed {
    pub id: i64,
    pub name: String,
    pub name_km: String,
    pub khan: String,
    pub lat: f64,
    pub lng: f64,
    pub impervious: f64,
    pub elevation_m: f64,
    pub local_dep_m: f64,
    pub slope_deg: f64,
    pub waterway_dist_km: f64,
    pub wetland_dist_km: f64,
    pub flood2013_dist_km: f64,
}

pub struct LiveEdgeCache {
    pub edge_count: usize,
    /// Flat `[step * edge_count + edge_idx]` predicted flood depth (cm) for steps 0..5.
    pub flood_cm: Vec<i16>,
    /// Flat `[step * edge_count + edge_idx]` predicted traffic congestion (0..1) for steps 0..5.
    pub congestion: Vec<f32>,
    /// Flat `[step * edge_count + edge_idx]` predicted speed ratio (0.14..1.0) for steps 0..5.
    pub speed_ratio: Vec<f32>,
}

pub struct BinaryGraph {
    pub nodes: Vec<[f64; 3]>,
    pub edges: Vec<RoadEdge>,
    pub names: Vec<String>,
    /// `(neighbor_node, edge_idx, is_reverse_oneway)`
    pub adj: Vec<Vec<(usize, usize, bool)>>,
    pub comp_walk: Vec<bool>,
    pub comp_moto: Vec<bool>,
    pub comp_tuk: Vec<bool>,
    pub comp_car: Vec<bool>,
    pub comp_truck: Vec<bool>,
}

fn read_u16(buf: &[u8], off: &mut usize) -> Result<u16, String> {
    if *off + 2 > buf.len() {
        return Err("unexpected EOF reading u16".into());
    }
    let v = u16::from_le_bytes([buf[*off], buf[*off + 1]]);
    *off += 2;
    Ok(v)
}

fn read_u32(buf: &[u8], off: &mut usize) -> Result<u32, String> {
    if *off + 4 > buf.len() {
        return Err("unexpected EOF reading u32".into());
    }
    let v = u32::from_le_bytes([buf[*off], buf[*off + 1], buf[*off + 2], buf[*off + 3]]);
    *off += 4;
    Ok(v)
}

fn read_f32(buf: &[u8], off: &mut usize) -> Result<f32, String> {
    if *off + 4 > buf.len() {
        return Err("unexpected EOF reading f32".into());
    }
    let v = f32::from_le_bytes([buf[*off], buf[*off + 1], buf[*off + 2], buf[*off + 3]]);
    *off += 4;
    Ok(v)
}

fn compute_component<F>(
    n_nodes: usize,
    nodes: &[[f64; 3]],
    edges: &[RoadEdge],
    adj: &[Vec<(usize, usize, bool)>],
    rev_adj: &[Vec<(usize, usize, bool)>],
    ignore_oneway: bool,
    allow_hw: F,
) -> Vec<bool>
where
    F: Fn(u8) -> bool,
{
    let mut seed = 0usize;
    let mut best_d2 = f64::INFINITY;
    for (i, n) in nodes.iter().enumerate() {
        if adj[i].len() < 2 {
            continue;
        }
        // Always anchor the seed on a real street (motorway..residential, hw_id <= 6)
        // so comp_walk doesn't trap on an isolated park footpath near Independence Monument.
        if !adj[i].iter().any(|&(_, ei, _)| edges[ei].hw_id <= 6 && allow_hw(edges[ei].hw_id)) {
            continue;
        }
        let d2 = (n[0] - 11.5564).powi(2) + (n[1] - 104.9282).powi(2);
        if d2 < best_d2 {
            best_d2 = d2;
            seed = i;
        }
    }

    let mut fwd = vec![false; n_nodes];
    let mut q = VecDeque::new();
    if n_nodes > 0 {
        fwd[seed] = true;
        q.push_back(seed);
        while let Some(u) = q.pop_front() {
            for &(v, ei, is_rev) in &adj[u] {
                if fwd[v] || !allow_hw(edges[ei].hw_id) {
                    continue;
                }
                if !ignore_oneway && is_rev && edges[ei].oneway {
                    continue;
                }
                fwd[v] = true;
                q.push_back(v);
            }
        }
    }

    if ignore_oneway {
        return fwd;
    }

    let mut bwd = vec![false; n_nodes];
    if n_nodes > 0 {
        bwd[seed] = true;
        q.push_back(seed);
        while let Some(u) = q.pop_front() {
            for &(v, ei, is_rev) in &rev_adj[u] {
                if bwd[v] || !allow_hw(edges[ei].hw_id) {
                    continue;
                }
                if is_rev && edges[ei].oneway {
                    continue;
                }
                bwd[v] = true;
                q.push_back(v);
            }
        }
    }
    (0..n_nodes).map(|i| fwd[i] && bwd[i]).collect()
}

pub fn load_binary_graph(path: &Path) -> Result<BinaryGraph, String> {
    let mut file = fs::File::open(path).map_err(|e| format!("open {}: {e}", path.display()))?;
    let mut buf = Vec::new();
    file.read_to_end(&mut buf)
        .map_err(|e| format!("read {}: {e}", path.display()))?;

    if buf.len() < 20 || &buf[0..4] != b"CHRK" {
        return Err("invalid CHRK binary graph header".into());
    }
    let mut off = 4usize;
    let version = read_u32(&buf, &mut off)?;
    if version != 1 {
        return Err(format!("unsupported CHRK version {version}"));
    }
    let node_count = read_u32(&buf, &mut off)? as usize;
    let edge_count = read_u32(&buf, &mut off)? as usize;
    let name_count = read_u32(&buf, &mut off)? as usize;

    let mut nodes = Vec::with_capacity(node_count);
    for _ in 0..node_count {
        let lat = read_f32(&buf, &mut off)? as f64;
        let lng = read_f32(&buf, &mut off)? as f64;
        let elev = read_f32(&buf, &mut off)? as f64;
        nodes.push([lat, lng, elev]);
    }

    let mut edges = Vec::with_capacity(edge_count);
    let mut adj = vec![Vec::new(); node_count];
    let mut rev_adj = vec![Vec::new(); node_count];

    for idx in 0..edge_count {
        let u = read_u32(&buf, &mut off)? as usize;
        let v = read_u32(&buf, &mut off)? as usize;
        let len_m = read_f32(&buf, &mut off)? as f64;
        let elev_m = read_f32(&buf, &mut off)? as f64;
        let dep_m = read_f32(&buf, &mut off)? as f64;
        let cbd_km = read_f32(&buf, &mut off)? as f64;
        if off + 2 > buf.len() {
            return Err("unexpected EOF reading edge flags".into());
        }
        let hw_id = buf[off];
        let oneway = buf[off + 1] != 0;
        off += 2;
        let speed_x10 = read_u16(&buf, &mut off)?;
        let moto_x1000 = read_u16(&buf, &mut off)?;
        let name_id = read_u16(&buf, &mut off)?;

        edges.push(RoadEdge {
            u,
            v,
            len_m,
            elev_m,
            dep_m,
            cbd_km,
            hw_id,
            oneway,
            speed_kmh: (speed_x10 as f64) / 10.0,
            moto_share: (moto_x1000 as f64) / 1000.0,
            name_id,
        });

        // Forward direction u -> v (never reverse-oneway)
        adj[u].push((v, idx, false));
        rev_adj[v].push((u, idx, false));
        // Reverse direction v -> u (only allowed when !oneway or walking)
        adj[v].push((u, idx, oneway));
        rev_adj[u].push((v, idx, oneway));
    }

    let mut names = Vec::with_capacity(name_count);
    for _ in 0..name_count {
        let blen = read_u16(&buf, &mut off)? as usize;
        if off + blen > buf.len() {
            return Err("unexpected EOF reading street name".into());
        }
        let s = String::from_utf8_lossy(&buf[off..off + blen]).into_owned();
        off += blen;
        names.push(s);
    }

    // Per-vehicle strongly connected road components anchored at central Phnom Penh
    let comp_walk = compute_component(node_count, &nodes, &edges, &adj, &rev_adj, true, |_| true);
    let comp_moto = compute_component(node_count, &nodes, &edges, &adj, &rev_adj, false, |hw| hw <= 10);
    let comp_tuk = compute_component(node_count, &nodes, &edges, &adj, &rev_adj, false, |hw| hw <= 9);
    let comp_car = compute_component(node_count, &nodes, &edges, &adj, &rev_adj, false, |hw| hw <= 8);
    let comp_truck = compute_component(node_count, &nodes, &edges, &adj, &rev_adj, false, |hw| hw <= 6 || hw == 8);

    Ok(BinaryGraph {
        nodes,
        edges,
        names,
        adj,
        comp_walk,
        comp_moto,
        comp_tuk,
        comp_car,
        comp_truck,
    })
}

#[derive(Clone)]
pub struct EdgeOpenData {
    pub waterway_dist_km: f64,
    pub waterbody_dist_m: f64,
    pub flow_exposure_km: f64,
    pub builtup_pct: f64,
    pub slope_deg: f64,
    pub basin_factor: f64,
}

impl Default for EdgeOpenData {
    fn default() -> Self {
        Self {
            waterway_dist_km: 1.2,
            waterbody_dist_m: 1500.0,
            flow_exposure_km: 1.8,
            builtup_pct: 65.0,
            slope_deg: 0.35,
            basin_factor: 1.0,
        }
    }
}

pub fn load_edge_opendata(path: &Path, expected_edges: usize) -> Vec<EdgeOpenData> {
    let Ok(mut file) = fs::File::open(path) else {
        return vec![EdgeOpenData::default(); expected_edges];
    };
    let mut buf = Vec::new();
    if file.read_to_end(&mut buf).is_err() || buf.len() < 12 || &buf[0..4] != b"OPND" {
        return vec![EdgeOpenData::default(); expected_edges];
    }
    let mut off = 4usize;
    let Ok(version) = read_u32(&buf, &mut off) else {
        return vec![EdgeOpenData::default(); expected_edges];
    };
    let Ok(edge_count) = read_u32(&buf, &mut off) else {
        return vec![EdgeOpenData::default(); expected_edges];
    };
    if version != 1 || (edge_count as usize) != expected_edges || buf.len() < 12 + expected_edges * 24 {
        return vec![EdgeOpenData::default(); expected_edges];
    }
    let mut out = Vec::with_capacity(expected_edges);
    for _ in 0..expected_edges {
        let ww = read_f32(&buf, &mut off).unwrap_or(1.2) as f64;
        let wb = read_f32(&buf, &mut off).unwrap_or(1500.0) as f64;
        let fl = read_f32(&buf, &mut off).unwrap_or(1.8) as f64;
        let bu = read_f32(&buf, &mut off).unwrap_or(65.0) as f64;
        let sl = read_f32(&buf, &mut off).unwrap_or(0.35) as f64;
        let bf = read_f32(&buf, &mut off).unwrap_or(1.0) as f64;
        out.push(EdgeOpenData {
            waterway_dist_km: ww,
            waterbody_dist_m: wb,
            flow_exposure_km: fl,
            builtup_pct: bu,
            slope_deg: sl,
            basin_factor: bf,
        });
    }
    out
}

pub fn load_json<T: for<'de> Deserialize<'de>>(path: &Path) -> Result<T, String> {
    let text = fs::read_to_string(path).map_err(|e| format!("read {}: {e}", path.display()))?;
    serde_json::from_str(&text).map_err(|e| format!("parse {}: {e}", path.display()))
}

#[allow(dead_code)]
pub type UnusedMlpCheck = MlpModel;
