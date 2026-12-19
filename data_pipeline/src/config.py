"""Configuration, paths, CRS settings, and logging helpers for Plov Chrok."""

from __future__ import annotations

import json
import logging
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

PROJECT_ROOT = Path(__file__).resolve().parents[2]

DATA_DIR = PROJECT_ROOT / "data"
BOUNDARIES_DIR = DATA_DIR / "boundaries"
RAW_DIR = DATA_DIR / "raw"
PROCESSED_DIR = DATA_DIR / "processed"
FEATURES_DIR = DATA_DIR / "features"
METADATA_DIR = PROJECT_ROOT / "metadata"
LOGS_DIR = PROJECT_ROOT / "logs"

# Existing local DEM sources
EXISTING_COPERNICUS_DSM = DATA_DIR / "phnom_penh" / "copernicus_glo30" / "phnom_penh_glo30_dsm.tif"
EXISTING_COPERNICUS_SLOPE = DATA_DIR / "phnom_penh" / "copernicus_glo30" / "phnom_penh_glo30_slope.tif"
EXISTING_FABDEM_ELEV = DATA_DIR / "phnom_penh" / "fabdem" / "phnom_penh_fabdem.tif"
EXISTING_FABDEM_RAW_ELEV = DATA_DIR / "phnom_penh" / "fabdem" / "phnom_penh_elevation.tif"
EXISTING_FABDEM_SLOPE = DATA_DIR / "phnom_penh" / "fabdem" / "phnom_penh_slope.tif"

# Pipeline output paths
BOUNDARY_PATH = BOUNDARIES_DIR / "phnom_penh_boundary.gpkg"
OSM_ROADS_PATH = RAW_DIR / "osm_roads.gpkg"
OSM_WATERWAYS_PATH = RAW_DIR / "osm_waterways.gpkg"
OSM_WATERBODIES_PATH = RAW_DIR / "osm_waterbodies.gpkg"

PROC_COPERNICUS_ELEV = PROCESSED_DIR / "copernicus_elevation_phnom_penh.tif"
PROC_FABDEM_ELEV = PROCESSED_DIR / "fabdem_elevation_phnom_penh.tif"
PROC_COPERNICUS_SLOPE = PROCESSED_DIR / "copernicus_slope_phnom_penh.tif"
PROC_FABDEM_SLOPE = PROCESSED_DIR / "fabdem_slope_phnom_penh.tif"

WORLDCOVER_FEATURES_CSV = PROCESSED_DIR / "worldcover_road_features.csv"
HYDROLOGY_FEATURES_CSV = PROCESSED_DIR / "hydrology_road_features.csv"
RAINFALL_FEATURES_CSV = PROCESSED_DIR / "rainfall_summary.csv"

ROAD_FEATURES_GPKG = FEATURES_DIR / "phnom_penh_road_features.gpkg"
ROAD_FEATURES_CSV = FEATURES_DIR / "phnom_penh_road_features.csv"

METADATA_PATH = METADATA_DIR / "data_sources.json"
VALIDATION_REPORT_PATH = LOGS_DIR / "validation_report.md"
PIPELINE_LOG_PATH = LOGS_DIR / "pipeline.log"

# Study area & spatial settings
STUDY_AREA_NAME = "Phnom Penh, Cambodia"
WGS84_CRS = "EPSG:4326"
METRIC_CRS = "EPSG:32648"  # WGS 84 / UTM zone 48N (appropriate for Phnom Penh ~104.9E)
TARGET_PIXEL_SIZE_M = 30.0
NODATA_VALUE = -9999.0

# Configurable road buffer in metres for raster/landcover/hydrology summaries
DEFAULT_ROAD_BUFFER_M = 30.0


def ensure_directories() -> None:
    """Create all pipeline output directories if they do not exist."""
    for directory in (
        BOUNDARIES_DIR,
        RAW_DIR,
        PROCESSED_DIR,
        FEATURES_DIR,
        METADATA_DIR,
        LOGS_DIR,
    ):
        directory.mkdir(parents=True, exist_ok=True)


def setup_logging(level: int = logging.INFO) -> logging.Logger:
    """Configure root logger to write to both console and logs/pipeline.log."""
    ensure_directories()
    logger = logging.getLogger("plov_chrok")
    if logger.handlers:
        return logger

    logger.setLevel(level)
    formatter = logging.Formatter("%(asctime)s [%(levelname)s] %(name)s: %(message)s")

    stream_handler = logging.StreamHandler()
    stream_handler.setFormatter(formatter)
    logger.addHandler(stream_handler)

    file_handler = logging.FileHandler(PIPELINE_LOG_PATH, encoding="utf-8")
    file_handler.setFormatter(formatter)
    logger.addHandler(file_handler)

    return logger


def utc_now_iso() -> str:
    """Return current UTC timestamp in ISO-8601 format."""
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def update_metadata(section: str, payload: dict[str, Any]) -> None:
    """Merge a metadata section into metadata/data_sources.json."""
    ensure_directories()
    if METADATA_PATH.exists():
        data = json.loads(METADATA_PATH.read_text(encoding="utf-8"))
    else:
        data = {
            "project": "Plov Chrok — Phnom Penh Road-Flood Susceptibility Data Pipeline",
            "metric_crs": METRIC_CRS,
            "sources": {},
        }

    data.setdefault("sources", {})[section] = payload
    data["last_updated_utc"] = utc_now_iso()
    METADATA_PATH.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
