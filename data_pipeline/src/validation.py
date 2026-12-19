"""Stage 8: Run quality checks, compare Copernicus vs FABDEM, and write validation report."""

from __future__ import annotations

from typing import Any

import geopandas as gpd
import numpy as np
import pandas as pd

from src.config import (
    BOUNDARY_PATH,
    LOGS_DIR,
    METRIC_CRS,
    OSM_ROADS_PATH,
    OSM_WATERBODIES_PATH,
    OSM_WATERWAYS_PATH,
    PROC_COPERNICUS_ELEV,
    PROC_COPERNICUS_SLOPE,
    PROC_FABDEM_ELEV,
    PROC_FABDEM_SLOPE,
    ROAD_FEATURES_GPKG,
    VALIDATION_REPORT_PATH,
    ensure_directories,
    setup_logging,
    utc_now_iso,
)
from src.dem_processing import inspect_raster

logger = setup_logging()


def _generate_maps(
    boundary: gpd.GeoDataFrame,
    roads: gpd.GeoDataFrame,
    waterways: gpd.GeoDataFrame,
    waterbodies: gpd.GeoDataFrame,
    features: gpd.GeoDataFrame,
) -> list[str]:
    """Generate basic validation PNG maps in logs/ if matplotlib is installed."""
    try:
        import matplotlib.pyplot as plt
    except ImportError:
        logger.warning("matplotlib is not installed in .venv; skipping PNG map generation.")
        return []

    generated: list[str] = []
    boundary_m = boundary.to_crs(METRIC_CRS)
    waterways_m = waterways.to_crs(METRIC_CRS)
    waterbodies_m = waterbodies.to_crs(METRIC_CRS)

    fig, ax = plt.subplots(figsize=(9, 9))
    boundary_m.boundary.plot(ax=ax, color="black", linewidth=1.2, label="Phnom Penh boundary")
    if not waterbodies_m.empty:
        waterbodies_m.plot(ax=ax, color="#9ecae1", alpha=0.6, label="Waterbodies")
    if not waterways_m.empty:
        waterways_m.plot(ax=ax, color="#2b8cbe", linewidth=0.8, label="Waterways")
    features.plot(
        ax=ax,
        column="fabdem_elevation_mean_m",
        cmap="viridis",
        linewidth=0.5,
        legend=True,
        legend_kwds={"label": "FABDEM mean road elevation (m)"},
    )
    ax.set_title("Phnom Penh Road Network & FABDEM Elevation (EPSG:32648)")
    ax.set_axis_off()
    elev_map = LOGS_DIR / "map_roads_fabdem_elevation.png"
    fig.savefig(elev_map, dpi=180, bbox_inches="tight")
    plt.close(fig)
    generated.append(elev_map.name)

    if "builtup_percentage" in features.columns and features["builtup_percentage"].notna().any():
        fig, ax = plt.subplots(figsize=(9, 9))
        boundary_m.boundary.plot(ax=ax, color="black", linewidth=1.2)
        features.plot(
            ax=ax,
            column="builtup_percentage",
            cmap="magma_r",
            linewidth=0.5,
            legend=True,
            legend_kwds={"label": "ESA WorldCover v200 built-up (%)"},
        )
        ax.set_title("Phnom Penh Road Buffer Built-up Coverage (10 m WorldCover v200)")
        ax.set_axis_off()
        bu_map = LOGS_DIR / "map_roads_builtup_coverage.png"
        fig.savefig(bu_map, dpi=180, bbox_inches="tight")
        plt.close(fig)
        generated.append(bu_map.name)

    return generated


def run_validation(stage_failures: dict[str, str] | None = None) -> dict[str, Any]:
    """Run Section 9 validation checks and write logs/validation_report.md."""
    ensure_directories()
    stage_failures = stage_failures or {}

    boundary = gpd.read_file(BOUNDARY_PATH)
    roads = gpd.read_file(OSM_ROADS_PATH)
    waterways = gpd.read_file(OSM_WATERWAYS_PATH)
    waterbodies = gpd.read_file(OSM_WATERBODIES_PATH)
    features = gpd.read_file(ROAD_FEATURES_GPKG)

    # Check uniqueness, geometry validity, boundary containment, and value ranges
    unique_ids = bool(features["road_segment_id"].is_unique)
    valid_geoms = bool(features.geometry.is_valid.all() and not features.geometry.is_empty.any())

    boundary_union = boundary.to_crs(METRIC_CRS).geometry.union_all().buffer(1.0)
    within_boundary = bool(features.to_crs(METRIC_CRS).geometry.within(boundary_union).all())

    slope_cols = ["copernicus_slope_mean_deg", "fabdem_slope_mean_deg"]
    slope_ok = all(
        features[c].dropna().between(0.0, 90.0).all()
        for c in slope_cols
        if features[c].notna().any()
    )

    dist_cols = [
        "distance_to_river_m",
        "distance_to_canal_m",
        "distance_to_any_waterway_m",
        "distance_to_waterbody_m",
    ]
    dist_ok = all(
        (features[c].dropna() >= 0.0).all()
        for c in dist_cols
        if features[c].notna().any()
    )

    pct_cols = ["builtup_percentage", "water_percentage", "vegetation_percentage"]
    pct_ok = all(
        features[c].dropna().between(0.0, 100.0).all()
        for c in pct_cols
        if c in features.columns and features[c].notna().any()
    )

    # Missingness table
    missing_pct = (features.drop(columns=["geometry"]).isna().mean() * 100.0).round(2).to_dict()

    # Copernicus vs FABDEM comparison
    cop_elev = features["copernicus_elevation_mean_m"].dropna()
    fab_elev = features["fabdem_elevation_mean_m"].dropna()
    elev_diff = (features["copernicus_elevation_mean_m"] - features["fabdem_elevation_mean_m"]).dropna()

    cop_slope = features["copernicus_slope_mean_deg"].dropna()
    fab_slope = features["fabdem_slope_mean_deg"].dropna()
    slope_diff = (features["copernicus_slope_mean_deg"] - features["fabdem_slope_mean_deg"]).dropna()

    maps_generated = _generate_maps(boundary, roads, waterways, waterbodies, features)

    raster_checks = {
        "copernicus_elevation": inspect_raster(PROC_COPERNICUS_ELEV),
        "fabdem_elevation": inspect_raster(PROC_FABDEM_ELEV),
        "copernicus_slope": inspect_raster(PROC_COPERNICUS_SLOPE),
        "fabdem_slope": inspect_raster(PROC_FABDEM_SLOPE),
    }

    lines = [
        "# Plov Chrok Data Validation Report",
        "",
        f"Generated (UTC): `{utc_now_iso()}`",
        "",
        "## 1. Study Area & Vector Counts",
        f"- Boundary file: `data/boundaries/phnom_penh_boundary.gpkg` (`{METRIC_CRS}` area: {boundary.to_crs(METRIC_CRS).geometry.area.sum() / 1e6:.2f} km2)",
        f"- Drivable road segments: `{len(roads):,}`",
        f"- Waterways (rivers, canals, streams, drains, ditches): `{len(waterways):,}`",
        f"- Waterbodies: `{len(waterbodies):,}`",
        "",
        "## 2. Integrity Checks",
        f"- Unique `road_segment_id`: `{unique_ids}`",
        f"- All road geometries valid and non-empty: `{valid_geoms}`",
        f"- All road segments within Phnom Penh boundary (1 m tolerance): `{within_boundary}`",
        f"- Slope values in `[0, 90]` degrees: `{slope_ok}`",
        f"- Distance features non-negative (metres): `{dist_ok}`",
        f"- Land-cover percentages in `[0, 100]` (when populated): `{pct_ok}`",
        "- Flood labels fabricated: `False` (no verified flood observation labels available yet)",
        "",
        "## 3. Processed Raster Validation (`EPSG:32648`, 30 m)",
        "| Raster | Shape | Nodata | Min | Max | Mean |",
        "| :--- | :--- | :--- | :--- | :--- | :--- |",
    ]
    for name, info in raster_checks.items():
        lines.append(
            f"| `{name}` | `{info['shape'][0]}x{info['shape'][1]}` | `{info['nodata']}` | {info['clean_min']} | {info['clean_max']} | {info['clean_mean']} |"
        )

    lines.extend(
        [
            "",
            "## 4. Copernicus GLO-30 vs FABDEM Road-Level Comparison",
            f"- Road elevation mean (Copernicus vs FABDEM): `{cop_elev.mean():.2f} m` vs `{fab_elev.mean():.2f} m` (median diff Copernicus - FABDEM: `{elev_diff.median():.2f} m`, mean diff: `{elev_diff.mean():.2f} m`)",
            f"- Road slope mean (Copernicus vs FABDEM): `{cop_slope.mean():.2f}°` vs `{fab_slope.mean():.2f}°` (mean diff: `{slope_diff.mean():.2f}°`)",
            "",
            "## 5. Missing-Value Percentage per Feature",
            "| Column | Missing (%) |",
            "| :--- | :--- |",
        ]
    )
    for col, pct in missing_pct.items():
        lines.append(f"| `{col}` | `{pct:.2f}%` |")

    lines.extend(["", "## 6. Failed / Unavailable Data Sources"])
    if stage_failures:
        for stage, msg in stage_failures.items():
            lines.append(f"- **{stage}**: {msg}")
    else:
        lines.append("- None")

    lines.extend(["", "## 7. Maps Generated"])
    if maps_generated:
        for m_name in maps_generated:
            lines.append(f"- `logs/{m_name}`")
    else:
        lines.append("- None (`matplotlib` is not installed in `.venv`)")

    VALIDATION_REPORT_PATH.write_text("\n".join(lines) + "\n", encoding="utf-8")
    logger.info("Wrote validation report to %s.", VALIDATION_REPORT_PATH)

    return {
        "unique_ids": unique_ids,
        "valid_geoms": valid_geoms,
        "within_boundary": within_boundary,
        "slope_ok": slope_ok,
        "dist_ok": dist_ok,
        "pct_ok": pct_ok,
        "road_count": int(len(roads)),
        "waterway_count": int(len(waterways)),
        "waterbody_count": int(len(waterbodies)),
        "maps_generated": maps_generated,
    }


if __name__ == "__main__":
    run_validation()
