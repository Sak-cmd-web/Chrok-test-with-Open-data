"""Stage 7: Compute road-level terrain, water-proximity, and merged GEE features."""

from __future__ import annotations

import geopandas as gpd
import numpy as np
import pandas as pd
import rasterio
from rasterio.features import geometry_mask
from rasterio.windows import from_bounds
from shapely import STRtree

from src.config import (
    DEFAULT_ROAD_BUFFER_M,
    HYDROLOGY_FEATURES_CSV,
    METRIC_CRS,
    NODATA_VALUE,
    OSM_ROADS_PATH,
    OSM_WATERBODIES_PATH,
    OSM_WATERWAYS_PATH,
    PROC_COPERNICUS_ELEV,
    PROC_COPERNICUS_SLOPE,
    PROC_FABDEM_ELEV,
    PROC_FABDEM_SLOPE,
    PROJECT_ROOT,
    ROAD_FEATURES_CSV,
    ROAD_FEATURES_GPKG,
    WORLDCOVER_FEATURES_CSV,
    ensure_directories,
    setup_logging,
    update_metadata,
    utc_now_iso,
)

logger = setup_logging()


def _load_raster_in_memory(path) -> tuple[np.ndarray, rasterio.Affine, float]:
    """Load single-band raster array and replace nodata with NaN."""
    with rasterio.open(path) as src:
        arr = src.read(1).astype(np.float64)
        nodata = src.nodata if src.nodata is not None else NODATA_VALUE
        arr[arr == nodata] = np.nan
        return arr, src.transform, float(src.nodata if src.nodata is not None else NODATA_VALUE)


def _zonal_stats_multi_raster(
    buffered_geoms: list,
    transform: rasterio.Affine,
    shape: tuple[int, int],
    arrays: dict[str, np.ndarray],
) -> dict[str, dict[str, list[float]]]:
    """Compute zonal stats over shared-grid rasters, rasterizing each road buffer once."""
    height, width = shape
    out: dict[str, dict[str, list[float]]] = {
        "cop_elev": {"mean": [], "min": [], "max": []},
        "cop_slope": {"mean": []},
        "fab_elev": {"mean": [], "min": [], "max": []},
        "fab_slope": {"mean": []},
    }

    for geom in buffered_geoms:
        if geom is None or geom.is_empty:
            for key, stat_dict in out.items():
                for lst in stat_dict.values():
                    lst.append(np.nan)
            continue

        minx, miny, maxx, maxy = geom.bounds
        win = from_bounds(minx, miny, maxx, maxy, transform=transform)
        r0 = max(0, int(np.floor(win.row_off)))
        c0 = max(0, int(np.floor(win.col_off)))
        r1 = min(height, int(np.ceil(win.row_off + win.height)))
        c1 = min(width, int(np.ceil(win.col_off + win.width)))

        if r1 <= r0 or c1 <= c0:
            for stat_dict in out.values():
                for lst in stat_dict.values():
                    lst.append(np.nan)
            continue

        sub_shape = (r1 - r0, c1 - c0)
        sub_transform = transform * rasterio.Affine.translation(c0, r0)
        inside_mask = geometry_mask(
            [geom],
            out_shape=sub_shape,
            transform=sub_transform,
            invert=True,
            all_touched=True,
        )

        for key, arr in arrays.items():
            vals = arr[r0:r1, c0:c1][inside_mask]
            vals = vals[np.isfinite(vals)]
            if vals.size == 0:
                for lst in out[key].values():
                    lst.append(np.nan)
            else:
                if "mean" in out[key]:
                    out[key]["mean"].append(float(np.mean(vals)))
                if "min" in out[key]:
                    out[key]["min"].append(float(np.min(vals)))
                if "max" in out[key]:
                    out[key]["max"].append(float(np.max(vals)))

    return out


def _nearest_distances_m(road_geoms: list, target_gdf: gpd.GeoDataFrame) -> list[float]:
    """Compute Euclidean distance in metres from each road geometry to nearest target."""
    if target_gdf.empty:
        return [np.nan] * len(road_geoms)

    target_geoms = [g for g in target_gdf.geometry if g is not None and not g.is_empty]
    if not target_geoms:
        return [np.nan] * len(road_geoms)

    tree = STRtree(target_geoms)
    nearest_indices = tree.nearest(road_geoms)
    distances = [
        float(road_geom.distance(target_geoms[idx]))
        for road_geom, idx in zip(road_geoms, nearest_indices)
    ]
    return distances


def _inputs_are_newer() -> bool:
    """Return True if any upstream GEE/feature CSV is newer than ROAD_FEATURES_GPKG."""
    if not ROAD_FEATURES_GPKG.exists():
        return True
    target_mtime = ROAD_FEATURES_GPKG.stat().st_mtime
    for upstream in (WORLDCOVER_FEATURES_CSV, HYDROLOGY_FEATURES_CSV):
        if upstream.exists() and upstream.stat().st_mtime > target_mtime:
            return True
    return False


def build_road_features(buffer_m: float = DEFAULT_ROAD_BUFFER_M, refresh: bool = False) -> gpd.GeoDataFrame:
    """Join terrain, water proximity, and any available GEE features onto OSM road segments."""
    ensure_directories()
    if ROAD_FEATURES_GPKG.exists() and ROAD_FEATURES_CSV.exists() and not refresh and not _inputs_are_newer():
        gdf = gpd.read_file(ROAD_FEATURES_GPKG)
        logger.info("Using cached road feature dataset %s (%d rows).", ROAD_FEATURES_GPKG, len(gdf))
        return gdf

    roads = gpd.read_file(OSM_ROADS_PATH).to_crs(METRIC_CRS)
    waterways = gpd.read_file(OSM_WATERWAYS_PATH).to_crs(METRIC_CRS)
    waterbodies = gpd.read_file(OSM_WATERBODIES_PATH).to_crs(METRIC_CRS)

    logger.info("Computing road-level terrain features (buffer=%.1f m, CRS=%s)...", buffer_m, METRIC_CRS)
    buffered_geoms = list(roads.geometry.buffer(buffer_m))
    road_geoms = list(roads.geometry)

    cop_elev_arr, cop_elev_tf, _ = _load_raster_in_memory(PROC_COPERNICUS_ELEV)
    cop_slope_arr, _, _ = _load_raster_in_memory(PROC_COPERNICUS_SLOPE)
    fab_elev_arr, _, _ = _load_raster_in_memory(PROC_FABDEM_ELEV)
    fab_slope_arr, _, _ = _load_raster_in_memory(PROC_FABDEM_SLOPE)

    zonal = _zonal_stats_multi_raster(
        buffered_geoms,
        cop_elev_tf,
        cop_elev_arr.shape,
        {
            "cop_elev": cop_elev_arr,
            "cop_slope": cop_slope_arr,
            "fab_elev": fab_elev_arr,
            "fab_slope": fab_slope_arr,
        },
    )
    cop_elev_stats = zonal["cop_elev"]
    cop_slope_stats = zonal["cop_slope"]
    fab_elev_stats = zonal["fab_elev"]
    fab_slope_stats = zonal["fab_slope"]

    out = pd.DataFrame(
        {
            "road_segment_id": roads["road_segment_id"],
            "osm_id": roads["osm_id"],
            "road_name": roads["road_name"],
            "road_class": roads["road_class"],
            "lanes": roads["lanes"],
            "oneway": roads["oneway"],
            "road_length_m": roads.geometry.length.astype(float),
            "buffer_m": float(buffer_m),
            "copernicus_elevation_mean_m": cop_elev_stats["mean"],
            "copernicus_elevation_min_m": cop_elev_stats["min"],
            "copernicus_elevation_max_m": cop_elev_stats["max"],
            "copernicus_slope_mean_deg": cop_slope_stats["mean"],
            "fabdem_elevation_mean_m": fab_elev_stats["mean"],
            "fabdem_elevation_min_m": fab_elev_stats["min"],
            "fabdem_elevation_max_m": fab_elev_stats["max"],
            "fabdem_slope_mean_deg": fab_slope_stats["mean"],
        }
    )

    logger.info("Computing metric distances to OSM rivers, canals, waterways, and waterbodies...")
    rivers = waterways[waterways["waterway_type"] == "river"]
    canals = waterways[waterways["waterway_type"] == "canal"]

    out["distance_to_river_m"] = _nearest_distances_m(road_geoms, rivers)
    out["distance_to_canal_m"] = _nearest_distances_m(road_geoms, canals)
    out["distance_to_any_waterway_m"] = _nearest_distances_m(road_geoms, waterways)
    out["distance_to_waterbody_m"] = _nearest_distances_m(road_geoms, waterbodies)

    # Merge WorldCover and HydroSHEDS if GEE stages have been executed; leave NaN otherwise
    if WORLDCOVER_FEATURES_CSV.exists():
        wc = pd.read_csv(WORLDCOVER_FEATURES_CSV)
        out = out.merge(wc, on="road_segment_id", how="left")
    else:
        out["builtup_percentage"] = np.nan
        out["water_percentage"] = np.nan
        out["vegetation_percentage"] = np.nan

    if HYDROLOGY_FEATURES_CSV.exists():
        hy = pd.read_csv(HYDROLOGY_FEATURES_CSV)
        out = out.merge(hy, on="road_segment_id", how="left")
    else:
        out["flow_accumulation_mean"] = np.nan
        out["flow_accumulation_max"] = np.nan

    features_gdf = gpd.GeoDataFrame(out, geometry=roads.geometry.values, crs=METRIC_CRS)
    features_gdf.to_file(ROAD_FEATURES_GPKG, driver="GPKG")
    out.to_csv(ROAD_FEATURES_CSV, index=False)

    update_metadata(
        "road_features",
        {
            "generated_utc": utc_now_iso(),
            "crs": METRIC_CRS,
            "road_segment_count": int(len(features_gdf)),
            "zonal_method": f"{buffer_m} m metric road buffer with all_touched=True raster sampling",
            "distance_method": f"Euclidean nearest distance in metres ({METRIC_CRS})",
            "outputs": {
                "gpkg": str(ROAD_FEATURES_GPKG.relative_to(PROJECT_ROOT)),
                "csv": str(ROAD_FEATURES_CSV.relative_to(PROJECT_ROOT)),
            },
            "flood_labels_present": False,
            "note": "No flood_label column is fabricated; predictors are stored separately from future observed flood labels.",
        },
    )
    logger.info("Saved %d road feature rows to %s and %s.", len(features_gdf), ROAD_FEATURES_GPKG, ROAD_FEATURES_CSV)
    return features_gdf


if __name__ == "__main__":
    build_road_features()
