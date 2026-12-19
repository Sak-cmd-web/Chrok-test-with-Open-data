# Plov Chrok Data Validation Report

Generated (UTC): `2026-12-19T07:53:54Z`

## 1. Study Area & Vector Counts
- Boundary file: `data/boundaries/phnom_penh_boundary.gpkg` (`EPSG:32648` area: 688.50 km2)
- Drivable road segments: `89,904`
- Waterways (rivers, canals, streams, drains, ditches): `439`
- Waterbodies: `2,260`

## 2. Integrity Checks
- Unique `road_segment_id`: `True`
- All road geometries valid and non-empty: `True`
- All road segments within Phnom Penh boundary (1 m tolerance): `True`
- Slope values in `[0, 90]` degrees: `True`
- Distance features non-negative (metres): `True`
- Land-cover percentages in `[0, 100]` (when populated): `True`
- Flood labels fabricated: `False` (no verified flood observation labels available yet)

## 3. Processed Raster Validation (`EPSG:32648`, 30 m)
| Raster | Shape | Nodata | Min | Max | Mean |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `copernicus_elevation` | `1163x1153` | `-9999.0` | -26.042 | 91.726 | 10.811 |
| `fabdem_elevation` | `1163x1153` | `-9999.0` | -25.176 | 89.766 | 10.177 |
| `copernicus_slope` | `1163x1153` | `-9999.0` | 0.0 | 25.969 | 1.061 |
| `fabdem_slope` | `1163x1153` | `-9999.0` | 0.0 | 25.762 | 0.412 |

## 4. Copernicus GLO-30 vs FABDEM Road-Level Comparison
- Road elevation mean (Copernicus vs FABDEM): `12.55 m` vs `11.18 m` (median diff Copernicus - FABDEM: `1.15 m`, mean diff: `1.37 m`)
- Road slope mean (Copernicus vs FABDEM): `1.24°` vs `0.32°` (mean diff: `0.92°`)

## 5. Missing-Value Percentage per Feature
| Column | Missing (%) |
| :--- | :--- |
| `road_segment_id` | `0.00%` |
| `osm_id` | `0.00%` |
| `road_name` | `79.05%` |
| `road_class` | `0.00%` |
| `lanes` | `95.68%` |
| `oneway` | `0.00%` |
| `road_length_m` | `0.00%` |
| `buffer_m` | `0.00%` |
| `copernicus_elevation_mean_m` | `0.00%` |
| `copernicus_elevation_min_m` | `0.00%` |
| `copernicus_elevation_max_m` | `0.00%` |
| `copernicus_slope_mean_deg` | `0.02%` |
| `fabdem_elevation_mean_m` | `0.00%` |
| `fabdem_elevation_min_m` | `0.00%` |
| `fabdem_elevation_max_m` | `0.00%` |
| `fabdem_slope_mean_deg` | `0.02%` |
| `distance_to_river_m` | `0.00%` |
| `distance_to_canal_m` | `0.00%` |
| `distance_to_any_waterway_m` | `0.00%` |
| `distance_to_waterbody_m` | `0.00%` |
| `builtup_percentage` | `0.00%` |
| `water_percentage` | `0.00%` |
| `vegetation_percentage` | `0.00%` |
| `flow_accumulation_mean` | `0.00%` |
| `flow_accumulation_max` | `0.00%` |

## 6. Failed / Unavailable Data Sources
- None

## 7. Maps Generated
- `logs/map_roads_fabdem_elevation.png`
- `logs/map_roads_builtup_coverage.png`
