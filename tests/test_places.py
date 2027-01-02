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


def test_places_resolve_what_a_mission_starts_after(tmp_path: Path) -> None:
    """`after` is a list entry or a mission of the save, or the start of the game; else dropped."""
    items = [SimpleNamespace(id="ride", save="mission:a1"), SimpleNamespace(id="later", save=None)]
    jobs = SimpleNamespace(id="jobs", sections=[SimpleNamespace(items=items)])
    mode = SimpleNamespace(path=tmp_path, checklists={"jobs": jobs})
    (tmp_path / places.FILE).write_text(
        json.dumps(
            {
                "jobs/ride": {"after": "new-game"},
                "jobs/later": {"after": "jobs/ride", "from": "c2"},
                "jobs/code": {"after": "A1"},
                "jobs/gone": {"after": "jobs/nowhere", "giver": "Ann"},
                "jobs/odd": {"after": 3},
            }
        )
    )
    assert places.load(mode) == {
        "jobs/ride": {"after": "new-game"},
        "jobs/later": {"after": "jobs/ride", "from": "c2"},
        "jobs/code": {"after": "jobs/ride"},
        "jobs/gone": {"giver": "Ann"},
    }
