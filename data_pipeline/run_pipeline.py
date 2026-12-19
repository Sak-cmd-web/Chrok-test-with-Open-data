"""End-to-end runner for the Plov Chrok Phnom Penh geospatial data pipeline."""

from __future__ import annotations

import argparse

from src.boundaries import fetch_phnom_penh_boundary
from src.config import DEFAULT_ROAD_BUFFER_M, setup_logging
from src.dem_processing import run_dem_processing
from src.hydrology_features import extract_hydrology_features
from src.osm_download import run_osm_download
from src.rainfall_features import extract_rainfall_features
from src.road_feature_join import build_road_features
from src.validation import run_validation
from src.worldcover_features import extract_worldcover_features

logger = setup_logging()


def main() -> None:
    parser = argparse.ArgumentParser(description="Run Plov Chrok Phnom Penh geospatial data pipeline.")
    parser.add_argument("--refresh", action="store_true", help="Recompute cached outputs.")
    parser.add_argument("--buffer-m", type=float, default=DEFAULT_ROAD_BUFFER_M, help="Road buffer in metres.")
    parser.add_argument("--ee-project", type=str, default=None, help="Google Cloud / Earth Engine project ID.")
    args = parser.parse_args()

    stage_failures: dict[str, str] = {}

    boundary = fetch_phnom_penh_boundary(refresh=args.refresh)
    roads, _, _ = run_osm_download(refresh=args.refresh)
    run_dem_processing(refresh=args.refresh)

    for stage_name, fn in [
        ("ESA WorldCover v200 (GEE)", lambda: extract_worldcover_features(roads, buffer_m=args.buffer_m, ee_project=args.ee_project, refresh=args.refresh)),
        ("HydroSHEDS 15ACC (GEE)", lambda: extract_hydrology_features(roads, buffer_m=args.buffer_m, ee_project=args.ee_project, refresh=args.refresh)),
        ("CHIRPS Daily (GEE)", lambda: extract_rainfall_features(boundary, ee_project=args.ee_project, refresh=args.refresh)),
    ]:
        try:
            fn()
        except Exception as exc:
            logger.error("%s failed: %s", stage_name, exc)
            stage_failures[stage_name] = str(exc)

    build_road_features(buffer_m=args.buffer_m, refresh=args.refresh)
    summary = run_validation(stage_failures=stage_failures)
    logger.info("Pipeline completed. Validation summary: %s", summary)


if __name__ == "__main__":
    main()
