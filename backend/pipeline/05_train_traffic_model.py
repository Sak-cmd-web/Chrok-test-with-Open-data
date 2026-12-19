"""Train road traffic congestion model by vehicle type (motorcycle, tuk-tuk, car)."""

from pathlib import Path

MODEL_OUT = Path(__file__).resolve().parents[1] / "models" / "traffic_model.pkl"


def main() -> None:
    print(f"Traffic model output: {MODEL_OUT}")
    # TODO: Combine JICA Phnom Penh moto/car mode-share baselines + rain/flood slowdown into MODEL_OUT.


if __name__ == "__main__":
    main()
