"""Shared Google Earth Engine initialization and error-reporting helpers."""

from __future__ import annotations

import os
from typing import Any

from src.config import setup_logging

logger = setup_logging()


def init_earth_engine(project: str | None = None) -> Any:
    """Import and initialize the Google Earth Engine Python API.

    Fails clearly with actionable setup steps when earthengine-api is not
    installed or Earth Engine credentials are not configured.
    """
    try:
        import ee
    except ImportError as exc:
        raise RuntimeError(
            "Google Earth Engine Python package 'earthengine-api' is not installed in .venv. "
            "Install it with: /Users/yossak/Opendata/.venv/bin/python -m pip install earthengine-api"
        ) from exc

    ee_project = project or os.environ.get("EE_PROJECT") or os.environ.get("GOOGLE_CLOUD_PROJECT")
    try:
        if ee_project:
            ee.Initialize(project="plov-chrok-gee")
        else:
            ee.Initialize()
    except Exception as exc:
        raise RuntimeError(
            "Google Earth Engine is not ready (missing/unregistered Cloud project or credentials). "
            "Register a Cloud project for Earth Engine at https://developers.google.com/earth-engine/guides/access, "
            "set EE_PROJECT=<your-project-id> (or run `earthengine authenticate`), and retry. "
            f"Original error: {exc}"
        ) from exc

    logger.info("Initialized Google Earth Engine (project=%s).", ee_project or "default")
    return ee
