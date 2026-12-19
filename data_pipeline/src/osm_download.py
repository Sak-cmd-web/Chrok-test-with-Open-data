"""Stage 2: Download OSM drivable roads, waterways, and waterbodies for Phnom Penh."""

from __future__ import annotations

import hashlib
from typing import Any

import geopandas as gpd
import osmnx as ox
import pandas as pd
from shapely import make_valid

from src.boundaries import fetch_phnom_penh_boundary
from src.config import (
    OSM_ROADS_PATH,
    OSM_WATERBODIES_PATH,
    OSM_WATERWAYS_PATH,
    PROJECT_ROOT,
    WGS84_CRS,
    ensure_directories,
    setup_logging,
    update_metadata,
    utc_now_iso,
)

logger = setup_logging()


def _normalize_value(val: Any) -> Any:
    """Convert list/unhashable OSM tag values into GeoPackage-friendly scalars."""
    if isinstance(val, (list, tuple, set)):
        items = [str(x) for x in val if pd.notna(x)]
        return ";".join(dict.fromkeys(items)) if items else None
    if pd.isna(val):
        return None
    return val


def _clean_geometries(gdf: gpd.GeoDataFrame, boundary_geom) -> gpd.GeoDataFrame:
    """Repair invalid geometries, clip to boundary, and remove empty rows."""
    cleaned = gdf.copy()
    invalid = ~cleaned.geometry.is_valid
    if invalid.any():
        cleaned.loc[invalid, "geometry"] = cleaned.loc[invalid, "geometry"].apply(make_valid)
    cleaned = cleaned[cleaned.geometry.notna() & ~cleaned.geometry.is_empty].copy()
    cleaned = gpd.clip(cleaned, boundary_geom)
    cleaned = cleaned[cleaned.geometry.notna() & ~cleaned.geometry.is_empty].copy()
    return cleaned


def _make_road_segment_id(u: Any, v: Any, key: Any, geom_wkb: bytes, seq: int) -> str:
    """Generate a deterministic, unique road_segment_id from graph edge + geometry."""
    digest = hashlib.sha1(f"{u}:{v}:{key}:{seq}:".encode("utf-8") + geom_wkb).hexdigest()[:12]
    return f"pp_road_{digest}"


def download_osm_roads(boundary_gdf: gpd.GeoDataFrame, refresh: bool = False) -> gpd.GeoDataFrame:
    """Download drivable OSM road segments clipped to the Phnom Penh boundary."""
    if OSM_ROADS_PATH.exists() and not refresh:
        roads = gpd.read_file(OSM_ROADS_PATH)
        logger.info("Using cached OSM roads %s (%d segments).", OSM_ROADS_PATH, len(roads))
        return roads

    boundary_geom = boundary_gdf.to_crs(WGS84_CRS).geometry.union_all()
    logger.info("Downloading drivable OSM road network via OSMnx...")
    ox.settings.use_cache = True
    ox.settings.cache_folder = str(PROJECT_ROOT / "cache")

    graph = ox.graph_from_polygon(boundary_geom, network_type="drive", truncate_by_edge=True)
    edges = ox.graph_to_gdfs(graph, nodes=False, edges=True).reset_index()

    edges = _clean_geometries(edges, boundary_geom)
    # Explode multi-part geometries so each row is a single LineString segment
    edges = edges.explode(index_parts=False).reset_index(drop=True)
    edges = edges[edges.geometry.geom_type == "LineString"].copy()

    for col in ("osmid", "highway", "name", "lanes", "oneway"):
        if col not in edges.columns:
            edges[col] = None
        else:
            edges[col] = edges[col].apply(_normalize_value)

    edges["osm_id"] = edges["osmid"].astype("string")
    edges["road_name"] = edges["name"].astype("string")
    edges["road_class"] = edges["highway"].astype("string")
    edges["lanes"] = edges["lanes"].astype("string")
    edges["oneway"] = edges["oneway"].astype("string")

    edges["road_segment_id"] = [
        _make_road_segment_id(row.u, row.v, row.key, row.geometry.wkb, idx)
        for idx, row in enumerate(edges.itertuples(index=False))
    ]

    keep_cols = [
        "road_segment_id",
        "osm_id",
        "u",
        "v",
        "key",
        "road_name",
        "road_class",
        "lanes",
        "oneway",
        "length",
        "geometry",
    ]
    roads = gpd.GeoDataFrame(edges[keep_cols], geometry="geometry", crs=WGS84_CRS)
    roads.to_file(OSM_ROADS_PATH, driver="GPKG")
    logger.info("Saved %d road segments to %s.", len(roads), OSM_ROADS_PATH)
    return roads


def download_osm_waterways(boundary_gdf: gpd.GeoDataFrame, refresh: bool = False) -> gpd.GeoDataFrame:
    """Download OSM rivers, canals, streams, drains, and ditches clipped to boundary."""
    if OSM_WATERWAYS_PATH.exists() and not refresh:
        waterways = gpd.read_file(OSM_WATERWAYS_PATH)
        logger.info("Using cached OSM waterways %s (%d features).", OSM_WATERWAYS_PATH, len(waterways))
        return waterways

    boundary_wgs = boundary_gdf.to_crs(WGS84_CRS)
    boundary_geom = boundary_wgs.geometry.union_all()
    bbox = tuple(float(v) for v in boundary_wgs.total_bounds)
    logger.info("Downloading OSM waterways (river, canal, stream, drain, ditch)...")
    ox.settings.use_cache = True
    ox.settings.cache_folder = str(PROJECT_ROOT / "cache")

    tags = {"waterway": ["river", "canal", "stream", "drain", "ditch"]}
    feats = ox.features_from_bbox(bbox=bbox, tags=tags).reset_index()
    feats = _clean_geometries(feats, boundary_geom)

    for col in ("element", "id", "waterway", "name"):
        if col not in feats.columns:
            feats[col] = None
        else:
            feats[col] = feats[col].apply(_normalize_value)

    feats["osm_id"] = feats["id"].astype("string")
    feats["osm_element"] = feats["element"].astype("string")
    feats["waterway_type"] = feats["waterway"].astype("string")
    feats["waterway_name"] = feats["name"].astype("string")

    keep_cols = ["osm_id", "osm_element", "waterway_type", "waterway_name", "geometry"]
    waterways = gpd.GeoDataFrame(feats[keep_cols], geometry="geometry", crs=WGS84_CRS)
    waterways.to_file(OSM_WATERWAYS_PATH, driver="GPKG")
    logger.info("Saved %d waterway features to %s.", len(waterways), OSM_WATERWAYS_PATH)
    return waterways


def download_osm_waterbodies(boundary_gdf: gpd.GeoDataFrame, refresh: bool = False) -> gpd.GeoDataFrame:
    """Download OSM lakes, ponds, reservoirs, and waterbodies clipped to boundary."""
    if OSM_WATERBODIES_PATH.exists() and not refresh:
        waterbodies = gpd.read_file(OSM_WATERBODIES_PATH)
        logger.info("Using cached OSM waterbodies %s (%d features).", OSM_WATERBODIES_PATH, len(waterbodies))
        return waterbodies

    boundary_wgs = boundary_gdf.to_crs(WGS84_CRS)
    boundary_geom = boundary_wgs.geometry.union_all()
    bbox = tuple(float(v) for v in boundary_wgs.total_bounds)
    logger.info("Downloading OSM waterbodies (natural=water, riverbank, reservoir)...")
    ox.settings.use_cache = True
    ox.settings.cache_folder = str(PROJECT_ROOT / "cache")

    tags = {
        "natural": "water",
        "waterway": "riverbank",
        "landuse": "reservoir",
    }
    feats = ox.features_from_bbox(bbox=bbox, tags=tags).reset_index()
    feats = _clean_geometries(feats, boundary_geom)
    # Keep polygon/multipolygon waterbodies (drop stray nodes/points if any)
    feats = feats[feats.geometry.geom_type.isin(["Polygon", "MultiPolygon"])].copy()

    for col in ("element", "id", "natural", "water", "landuse", "waterway", "name"):
        if col not in feats.columns:
            feats[col] = None
        else:
            feats[col] = feats[col].apply(_normalize_value)

    feats["osm_id"] = feats["id"].astype("string")
    feats["osm_element"] = feats["element"].astype("string")
    feats["waterbody_name"] = feats["name"].astype("string")
    feats["water_type"] = feats["water"].fillna(feats["landuse"]).fillna(feats["natural"]).astype("string")

    keep_cols = ["osm_id", "osm_element", "water_type", "waterbody_name", "geometry"]
    waterbodies = gpd.GeoDataFrame(feats[keep_cols], geometry="geometry", crs=WGS84_CRS)
    waterbodies.to_file(OSM_WATERBODIES_PATH, driver="GPKG")
    logger.info("Saved %d waterbody features to %s.", len(waterbodies), OSM_WATERBODIES_PATH)
    return waterbodies


def run_osm_download(refresh: bool = False) -> tuple[gpd.GeoDataFrame, gpd.GeoDataFrame, gpd.GeoDataFrame]:
    """Run all OSM downloads for Phnom Penh and record source metadata."""
    ensure_directories()
    boundary_gdf = fetch_phnom_penh_boundary(refresh=False)

    roads = download_osm_roads(boundary_gdf, refresh=refresh)
    waterways = download_osm_waterways(boundary_gdf, refresh=refresh)
    waterbodies = download_osm_waterbodies(boundary_gdf, refresh=refresh)

    waterway_counts = (
        waterways["waterway_type"].value_counts(dropna=False).to_dict()
        if not waterways.empty
        else {}
    )

    update_metadata(
        "openstreetmap",
        {
            "source": "OpenStreetMap Overpass API via OSMnx",
            "retrieved_utc": utc_now_iso(),
            "crs": WGS84_CRS,
            "road_segment_count": int(len(roads)),
            "waterway_count": int(len(waterways)),
            "waterway_type_counts": {str(k): int(v) for k, v in waterway_counts.items()},
            "waterbody_count": int(len(waterbodies)),
            "outputs": {
                "roads": str(OSM_ROADS_PATH.relative_to(PROJECT_ROOT)),
                "waterways": str(OSM_WATERWAYS_PATH.relative_to(PROJECT_ROOT)),
                "waterbodies": str(OSM_WATERBODIES_PATH.relative_to(PROJECT_ROOT)),
            },
            "limitations": "OSM drainage mapping (drains, ditches, canals) may be incomplete or non-current.",
            "licence": "ODbL 1.0 (OpenStreetMap contributors)",
        },
    )
    return roads, waterways, waterbodies


if __name__ == "__main__":
    run_osm_download()
