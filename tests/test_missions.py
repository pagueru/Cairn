"""The mission starts file: served when it is there, ignored when it is not usable."""

import json
from types import SimpleNamespace

from cairn import missions


def test_missions_keep_only_what_is_usable(tmp_path) -> None:
    mode = SimpleNamespace(path=tmp_path)
    assert missions.load(mode) == {}
    (tmp_path / missions.FILE).write_text("{broken")
    assert missions.load(mode) == {}
    (tmp_path / missions.FILE).write_text("[]")
    assert missions.load(mode) == {}
    (tmp_path / missions.FILE).write_text(json.dumps({
        "jobs/ride": {"lat": -1, "lng": 2, "camp": True, "giver": " Ann ", "extra": "x"},
        "jobs/later": {"lat": "1", "lng": 2, "giver": "Bob"},
        "jobs/none": {"giver": ""},
        "jobs/bad": 3,
    }))
    assert missions.load(mode) == {
        "jobs/ride": {"lat": -1, "lng": 2, "approx": False, "camp": True, "giver": "Ann"},
        "jobs/later": {"giver": "Bob"},
    }
