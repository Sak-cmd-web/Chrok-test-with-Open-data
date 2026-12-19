"""Stage 5: Verify HydroSHEDS flow accumulation in GEE and extract road-buffer statistics."""

from __future__ import annotations

import geopandas as gpd
import numpy as np
import pandas as pd
import rasterio
import requests
from rasterio.features import geometry_mask
from rasterio.windows import from_bounds

from src.boundaries import fetch_phnom_penh_boundary
from src.config import (
    DEFAULT_ROAD_BUFFER_M,
    HYDROLOGY_FEATURES_CSV,
    METRIC_CRS,
    PROCESSED_DIR,
    PROJECT_ROOT,
    WGS84_CRS,
    ensure_directories,
    setup_logging,
    update_metadata,
    utc_now_iso,
)
from src.gee_utils import init_earth_engine

logger = setup_logging()

HYDROSHEDS_ASSET_ID = "WWF/HydroSHEDS/15ACC"
HYDROSHEDS_BAND = "b1"
HYDROSHEDS_CLIP_PATH = PROCESSED_DIR / "hydrosheds_15acc_phnom_penh.tif"


def extract_hydrology_features(
    roads_gdf: gpd.GeoDataFrame,
    buffer_m: float = DEFAULT_ROAD_BUFFER_M,
    batch_size: int = 500,
    ee_project: str | None = None,
    refresh: bool = False,
) -> pd.DataFrame:
    """Verify WWF/HydroSHEDS/15ACC in GEE, download Phnom Penh clip, and sample per road buffer."""
    ensure_directories()
    if HYDROLOGY_FEATURES_CSV.exists() and not refresh:
        df = pd.read_csv(HYDROLOGY_FEATURES_CSV)
        logger.info("Using cached HydroSHEDS features %s (%d rows).", HYDROLOGY_FEATURES_CSV, len(df))
        return df

    ee = init_earth_engine(project=ee_project)
    image = ee.Image(HYDROSHEDS_ASSET_ID)
    info = image.getInfo()
    if not info:
        raise RuntimeError(f"HydroSHEDS asset {HYDROSHEDS_ASSET_ID} could not be loaded from GEE.")

    band_names = [b["id"] for b in info.get("bands", [])]
    if HYDROSHEDS_BAND not in band_names:
        raise RuntimeError(f"Expected band {HYDROSHEDS_BAND!r} in {HYDROSHEDS_ASSET_ID}, found {band_names}.")

    band_img = image.select(HYDROSHEDS_BAND)
    proj = band_img.projection().getInfo()
    nominal_scale_m = float(band_img.projection().nominalScale().getInfo())
    logger.info(
        "Verified %s (band=%s, crs=%s, nominal_scale=%.1f m). Note: ~460 m resolution reflects coarse regional drainage, not street-level drains.",
        HYDROSHEDS_ASSET_ID,
        HYDROSHEDS_BAND,
        proj.get("crs"),
        nominal_scale_m,
    )

    boundary_wgs = fetch_phnom_penh_boundary(refresh=False).to_crs(WGS84_CRS)
    minx, miny, maxx, maxy = [float(v) for v in boundary_wgs.total_bounds]
    # Pad slightly so boundary-edge road buffers always intersect valid native cells
    pad_deg = 0.01
    region = ee.Geometry.Rectangle([minx - pad_deg, miny - pad_deg, maxx + pad_deg, maxy + pad_deg])

    if not HYDROSHEDS_CLIP_PATH.exists() or refresh:
        logger.info("Downloading Phnom Penh WWF/HydroSHEDS/15ACC clip via GEE getDownloadURL...")
        url = band_img.getDownloadURL(
            {
                "region": region,
                "scale": nominal_scale_m,
                "crs": WGS84_CRS,
                "format": "GEO_TIFF",
            }
        )
        resp = requests.get(url, timeout=120)
        resp.raise_for_status()
        HYDROSHEDS_CLIP_PATH.write_bytes(resp.content)
        logger.info(
            "Saved HydroSHEDS clip %s (%s bytes).",
            HYDROSHEDS_CLIP_PATH,
            f"{HYDROSHEDS_CLIP_PATH.stat().st_size:,}",
        )

    with rasterio.open(HYDROSHEDS_CLIP_PATH) as src:
        acc_arr = src.read(1).astype(np.float64)
        if src.nodata is not None:
            acc_arr[acc_arr == src.nodata] = np.nan
        transform = src.transform
        height, width = acc_arr.shape

    # Buffer roads in metric CRS (EPSG:32648), then project buffers to native raster CRS for exact sampling
    roads_buffered = roads_gdf[["road_segment_id", "geometry"]].to_crs(METRIC_CRS).copy()
    roads_buffered["geometry"] = roads_buffered.geometry.buffer(buffer_m)
    roads_buffered = roads_buffered.to_crs(WGS84_CRS)

    logger.info("Sampling HydroSHEDS 15ACC for %d road buffers (buffer=%.1f m)...", len(roads_buffered), buffer_m)
    mean_vals: list[float] = []
    max_vals: list[float] = []

    for geom in roads_buffered.geometry:
        if geom is None or geom.is_empty:
            mean_vals.append(np.nan)
            max_vals.append(np.nan)
            continue

        b_minx, b_miny, b_maxx, b_maxy = geom.bounds
        win = from_bounds(b_minx, b_miny, b_maxx, b_maxy, transform=transform)
        r0 = max(0, int(np.floor(win.row_off)))
        c0 = max(0, int(np.floor(win.col_off)))
        r1 = min(height, int(np.ceil(win.row_off + win.height)))
        c1 = min(width, int(np.ceil(win.col_off + win.width)))

        if r1 <= r0 or c1 <= c0:
            mean_vals.append(np.nan)
            max_vals.append(np.nan)
            continue

        sub_arr = acc_arr[r0:r1, c0:c1]
        sub_transform = transform * rasterio.Affine.translation(c0, r0)
        inside_mask = geometry_mask(
            [geom],
            out_shape=sub_arr.shape,
            transform=sub_transform,
            invert=True,
            all_touched=True,
        )
        vals = sub_arr[inside_mask]
        vals = vals[np.isfinite(vals)]
        if vals.size == 0:
            mean_vals.append(np.nan)
            max_vals.append(np.nan)
        else:
            mean_vals.append(float(np.mean(vals)))
            max_vals.append(float(np.max(vals)))

    df = pd.DataFrame(
        {
            "road_segment_id": roads_buffered["road_segment_id"].values,
            "flow_accumulation_mean": mean_vals,
            "flow_accumulation_max": max_vals,
        }
    )
    df.to_csv(HYDROLOGY_FEATURES_CSV, index=False)

    update_metadata(
        "hydrosheds",
        {
            "dataset": HYDROSHEDS_ASSET_ID,
            "band": HYDROSHEDS_BAND,
            "units": "Number of upstream contributing cells",
            "crs": proj.get("crs"),
            "nominal_scale_m": round(nominal_scale_m, 2),
            "buffer_m": buffer_m,
            "statistic": "mean and max within road buffer (all_touched=True on native cells)",
            "suitability_assessment": (
                "15 arc-second (~460 m) captures regional river/basin flow accumulation context only; "
                "it is too coarse to represent street-level drainage networks in Phnom Penh."
            ),
            "retrieved_utc": utc_now_iso(),
            "clip_raster": str(HYDROSHEDS_CLIP_PATH.relative_to(PROJECT_ROOT)),
            "output_path": str(HYDROLOGY_FEATURES_CSV.relative_to(PROJECT_ROOT)),
            "licence": "HydroSHEDS Licence (WWF)",
        },
    )
    logger.info("Saved HydroSHEDS features for %d roads to %s.", len(df), HYDROLOGY_FEATURES_CSV)
    return df


if __name__ == "__main__":
    from src.config import OSM_ROADS_PATH

    extract_hydrology_features(gpd.read_file(OSM_ROADS_PATH))
