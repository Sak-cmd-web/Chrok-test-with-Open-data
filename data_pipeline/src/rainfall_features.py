"""Stage 6: Verify CHIRPS Daily rainfall in GEE and compute historical rainfall summaries."""

from __future__ import annotations

from datetime import date

import geopandas as gpd
import pandas as pd

from src.config import (
    PROJECT_ROOT,
    RAINFALL_FEATURES_CSV,
    WGS84_CRS,
    ensure_directories,
    setup_logging,
    update_metadata,
    utc_now_iso,
)
from src.gee_utils import init_earth_engine

logger = setup_logging()

CHIRPS_COLLECTION_ID = "UCSB-CHG/CHIRPS/DAILY"
CHIRPS_BAND = "precipitation"


def extract_rainfall_features(
    boundary_gdf: gpd.GeoDataFrame,
    start_date: str = "2020-01-01",
    end_date: str = "2025-01-01",
    ee_project: str | None = None,
    refresh: bool = False,
) -> pd.DataFrame:
    """Verify CHIRPS Daily in GEE and compute daily + 3-day/7-day/30-day rolling rainfall totals."""
    ensure_directories()
    if RAINFALL_FEATURES_CSV.exists() and not refresh:
        df = pd.read_csv(RAINFALL_FEATURES_CSV)
        logger.info("Using cached CHIRPS rainfall summary %s (%d rows).", RAINFALL_FEATURES_CSV, len(df))
        return df

    ee = init_earth_engine(project=ee_project)
    collection = ee.ImageCollection(CHIRPS_COLLECTION_ID).filterDate(start_date, end_date)
    size = int(collection.size().getInfo())
    if size == 0:
        raise RuntimeError(f"No images found in {CHIRPS_COLLECTION_ID} for {start_date}..{end_date}.")

    first_img = collection.first()
    band_names = first_img.bandNames().getInfo()
    if CHIRPS_BAND not in band_names:
        raise RuntimeError(f"Expected band {CHIRPS_BAND!r} in {CHIRPS_COLLECTION_ID}, found {band_names}.")

    boundary_geom = ee.Geometry(boundary_gdf.to_crs(WGS84_CRS).geometry.union_all().__geo_interface__)

    def _daily_mean(img):
        stats = img.select(CHIRPS_BAND).reduceRegion(
            reducer=ee.Reducer.mean(),
            geometry=boundary_geom,
            scale=5566,
            maxPixels=1e9,
        )
        return ee.Feature(
            None,
            {
                "date": img.date().format("YYYY-MM-dd"),
                "chirps_rainfall_daily_mm": stats.get(CHIRPS_BAND),
            },
        )

    # Fetch in yearly chunks so GEE requests stay fast and never hit per-request limits
    start_year = date.fromisoformat(start_date).year
    end_year = date.fromisoformat(end_date).year
    rows: list[dict] = []
    for yr in range(start_year, end_year + 1):
        c_start = max(start_date, f"{yr}-01-01")
        c_end = min(end_date, f"{yr + 1}-01-01")
        if c_start >= c_end:
            continue
        logger.info("Fetching CHIRPS Daily for %s to %s...", c_start, c_end)
        chunk_fc = collection.filterDate(c_start, c_end).map(_daily_mean).getInfo()
        rows.extend(f["properties"] for f in chunk_fc.get("features", []))

    df = pd.DataFrame(rows).drop_duplicates(subset=["date"]).sort_values("date").reset_index(drop=True)
    df["chirps_rainfall_daily_mm"] = pd.to_numeric(df["chirps_rainfall_daily_mm"], errors="coerce")
    df["chirps_rainfall_3d_mm"] = df["chirps_rainfall_daily_mm"].rolling(3, min_periods=1).sum()
    df["chirps_rainfall_7d_mm"] = df["chirps_rainfall_daily_mm"].rolling(7, min_periods=1).sum()
    df["chirps_rainfall_30d_mm"] = df["chirps_rainfall_daily_mm"].rolling(30, min_periods=1).sum()

    df.to_csv(RAINFALL_FEATURES_CSV, index=False)

    update_metadata(
        "chirps",
        {
            "dataset": CHIRPS_COLLECTION_ID,
            "band": CHIRPS_BAND,
            "units": "mm/day (daily precipitation)",
            "temporal_resolution": "Daily (does NOT provide 1-hour or 3-hour sub-daily intensity)",
            "spatial_resolution_deg": 0.05,
            "date_range_queried": [start_date, end_date],
            "days_retrieved": int(len(df)),
            "retrieved_utc": utc_now_iso(),
            "output_path": str(RAINFALL_FEATURES_CSV.relative_to(PROJECT_ROOT)),
            "licence": "Public Domain / CC0 (UCSB Climate Hazards Group)",
        },
    )
    logger.info("Saved %d daily CHIRPS records to %s.", len(df), RAINFALL_FEATURES_CSV)
    return df


if __name__ == "__main__":
    from src.boundaries import fetch_phnom_penh_boundary

    extract_rainfall_features(fetch_phnom_penh_boundary())
