"""Stage 4: ESA WorldCover v200 (2021, 10 m) road-buffer land-cover features.

Uses Google Earth Engine (ESA/WorldCover/v200) when authenticated with a registered
project, and falls back to ESA's official WorldCover v200 10 m Cloud-Optimized
GeoTIFFs on AWS Open Data (streaming only the Phnom Penh window via /vsicurl/).
"""

from __future__ import annotations

import math

import geopandas as gpd
import numpy as np
import pandas as pd
import rasterio
from rasterio.features import geometry_mask
from rasterio.merge import merge
from rasterio.warp import Resampling, calculate_default_transform, reproject
from rasterio.windows import from_bounds

from src.boundaries import fetch_phnom_penh_boundary
from src.config import (
    DEFAULT_ROAD_BUFFER_M,
    METRIC_CRS,
    PROCESSED_DIR,
    PROJECT_ROOT,
    WGS84_CRS,
    WORLDCOVER_FEATURES_CSV,
    ensure_directories,
    setup_logging,
    update_metadata,
    utc_now_iso,
)
from src.gee_utils import init_earth_engine

logger = setup_logging()

WORLDCOVER_ASSET_ID = "ESA/WorldCover/v200"
WORLDCOVER_YEAR = 2021
WORLDCOVER_BAND = "Map"
WORLDCOVER_COG_BASE = "https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map"
WORLDCOVER_LOCAL_CLIP = PROCESSED_DIR / "worldcover_v200_phnom_penh.tif"
WORLDCOVER_NODATA = 0

WORLDCOVER_CLASSES = {
    10: "Tree cover",
    20: "Shrubland",
    30: "Grassland",
    40: "Cropland",
    50: "Built-up",
    60: "Bare / sparse vegetation",
    70: "Snow and ice",
    80: "Permanent water bodies",
    90: "Herbaceous wetland",
    95: "Mangroves",
    100: "Moss and lichen",
}
VEGETATION_CLASS_CODES = (10, 20, 30, 40, 90, 95)


def _worldcover_tile_urls(bounds: tuple[float, float, float, float]) -> list[str]:
    """Return official ESA WorldCover v200 3x3 deg COG URLs intersecting bounds."""
    west, south, east, north = bounds
    lat_start = int(math.floor(south / 3.0) * 3)
    lat_end = int(math.floor(north / 3.0) * 3)
    lon_start = int(math.floor(west / 3.0) * 3)
    lon_end = int(math.floor(east / 3.0) * 3)

    urls: list[str] = []
    for lat in range(lat_start, lat_end + 1, 3):
        for lon in range(lon_start, lon_end + 1, 3):
            ns = f"N{lat:02d}" if lat >= 0 else f"S{abs(lat):02d}"
            ew = f"E{lon:03d}" if lon >= 0 else f"W{abs(lon):03d}"
            tile = f"{ns}{ew}"
            urls.append(f"/vsicurl/{WORLDCOVER_COG_BASE}/ESA_WorldCover_10m_2021_v200_{tile}_Map.tif")
    return urls


def _extract_via_gee(
    roads_gdf: gpd.GeoDataFrame,
    buffer_m: float,
    batch_size: int,
    ee_project: str | None,
) -> pd.DataFrame:
    """Run server-side WorldCover v200 reductions in Google Earth Engine."""
    ee = init_earth_engine(project=ee_project)

    collection = ee.ImageCollection(WORLDCOVER_ASSET_ID)
    image = collection.filterDate("2021-01-01", "2022-01-01").first()
    if image is None:
        raise RuntimeError(f"Asset {WORLDCOVER_ASSET_ID} returned no image for year {WORLDCOVER_YEAR}.")

    band_names = image.bandNames().getInfo()
    if WORLDCOVER_BAND not in band_names:
        raise RuntimeError(f"Expected band {WORLDCOVER_BAND!r} in {WORLDCOVER_ASSET_ID}, found {band_names}.")

    wc_map = image.select(WORLDCOVER_BAND)
    roads_buffered = roads_gdf[["road_segment_id", "geometry"]].to_crs(METRIC_CRS).copy()
    roads_buffered["geometry"] = roads_buffered.geometry.buffer(buffer_m)
    roads_buffered = roads_buffered.to_crs(WGS84_CRS)

    records = []
    total = len(roads_buffered)
    logger.info("Running GEE WorldCover v200 reductions for %d roads (buffer=%.1f m)...", total, buffer_m)

    for start in range(0, total, batch_size):
        chunk = roads_buffered.iloc[start : start + batch_size]
        features = [
            ee.Feature(ee.Geometry(row.geometry.__geo_interface__), {"road_segment_id": row.road_segment_id})
            for row in chunk.itertuples(index=False)
        ]
        reduced = wc_map.reduceRegions(
            collection=ee.FeatureCollection(features),
            reducer=ee.Reducer.frequencyHistogram(),
            scale=10,
        ).getInfo()

        for feat in reduced.get("features", []):
            props = feat.get("properties", {})
            hist = props.get("histogram") or {}
            total_px = sum(float(v) for v in hist.values()) if hist else 0.0
            if total_px > 0:
                builtup_pct = 100.0 * float(hist.get("50", 0.0)) / total_px
                water_pct = 100.0 * float(hist.get("80", 0.0)) / total_px
                veg_px = sum(float(hist.get(str(code), 0.0)) for code in VEGETATION_CLASS_CODES)
                veg_pct = 100.0 * veg_px / total_px
            else:
                builtup_pct = np.nan
                water_pct = np.nan
                veg_pct = np.nan

            records.append(
                {
                    "road_segment_id": props["road_segment_id"],
                    "builtup_percentage": builtup_pct,
                    "water_percentage": water_pct,
                    "vegetation_percentage": veg_pct,
                }
            )

    return pd.DataFrame(records)


def _download_worldcover_clip(boundary_gdf: gpd.GeoDataFrame, refresh: bool = False) -> None:
    """Stream only the Phnom Penh window from ESA WorldCover v200 AWS COGs and reproject to EPSG:32648."""
    if WORLDCOVER_LOCAL_CLIP.exists() and not refresh:
        logger.info("Using cached WorldCover clip %s.", WORLDCOVER_LOCAL_CLIP)
        return

    boundary_wgs = boundary_gdf.to_crs(WGS84_CRS)
    boundary_metric = boundary_gdf.to_crs(METRIC_CRS)
    bounds_wgs = tuple(float(v) for v in boundary_wgs.total_bounds)
    urls = _worldcover_tile_urls(bounds_wgs)
    logger.info("Streaming ESA WorldCover v200 10 m COG window for Phnom Penh (%d tiles)...", len(urls))

    datasets = [rasterio.open(u) for u in urls]
    try:
        mosaic, src_transform = merge(datasets, bounds=bounds_wgs)
        src_crs = datasets[0].crs
    finally:
        for ds in datasets:
            ds.close()

    minx, miny, maxx, maxy = boundary_metric.total_bounds
    dst_transform, dst_width, dst_height = calculate_default_transform(
        src_crs,
        METRIC_CRS,
        mosaic.shape[2],
        mosaic.shape[1],
        *bounds_wgs,
        resolution=(10.0, 10.0),
    )
    col_start, row_start = ~dst_transform * (minx, maxy)
    col_end, row_end = ~dst_transform * (maxx, miny)
    c0 = max(0, int(np.floor(col_start)) - 2)
    r0 = max(0, int(np.floor(row_start)) - 2)
    c1 = min(dst_width, int(np.ceil(col_end)) + 2)
    r1 = min(dst_height, int(np.ceil(row_end)) + 2)
    dst_transform = dst_transform * rasterio.Affine.translation(c0, r0)
    dst_width = c1 - c0
    dst_height = r1 - r0

    dst_arr = np.full((dst_height, dst_width), WORLDCOVER_NODATA, dtype=np.uint8)
    reproject(
        source=mosaic[0],
        destination=dst_arr,
        src_transform=src_transform,
        src_crs=src_crs,
        src_nodata=WORLDCOVER_NODATA,
        dst_transform=dst_transform,
        dst_crs=METRIC_CRS,
        dst_nodata=WORLDCOVER_NODATA,
        resampling=Resampling.nearest,
    )

    outside = geometry_mask(
        boundary_metric.geometry,
        out_shape=(dst_height, dst_width),
        transform=dst_transform,
        invert=False,
    )
    dst_arr[outside] = WORLDCOVER_NODATA

    with rasterio.open(
        WORLDCOVER_LOCAL_CLIP,
        "w",
        driver="GTiff",
        height=dst_height,
        width=dst_width,
        count=1,
        dtype=np.uint8,
        crs=METRIC_CRS,
        transform=dst_transform,
        nodata=WORLDCOVER_NODATA,
        compress="deflate",
    ) as dst:
        dst.write(dst_arr, 1)

    logger.info(
        "Saved clipped WorldCover v200 raster %s (shape=%dx%d, %s bytes).",
        WORLDCOVER_LOCAL_CLIP,
        dst_height,
        dst_width,
        f"{WORLDCOVER_LOCAL_CLIP.stat().st_size:,}",
    )


def _extract_via_official_cog(
    roads_gdf: gpd.GeoDataFrame,
    buffer_m: float,
    refresh: bool = False,
) -> pd.DataFrame:
    """Compute road-buffer WorldCover class percentages from the clipped official v200 COG."""
    boundary_gdf = fetch_phnom_penh_boundary(refresh=False)
    _download_worldcover_clip(boundary_gdf, refresh=refresh)

    with rasterio.open(WORLDCOVER_LOCAL_CLIP) as src:
        wc_arr = src.read(1)
        transform = src.transform
        height, width = wc_arr.shape

    roads_metric = roads_gdf[["road_segment_id", "geometry"]].to_crs(METRIC_CRS)
    buffered_geoms = list(roads_metric.geometry.buffer(buffer_m))

    builtup_vals: list[float] = []
    water_vals: list[float] = []
    veg_vals: list[float] = []

    logger.info("Computing 10 m WorldCover v200 stats for %d road buffers (buffer=%.1f m)...", len(buffered_geoms), buffer_m)
    for geom in buffered_geoms:
        if geom is None or geom.is_empty:
            builtup_vals.append(np.nan)
            water_vals.append(np.nan)
            veg_vals.append(np.nan)
            continue

        minx, miny, maxx, maxy = geom.bounds
        win = from_bounds(minx, miny, maxx, maxy, transform=transform)
        r0 = max(0, int(np.floor(win.row_off)))
        c0 = max(0, int(np.floor(win.col_off)))
        r1 = min(height, int(np.ceil(win.row_off + win.height)))
        c1 = min(width, int(np.ceil(win.col_off + win.width)))

        if r1 <= r0 or c1 <= c0:
            builtup_vals.append(np.nan)
            water_vals.append(np.nan)
            veg_vals.append(np.nan)
            continue

        sub_arr = wc_arr[r0:r1, c0:c1]
        sub_transform = transform * rasterio.Affine.translation(c0, r0)
        inside_mask = geometry_mask(
            [geom],
            out_shape=sub_arr.shape,
            transform=sub_transform,
            invert=True,
            all_touched=True,
        )
        px = sub_arr[inside_mask]
        px = px[px != WORLDCOVER_NODATA]
        total_px = px.size
        if total_px == 0:
            builtup_vals.append(np.nan)
            water_vals.append(np.nan)
            veg_vals.append(np.nan)
            continue

        builtup_vals.append(100.0 * float(np.sum(px == 50)) / total_px)
        water_vals.append(100.0 * float(np.sum(px == 80)) / total_px)
        veg_vals.append(100.0 * float(np.sum(np.isin(px, VEGETATION_CLASS_CODES))) / total_px)

    return pd.DataFrame(
        {
            "road_segment_id": roads_metric["road_segment_id"].values,
            "builtup_percentage": builtup_vals,
            "water_percentage": water_vals,
            "vegetation_percentage": veg_vals,
        }
    )


def extract_worldcover_features(
    roads_gdf: gpd.GeoDataFrame,
    buffer_m: float = DEFAULT_ROAD_BUFFER_M,
    batch_size: int = 500,
    ee_project: str | None = None,
    refresh: bool = False,
) -> pd.DataFrame:
    """Extract WorldCover v200 class percentages via GEE, or official ESA AWS COG fallback."""
    ensure_directories()
    if WORLDCOVER_FEATURES_CSV.exists() and not refresh:
        df = pd.read_csv(WORLDCOVER_FEATURES_CSV)
        logger.info("Using cached WorldCover road features %s (%d rows).", WORLDCOVER_FEATURES_CSV, len(df))
        return df

    access_method = "Google Earth Engine (ESA/WorldCover/v200)"
    try:
        df = _extract_via_gee(roads_gdf, buffer_m=buffer_m, batch_size=batch_size, ee_project=ee_project)
    except Exception as gee_exc:
        logger.warning(
            "GEE WorldCover unavailable (%s); falling back to official ESA WorldCover v200 10 m AWS COGs.",
            gee_exc,
        )
        access_method = "Official ESA WorldCover v200 10 m AWS Open Data COGs (/vsicurl/)"
        df = _extract_via_official_cog(roads_gdf, buffer_m=buffer_m, refresh=refresh)

    df.to_csv(WORLDCOVER_FEATURES_CSV, index=False)

    update_metadata(
        "worldcover",
        {
            "dataset": WORLDCOVER_ASSET_ID,
            "access_method": access_method,
            "year": WORLDCOVER_YEAR,
            "band": WORLDCOVER_BAND,
            "resolution_m": 10,
            "buffer_m": buffer_m,
            "class_legend_verified": WORLDCOVER_CLASSES,
            "vegetation_classes_included": list(VEGETATION_CLASS_CODES),
            "retrieved_utc": utc_now_iso(),
            "output_path": str(WORLDCOVER_FEATURES_CSV.relative_to(PROJECT_ROOT)),
            "limitations": "WorldCover is a land-cover classification, not a direct measurement of surface imperviousness.",
            "licence": "CC-BY 4.0 (ESA WorldCover consortium)",
        },
    )
    logger.info("Saved WorldCover features for %d roads to %s.", len(df), WORLDCOVER_FEATURES_CSV)
    return df


if __name__ == "__main__":
    from src.config import OSM_ROADS_PATH

    extract_worldcover_features(gpd.read_file(OSM_ROADS_PATH))
