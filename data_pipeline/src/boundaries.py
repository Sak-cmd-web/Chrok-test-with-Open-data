"""Stage 1: Retrieve and validate the Phnom Penh administrative boundary."""

from __future__ import annotations

import geopandas as gpd
import osmnx as ox
from shapely import make_valid

from src.config import (
    BOUNDARY_PATH,
    METRIC_CRS,
    STUDY_AREA_NAME,
    WGS84_CRS,
    ensure_directories,
    setup_logging,
    update_metadata,
    utc_now_iso,
)

logger = setup_logging()


def _repair_geometry(gdf: gpd.GeoDataFrame) -> gpd.GeoDataFrame:
    """Validate and repair polygon geometries without dropping valid rows."""
    cleaned = gdf.copy()
    invalid_mask = ~cleaned.geometry.is_valid
    if invalid_mask.any():
        logger.warning("Repairing %d invalid boundary geometries.", int(invalid_mask.sum()))
        cleaned.loc[invalid_mask, "geometry"] = cleaned.loc[invalid_mask, "geometry"].apply(make_valid)
    cleaned = cleaned[~cleaned.geometry.is_empty & cleaned.geometry.notna()].copy()
    return cleaned


def fetch_phnom_penh_boundary(refresh: bool = False) -> gpd.GeoDataFrame:
    """Retrieve, validate, and save the Phnom Penh administrative boundary GeoPackage.

    Parameters
    ----------
    refresh : bool
        When True, re-fetch from OSMnx Nominatim even if the boundary file exists.
    """
    ensure_directories()

    if BOUNDARY_PATH.exists() and not refresh:
        gdf = gpd.read_file(BOUNDARY_PATH)
        gdf = _repair_geometry(gdf)
        if not gdf.empty:
            area_km2 = float(gdf.to_crs(METRIC_CRS).geometry.area.sum() / 1e6)
            logger.info(
                "Using cached boundary %s (features=%d, area=%.2f km2).",
                BOUNDARY_PATH,
                len(gdf),
                area_km2,
            )
            return gdf

    logger.info("Retrieving official boundary for %s via OSMnx Nominatim...", STUDY_AREA_NAME)
    ox.settings.use_cache = True
    ox.settings.cache_folder = str(BOUNDARY_PATH.parent.parent.parent / "cache")

    gdf = ox.geocode_to_gdf(STUDY_AREA_NAME)
    if gdf.empty:
        raise RuntimeError(f"OSMnx returned an empty boundary for {STUDY_AREA_NAME!r}.")

    # Ensure we received an actual administrative polygon rather than a point fallback
    geom_types = set(gdf.geometry.geom_type.unique())
    if not geom_types.issubset({"Polygon", "MultiPolygon"}):
        raise RuntimeError(f"Expected Polygon/MultiPolygon boundary, got {geom_types}.")

    gdf = gdf.to_crs(WGS84_CRS)
    gdf = _repair_geometry(gdf)
    gdf.to_file(BOUNDARY_PATH, driver="GPKG")

    area_km2 = float(gdf.to_crs(METRIC_CRS).geometry.area.sum() / 1e6)
    bounds = [round(float(x), 6) for x in gdf.total_bounds]
    osm_id = int(gdf["osm_id"].iloc[0]) if "osm_id" in gdf.columns else None

    update_metadata(
        "boundary",
        {
            "name": STUDY_AREA_NAME,
            "source": "OpenStreetMap Nominatim via OSMnx (geocode_to_gdf)",
            "osm_type": str(gdf["osm_type"].iloc[0]) if "osm_type" in gdf.columns else "relation",
            "osm_id": osm_id,
            "boundary_type": "Administrative boundary polygon (not bounding box)",
            "retrieved_utc": utc_now_iso(),
            "crs": WGS84_CRS,
            "metric_crs_for_area": METRIC_CRS,
            "area_km2": round(area_km2, 3),
            "bounds_epsg4326": bounds,
            "output_path": str(BOUNDARY_PATH.relative_to(BOUNDARY_PATH.parent.parent.parent)),
            "licence": "ODbL 1.0 (OpenStreetMap contributors)",
        },
    )
    logger.info(
        "Saved boundary to %s (osm_id=%s, area=%.2f km2, bounds=%s).",
        BOUNDARY_PATH,
        osm_id,
        area_km2,
        bounds,
    )
    return gdf


if __name__ == "__main__":
    fetch_phnom_penh_boundary()
