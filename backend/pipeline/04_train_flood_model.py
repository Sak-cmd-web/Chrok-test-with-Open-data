"""Train flood depth (cm) prediction model from elevation, wetlands, and Open-Meteo rainfall."""

from pathlib import Path

WEATHER_PATH = Path(__file__).resolve().parents[2] / "datasets" / "weather" / "phnom_penh_rainfall_2025.json"
MODEL_OUT = Path(__file__).resolve().parents[1] / "models" / "flood_depth_model.pkl"


def main() -> None:
    print(f"Training input: {WEATHER_PATH} (exists={WEATHER_PATH.exists()}) -> {MODEL_OUT}")
    # TODO: Train LightGBM regressor and save artifact to MODEL_OUT.


if __name__ == "__main__":
    main()
