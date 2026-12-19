"""Clip datasets/osm/cambodia_roads_osm_shp.zip to Phnom Penh and build routable graph."""

from pathlib import Path

ROADS_ZIP = Path(__file__).resolve().parents[2] / "datasets" / "osm" / "cambodia_roads_osm_shp.zip"


def main() -> None:
    print(f"Roads source: {ROADS_ZIP} (exists={ROADS_ZIP.exists()})")
    # TODO: Clip to Phnom Penh bounds, sample DEM elevation along each road, save to road_segments table.


if __name__ == "__main__":
    main()
