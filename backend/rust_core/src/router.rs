use std::{
    cmp::Ordering,
    collections::{BinaryHeap, HashSet},
};

use serde::Serialize;

use crate::graph::{BinaryGraph, LiveEdgeCache};
use crate::mlp::MlpModel;

#[derive(Copy, Clone, PartialEq)]
struct AStarNode {
    f_score: f64,
    g_score: f64,
    node: usize,
}

impl Eq for AStarNode {}
impl Ord for AStarNode {
    fn cmp(&self, other: &Self) -> Ordering {
        other.f_score.partial_cmp(&self.f_score).unwrap_or(Ordering::Equal)
    }
}
impl PartialOrd for AStarNode {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

#[derive(Serialize)]
pub struct RouteOption {
    pub kind: String,
    pub eta_min: u32,
    pub distance_km: f64,
    pub max_water_cm: i32,
    pub flooded_segments: u32,
    pub avg_congestion: f64,
    pub coordinates: Vec<[f64; 2]>,
    pub segment_congestion: Vec<f64>,
}

#[inline]
pub fn vehicle_clearance_cm(vehicle: &str) -> i32 {
    match vehicle {
        "walk" => 15,
        "moto" => 12,
        "tuk" => 18,
        "car" => 25,
        "truck" => 38,
        _ => 12,
    }
}

#[inline]
fn max_vehicle_speed_mps(vehicle: &str) -> f64 {
    match vehicle {
        "walk" => 5.5 / 3.6,
        "truck" => 42.0 / 3.6,
        "car" => 56.0 / 3.6,
        _ => 48.0 / 3.6,
    }
}

#[inline]
fn vehicle_size(vehicle: &str) -> f64 {
    match vehicle {
        "walk" => 0.0,
        "moto" => 0.25,
        "tuk" => 0.50,
        "car" => 0.75,
        "truck" => 1.0,
        _ => 0.25,
    }
}

#[inline]
fn hw_features(hw_id: u8) -> (f64, f64) {
    match hw_id {
        0 => (1.00, 0.0),  // motorway
        1 => (0.92, 0.0),  // trunk
        2 => (0.82, 0.0),  // primary
        3 => (0.68, 0.0),  // secondary
        4 => (0.55, 0.15), // tertiary
        5 => (0.42, 0.50), // unclassified
        6 => (0.38, 0.55), // residential
        7 => (0.28, 0.85), // living_street
        8 => (0.25, 0.90), // service
        9 => (0.20, 0.95), // track
        10 => (0.12, 1.00), // path
        11 => (0.15, 1.00), // footway
        12 => (0.15, 1.00), // pedestrian
        _ => (0.38, 0.50),
    }
}

#[inline]
fn vehicle_can_traverse(vehicle: &str, hw_id: u8) -> bool {
    match vehicle {
        "walk" => true,
        "moto" => hw_id <= 10, // all roads + residential lanes + service alleys + tracks + paths
        "tuk" => hw_id <= 9,   // motorized roads + service alleys
        "car" => hw_id <= 8,   // main + residential + service access
        "truck" => hw_id <= 6 || hw_id == 8, // avoids narrow living_street/track/footway
        _ => hw_id <= 9,
    }
}

#[inline]
fn approx_dist_m(lat1: f64, lng1: f64, lat2: f64, lng2: f64) -> f64 {
    let dy = (lat2 - lat1) * 111_132.0;
    let dx = (lng2 - lng1) * 108_880.0;
    (dx * dx + dy * dy).sqrt()
}

#[inline]
fn bearing_deg(lat1: f64, lng1: f64, lat2: f64, lng2: f64) -> f64 {
    let dy = (lat2 - lat1) * 111_132.0;
    let dx = (lng2 - lng1) * 108_880.0;
    dx.atan2(dy).to_degrees()
}

#[inline]
fn turn_penalty_sec(prev_bearing: f64, next_bearing: f64, vehicle: &str) -> f64 {
    let mut delta = next_bearing - prev_bearing;
    while delta > 180.0 {
        delta -= 360.0;
    }
    while delta < -180.0 {
        delta += 360.0;
    }
    let abs_d = delta.abs();
    if abs_d < 25.0 {
        return 0.0;
    }
    if abs_d >= 150.0 {
        return match vehicle {
            "walk" => 0.5,
            "moto" => 20.0,
            "tuk" => 40.0,
            _ => 85.0,
        };
    }
    if delta < 0.0 {
        match vehicle {
            "walk" => 0.4,
            "moto" => 3.5,
            "tuk" => 7.5,
            "car" => 11.5,
            _ => 16.0,
        }
    } else {
        match vehicle {
            "walk" => 0.2,
            "moto" => 1.5,
            "tuk" => 3.5,
            "car" => 5.0,
            _ => 7.5,
        }
    }
}

fn nearest_accessible_node(graph: &BinaryGraph, lat: f64, lng: f64, vehicle: &str) -> usize {
    let comp = match vehicle {
        "walk" => &graph.comp_walk,
        "moto" => &graph.comp_moto,
        "tuk" => &graph.comp_tuk,
        "car" => &graph.comp_car,
        "truck" => &graph.comp_truck,
        _ => &graph.comp_tuk,
    };

    let mut best_idx = 0;
    let mut best_d2 = f64::INFINITY;
    for (i, n) in graph.nodes.iter().enumerate() {
        if !comp[i] || graph.adj[i].len() < 2 {
            continue;
        }
        let ok = graph.adj[i].iter().any(|&(_, eidx, is_rev)| {
            let e = &graph.edges[eidx];
            if is_rev && e.oneway && vehicle != "walk" {
                return false;
            }
            vehicle_can_traverse(vehicle, e.hw_id)
        });
        if !ok {
            continue;
        }
        let d2 = (n[0] - lat).powi(2) + (n[1] - lng).powi(2);
        if d2 < best_d2 {
            best_d2 = d2;
            best_idx = i;
        }
    }
    best_idx
}

#[allow(clippy::too_many_arguments)]
fn run_astar(
    graph: &BinaryGraph,
    cache: &LiveEdgeCache,
    route_cost_mlp: &MlpModel,
    start: usize,
    goal: usize,
    vehicle: &str,
    step: usize,
    avoid_flood: bool,
    kind_label: &str,
    penalized_edges: Option<&HashSet<usize>>,
    penalty_mult: f64,
) -> Option<(RouteOption, Vec<usize>)> {
    let n = graph.nodes.len();
    let edge_count = cache.edge_count;
    let step_off = step.min(4) * edge_count;
    let goal_pt = graph.nodes[goal];
    let max_spd = max_vehicle_speed_mps(vehicle);
    let clearance = vehicle_clearance_cm(vehicle);
    let v_size = vehicle_size(vehicle);
    let is_walk = vehicle == "walk";
    let avoid_flag = if avoid_flood { 1.0 } else { 0.0 };

    let mut g_best = vec![f64::INFINITY; n];
    let mut prev: Vec<Option<(usize, usize)>> = vec![None; n];
    let mut heap = BinaryHeap::with_capacity(2048);

    g_best[start] = 0.0;
    let h0 = approx_dist_m(graph.nodes[start][0], graph.nodes[start][1], goal_pt[0], goal_pt[1]) / max_spd;
    heap.push(AStarNode { f_score: h0, g_score: 0.0, node: start });

    while let Some(AStarNode { g_score, node, .. }) = heap.pop() {
        if node == goal {
            break;
        }
        if g_score > g_best[node] {
            continue;
        }
        let cur_pt = graph.nodes[node];
        let incoming = prev[node].map(|(p, eidx)| {
            let p_pt = graph.nodes[p];
            (bearing_deg(p_pt[0], p_pt[1], cur_pt[0], cur_pt[1]), graph.edges[eidx].hw_id)
        });

        for &(next, edge_idx, is_rev) in &graph.adj[node] {
            let edge = &graph.edges[edge_idx];
            if !is_walk && is_rev && edge.oneway {
                continue;
            }
            if !vehicle_can_traverse(vehicle, edge.hw_id) {
                continue;
            }

            let cache_i = step_off + edge_idx;
            let flood_cm = cache.flood_cm[cache_i] as i32;
            let cong = cache.congestion[cache_i] as f64;
            let (hw_rank, is_narrow) = hw_features(edge.hw_id);

            let pred_log = route_cost_mlp.predict_scalar(&[
                hw_rank,
                is_narrow,
                edge.elev_m,
                edge.dep_m,
                edge.cbd_km,
                edge.speed_kmh,
                cong,
                flood_cm as f64,
                v_size,
                avoid_flag,
            ]);
            let sec_per_100m = pred_log.exp_m1().clamp(4.0, 650.0);
            let mut weight = (edge.len_m / 100.0) * sec_per_100m;

            if let Some((prev_b, prev_hw_id)) = incoming {
                let next_pt = graph.nodes[next];
                let next_b = bearing_deg(cur_pt[0], cur_pt[1], next_pt[0], next_pt[1]);
                weight += turn_penalty_sec(prev_b, next_b, vehicle);
                if (vehicle == "car" || vehicle == "truck")
                    && prev_hw_id <= 3
                    && matches!(edge.hw_id, 6 | 7 | 8)
                {
                    weight += 10.0;
                }
            }

            if avoid_flood && flood_cm >= clearance {
                weight *= 4.5;
            }

            if let Some(pen) = penalized_edges {
                if pen.contains(&edge_idx) {
                    weight *= penalty_mult;
                }
            }

            let next_g = g_score + weight;
            if next_g < g_best[next] {
                g_best[next] = next_g;
                prev[next] = Some((node, edge_idx));
                let next_pt = graph.nodes[next];
                let h = approx_dist_m(next_pt[0], next_pt[1], goal_pt[0], goal_pt[1]) / max_spd;
                heap.push(AStarNode {
                    f_score: next_g + h,
                    g_score: next_g,
                    node: next,
                });
            }
        }
    }

    if !g_best[goal].is_finite() {
        return None;
    }

    let mut path_nodes = vec![goal];
    let mut used_edges = Vec::new();
    let mut seg_congestions = Vec::new();
    let mut total_m = 0.0;
    let mut total_sec = 0.0;
    let mut max_water = 0;
    let mut flooded_segs = 0;
    let mut cur = goal;

    while let Some((p, edge_idx)) = prev[cur] {
        let edge = &graph.edges[edge_idx];
        let cache_i = step_off + edge_idx;
        let flood_cm = cache.flood_cm[cache_i] as i32;
        let cong = cache.congestion[cache_i] as f64;
        let speed_ratio = cache.speed_ratio[cache_i] as f64;
        let base_kmh = if is_walk { 5.0 } else { edge.speed_kmh };
        let eff_speed_mps = (base_kmh * speed_ratio).max(4.5) / 3.6;
        total_m += edge.len_m;
        total_sec += edge.len_m / eff_speed_mps;
        if flood_cm > max_water {
            max_water = flood_cm;
        }
        if flood_cm >= clearance {
            flooded_segs += 1;
        }
        used_edges.push(edge_idx);
        seg_congestions.push((cong * 100.0).round() / 100.0);
        path_nodes.push(p);
        cur = p;
    }
    path_nodes.reverse();
    used_edges.reverse();
    seg_congestions.reverse();

    let avg_congestion = if seg_congestions.is_empty() {
        0.0
    } else {
        ((seg_congestions.iter().sum::<f64>() / seg_congestions.len() as f64) * 100.0).round() / 100.0
    };

    let coordinates: Vec<[f64; 2]> = path_nodes
        .into_iter()
        .map(|idx| {
            let pt = graph.nodes[idx];
            [pt[1], pt[0]]
        })
        .collect();

    Some((
        RouteOption {
            kind: kind_label.to_string(),
            eta_min: ((total_sec / 60.0).ceil() as u32).max(1),
            distance_km: ((total_m / 1000.0) * 100.0).round() / 100.0,
            max_water_cm: max_water,
            flooded_segments: flooded_segs,
            avg_congestion,
            coordinates,
            segment_congestion: seg_congestions,
        },
        used_edges,
    ))
}

fn edge_overlap_ratio(candidate: &[usize], existing: &HashSet<usize>) -> f64 {
    if candidate.is_empty() {
        return 1.0;
    }
    let shared = candidate.iter().filter(|e| existing.contains(e)).count();
    (shared as f64) / (candidate.len() as f64)
}

#[allow(clippy::too_many_arguments)]
pub fn plan_routes_inner(
    graph: &BinaryGraph,
    cache: &LiveEdgeCache,
    route_cost_mlp: &MlpModel,
    origin_lat: f64,
    origin_lng: f64,
    dest_lat: f64,
    dest_lng: f64,
    vehicle: &str,
    step: usize,
) -> Vec<RouteOption> {
    let start = nearest_accessible_node(graph, origin_lat, origin_lng, vehicle);
    let goal = nearest_accessible_node(graph, dest_lat, dest_lng, vehicle);
    let mut out = Vec::new();
    let mut penalty_set = HashSet::new();
    let mut route_edge_sets: Vec<HashSet<usize>> = Vec::new();
    let mut base_dist_km = 0.0_f64;

    if let Some((dry, used)) = run_astar(
        graph,
        cache,
        route_cost_mlp,
        start,
        goal,
        vehicle,
        step,
        true,
        "dry",
        None,
        1.0,
    ) {
        base_dist_km = dry.distance_km.max(0.15);
        let set1: HashSet<usize> = used.iter().copied().collect();
        if used.len() > 6 {
            for &e in &used[2..used.len() - 2] {
                penalty_set.insert(e);
            }
        }
        route_edge_sets.push(set1);
        out.push(dry);
    }

    let pen1 = if penalty_set.is_empty() { None } else { Some(&penalty_set) };
    if let Some((fast, used2)) = run_astar(
        graph,
        cache,
        route_cost_mlp,
        start,
        goal,
        vehicle,
        step,
        false,
        "fast",
        pen1,
        1.52,
    ) {
        let max_overlap = route_edge_sets
            .iter()
            .map(|s| edge_overlap_ratio(&used2, s))
            .fold(0.0_f64, f64::max);
        let detour_ok = fast.distance_km <= base_dist_km * 1.48 + 0.4;
        if max_overlap < 0.72 && detour_ok {
            let set2: HashSet<usize> = used2.iter().copied().collect();
            if used2.len() > 6 {
                for &e in &used2[2..used2.len() - 2] {
                    penalty_set.insert(e);
                }
            }
            route_edge_sets.push(set2);
            out.push(fast);
        }
    }

    if out.len() >= 2 {
        let pen2 = if penalty_set.is_empty() { None } else { Some(&penalty_set) };
        if let Some((alt, used3)) = run_astar(
            graph,
            cache,
            route_cost_mlp,
            start,
            goal,
            vehicle,
            step,
            true,
            "alt",
            pen2,
            1.72,
        ) {
            let max_overlap = route_edge_sets
                .iter()
                .map(|s| edge_overlap_ratio(&used3, s))
                .fold(0.0_f64, f64::max);
            let detour_ok = alt.distance_km <= base_dist_km * 1.55 + 0.5;
            if max_overlap < 0.72 && detour_ok {
                out.push(alt);
            }
        }
    }

    out
}
