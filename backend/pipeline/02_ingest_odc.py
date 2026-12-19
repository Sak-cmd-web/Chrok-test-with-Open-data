"""Load Open Development Cambodia GeoJSON layers into PostGIS."""

from pathlib import Path

ODC_DIR = Path(__file__).resolve().parents[2] / "datasets" / "odc"


def main() -> None:
    files = sorted(ODC_DIR.glob("*.geojson")) if ODC_DIR.exists() else []
    print(f"Found {len(files)} ODC GeoJSON files in {ODC_DIR}")
    # TODO: Load with geopandas.read_file() and write to PostGIS via to_postgis().


if __name__ == "__main__":
    main()
