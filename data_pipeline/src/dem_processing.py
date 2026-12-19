"""Stage 3: Validate local Copernicus & FABDEM rasters, reproject to EPSG:32648, clip, and compute slope."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import geopandas as gpd
import numpy as np
import rasterio
from rasterio.features import geometry_mask
from rasterio.warp import Resampling, calculate_default_transform, reproject

from src.boundaries import fetch_phnom_penh_boundary
from src.config import (
    EXISTING_COPERNICUS_DSM,
    EXISTING_FABDEM_ELEV,
    EXISTING_FABDEM_RAW_ELEV,
    EXISTING_FABDEM_SLOPE,
    METRIC_CRS,
    NODATA_VALUE,
    PROC_COPERNICUS_ELEV,
    PROC_COPERNICUS_SLOPE,
    PROC_FABDEM_ELEV,
    PROC_FABDEM_SLOPE,
    PROJECT_ROOT,
    TARGET_PIXEL_SIZE_M,
    ensure_directories,
    setup_logging,
    update_metadata,
    utc_now_iso,
)

logger = setup_logging()


def inspect_raster(path: Path) -> dict[str, Any]:
    """Inspect a GeoTIFF and return CRS, shape, nodata, and outlier diagnostics."""
    if not path.exists():
        raise FileNotFoundError(f"Expected local DEM raster not found: {path}")

    with rasterio.open(path) as src:
        arr = src.read(1).astype(np.float64)
        mask = np.isfinite(arr)
        if src.nodata is not None:
            mask &= arr != src.nodata
        valid = arr[mask]
        extreme_count = int(np.sum(np.abs(valid) > 1e5))
        clean = valid[np.abs(valid) <= 1e5]

        return {
            "path": str(path.relative_to(PROJECT_ROOT)),
            "crs": str(src.crs),
            "shape": [int(src.height), int(src.width)],
            "resolution": [float(src.res[0]), float(src.res[1])],
            "nodata": None if src.nodata is None else float(src.nodata),
            "extreme_sentinel_pixels": extreme_count,
            "clean_min": round(float(clean.min()), 3) if clean.size else None,
            "clean_max": round(float(clean.max()), 3) if clean.size else None,
            "clean_mean": round(float(clean.mean()), 3) if clean.size else None,
        }


def _reproject_and_clip_dem(
    src_path: Path,
    dst_path: Path,
    boundary_metric: gpd.GeoDataFrame,
    target_grid: dict[str, Any] | None = None,
    refresh: bool = False,
) -> dict[str, Any]:
    """Reproject a DEM to EPSG:32648 (30 m), mask extreme/nodata values, and clip to boundary."""
    if dst_path.exists() and not refresh:
        logger.info("Using cached processed elevation raster %s.", dst_path)
        with rasterio.open(dst_path) as dst:
            return {
                "transform": dst.transform,
                "width": dst.width,
                "height": dst.height,
            }

    with rasterio.open(src_path) as src:
        raw = src.read(1).astype(np.float32)
        valid_mask = np.isfinite(raw) & (np.abs(raw) <= 1e5)
        if src.nodata is not None:
            valid_mask &= raw != src.nodata
        cleaned_src = np.where(valid_mask, raw, NODATA_VALUE).astype(np.float32)

        if target_grid is None:
            minx, miny, maxx, maxy = boundary_metric.total_bounds
            dst_transform, dst_width, dst_height = calculate_default_transform(
                src.crs,
                METRIC_CRS,
                src.width,
                src.height,
                *src.bounds,
                resolution=(TARGET_PIXEL_SIZE_M, TARGET_PIXEL_SIZE_M),
            )
            # Restrict output grid tightly to the boundary extent in metric CRS
            col_start, row_start = ~dst_transform * (minx, maxy)
            col_end, row_end = ~dst_transform * (maxx, miny)
            c0 = max(0, int(np.floor(col_start)) - 2)
            r0 = max(0, int(np.floor(row_start)) - 2)
            c1 = min(dst_width, int(np.ceil(col_end)) + 2)
            r1 = min(dst_height, int(np.ceil(row_end)) + 2)
            dst_transform = dst_transform * rasterio.Affine.translation(c0, r0)
            dst_width = c1 - c0
            dst_height = r1 - r0
        else:
            dst_transform = target_grid["transform"]
            dst_width = target_grid["width"]
            dst_height = target_grid["height"]

        dst_arr = np.full((dst_height, dst_width), NODATA_VALUE, dtype=np.float32)
        reproject(
            source=cleaned_src,
            destination=dst_arr,
            src_transform=src.transform,
            src_crs=src.crs,
            src_nodata=NODATA_VALUE,
            dst_transform=dst_transform,
            dst_crs=METRIC_CRS,
            dst_nodata=NODATA_VALUE,
            resampling=Resampling.bilinear,
        )

    outside_boundary = geometry_mask(
        boundary_metric.geometry,
        out_shape=(dst_height, dst_width),
        transform=dst_transform,
        invert=False,
    )
    dst_arr[outside_boundary] = NODATA_VALUE

    with rasterio.open(
        dst_path,
        "w",
        driver="GTiff",
        height=dst_height,
        width=dst_width,
        count=1,
        dtype=np.float32,
        crs=METRIC_CRS,
        transform=dst_transform,
        nodata=NODATA_VALUE,
        compress="deflate",
    ) as dst:
        dst.write(dst_arr, 1)

    valid_vals = dst_arr[dst_arr != NODATA_VALUE]
    logger.info(
        "Saved processed DEM %s (shape=%dx%d, valid_pixels=%d, min=%.2f m, max=%.2f m).",
        dst_path,
        dst_height,
        dst_width,
        int(valid_vals.size),
        float(valid_vals.min()),
        float(valid_vals.max()),
    )
    return {"transform": dst_transform, "width": dst_width, "height": dst_height}


def _compute_horn_slope(elev_path: Path, slope_path: Path, refresh: bool = False) -> None:
    """Calculate terrain slope in degrees using Horn's 3x3 gradient with strict nodata masking."""
    if slope_path.exists() and not refresh:
        logger.info("Using cached slope raster %s.", slope_path)
        return

    with rasterio.open(elev_path) as src:
        dem = src.read(1).astype(np.float64)
        transform = src.transform
        dx = abs(float(transform.a))
        dy = abs(float(transform.e))
        nodata = src.nodata if src.nodata is not None else NODATA_VALUE

    valid = np.isfinite(dem) & (dem != nodata)
    dem_clean = np.where(valid, dem, np.nan)

    # Horn's 3x3 window: a b c / d e f / g h i
    a = dem_clean[:-2, :-2]
    b = dem_clean[:-2, 1:-1]
    c = dem_clean[:-2, 2:]
    d = dem_clean[1:-1, :-2]
    f = dem_clean[1:-1, 2:]
    g = dem_clean[2:, :-2]
    h = dem_clean[2:, 1:-1]
    i = dem_clean[2:, 2:]

    dz_dx = ((c + 2.0 * f + i) - (a + 2.0 * d + g)) / (8.0 * dx)
    dz_dy = ((g + 2.0 * h + i) - (a + 2.0 * b + c)) / (8.0 * dy)
    slope_inner = np.degrees(np.arctan(np.hypot(dz_dx, dz_dy)))

    slope_full = np.full(dem.shape, NODATA_VALUE, dtype=np.float32)
    inner_valid = np.isfinite(slope_inner) & valid[1:-1, 1:-1]
    slope_full[1:-1, 1:-1] = np.where(inner_valid, slope_inner.astype(np.float32), NODATA_VALUE)

    with rasterio.open(
        slope_path,
        "w",
        driver="GTiff",
        height=dem.shape[0],
        width=dem.shape[1],
        count=1,
        dtype=np.float32,
        crs=METRIC_CRS,
        transform=transform,
        nodata=NODATA_VALUE,
        compress="deflate",
    ) as dst:
        dst.write(slope_full, 1)

    valid_slopes = slope_full[slope_full != NODATA_VALUE]
    logger.info(
        "Saved Horn 3x3 slope %s (valid_pixels=%d, min=%.2f deg, mean=%.2f deg, max=%.2f deg).",
        slope_path,
        int(valid_slopes.size),
        float(valid_slopes.min()),
        float(valid_slopes.mean()),
        float(valid_slopes.max()),
    )


def run_dem_processing(refresh: bool = False) -> dict[str, Any]:
    """Validate existing local DEMs, align to EPSG:32648 30 m grid, and compute slope."""
    ensure_directories()
    boundary_gdf = fetch_phnom_penh_boundary(refresh=False)
    boundary_metric = boundary_gdf.to_crs(METRIC_CRS)

    # Inspect raw local files first (never re-download)
    diagnostics = {
        "copernicus_glo30_dsm": inspect_raster(EXISTING_COPERNICUS_DSM),
        "fabdem_clean": inspect_raster(EXISTING_FABDEM_ELEV),
    }
    if EXISTING_FABDEM_RAW_ELEV.exists():
        diagnostics["fabdem_legacy_elevation_file"] = inspect_raster(EXISTING_FABDEM_RAW_ELEV)
    if EXISTING_FABDEM_SLOPE.exists():
        diagnostics["fabdem_legacy_slope_file"] = inspect_raster(EXISTING_FABDEM_SLOPE)

    # Use Copernicus GLO-30 as the master 30 m EPSG:32648 grid, and align FABDEM onto the exact same grid
    master_grid = _reproject_and_clip_dem(
        EXISTING_COPERNICUS_DSM,
        PROC_COPERNICUS_ELEV,
        boundary_metric,
        target_grid=None,
        refresh=refresh,
    )
    _reproject_and_clip_dem(
        EXISTING_FABDEM_ELEV,
        PROC_FABDEM_ELEV,
        boundary_metric,
        target_grid=master_grid,
        refresh=refresh,
    )

    _compute_horn_slope(PROC_COPERNICUS_ELEV, PROC_COPERNICUS_SLOPE, refresh=refresh)
    _compute_horn_slope(PROC_FABDEM_ELEV, PROC_FABDEM_SLOPE, refresh=refresh)

    processed_stats = {
        "copernicus_elevation": inspect_raster(PROC_COPERNICUS_ELEV),
        "fabdem_elevation": inspect_raster(PROC_FABDEM_ELEV),
        "copernicus_slope": inspect_raster(PROC_COPERNICUS_SLOPE),
        "fabdem_slope": inspect_raster(PROC_FABDEM_SLOPE),
    }

    update_metadata(
        "dem",
        {
            "processed_utc": utc_now_iso(),
            "metric_crs": METRIC_CRS,
            "target_resolution_m": TARGET_PIXEL_SIZE_M,
            "nodata_value": NODATA_VALUE,
            "slope_algorithm": "Horn (1981) 3x3 finite difference with strict nodata edge masking",
            "local_source_diagnostics": diagnostics,
            "processed_outputs": processed_stats,
            "sources": {
                "copernicus_glo30": {
                    "dataset": "Copernicus DEM GLO-30 (DGED/COG 30m)",
                    "vertical_datum": "EGM2008 orthometric height (m)",
                    "local_input": str(EXISTING_COPERNICUS_DSM.relative_to(PROJECT_ROOT)),
                    "licence": "Copernicus DEM Licence (ESA / Airbus)",
                },
                "fabdem": {
                    "dataset": "FABDEM v1-2 (Forest And Buildings removed Copernicus DEM)",
                    "vertical_datum": "EGM2008 bare-earth terrain height (m)",
                    "local_input": str(EXISTING_FABDEM_ELEV.relative_to(PROJECT_ROOT)),
                    "note": "Optional bare-earth comparison; legacy phnom_penh_elevation.tif had 1e20 fill values and phnom_penh_slope.tif had 90 deg edge artifacts, so both elevation and slope were cleanly reprocessed onto EPSG:32648.",
                    "licence": "CC-BY 4.0 (University of Bristol)",
                },
            },
        },
    )
    return processed_stats


if __name__ == "__main__":
    run_dem_processing()
