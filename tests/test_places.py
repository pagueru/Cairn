# ruff: noqa: INP001, RUF100 (tests/ is not a package; seen only from outside it)
"""The places file: served when it is there, ignored when it is not usable."""

import json
from pathlib import Path
from types import SimpleNamespace

# isort: split
from cairn import places


def test_places_keep_only_what_is_usable(tmp_path: Path) -> None:
    """A missing or broken file is empty, and odd values are left out."""
    mode = SimpleNamespace(path=tmp_path)
    assert places.load(mode) == {}
    (tmp_path / places.FILE).write_text("{broken")
    assert places.load(mode) == {}
    (tmp_path / places.FILE).write_text("[]")
    assert places.load(mode) == {}
    (tmp_path / places.FILE).write_text(
        json.dumps(
            {
                "jobs/ride": {"lat": -1, "lng": 2, "camp": True, "giver": " Ann ", "extra": "x"},
                "jobs/later": {"lat": "1", "lng": 2, "giver": "Bob"},
                "jobs/none": {"giver": ""},
                "jobs/bad": 3,
            }
        )
    )
    assert places.load(mode) == {
        "jobs/ride": {"lat": -1, "lng": 2, "approx": False, "camp": True, "giver": "Ann"},
        "jobs/later": {"giver": "Bob"},
    }
