"""The mode's areas.local.json and the "what lives here" counts (made-up game data)."""

import json

import pytest
from fastapi.testclient import TestClient
from test_cairn import GAME, write_game

from cairn.app import create_app

BASE = "/api/games/valley/modes/main"
MODE = {
    "id": "main", "name": "Main",
    "categories": [],
    "spoilers": {"label": "Chapter", "levels": [{"id": "one", "name": "1"}, {"id": "two", "name": "2"}]},
    "spoiler_areas": [{"map": "farm", "spoiler": "two", "polygon": [[-100, 0], [-80, 0], [-80, 100], [-100, 100]]}],
}
AREAS = {
    "types": [
        {"id": "birds", "name": {"en": "Birds"}, "order": 2, "on": False, "entries": ["beasts/crow"]},
        {"id": "game", "name": {"en": "Game"}, "order": 1, "on": True, "entries": ["beasts/deer", "beasts/gone"]},
        {"id": 5},
    ],
    "regions": [
        {"id": "north", "name": "North", "polygons": [[[-20, 0], [0, 0], [0, 20], [-20, 20]]]},
        {"id": "south", "name": "South", "polygons": [[[-100, 0], [-85, 0], [-85, 20], [-100, 20]]]},
        {"id": "bad", "name": "Bad", "polygons": [[[0, 0]]]},
    ],
    "circle": {"min": 2, "max": 30, "default": 10},
}
GUIDE = {
    "groups": [{"id": "bags", "title": "Bags", "deposit": "post", "items": ["bag"]},
               {"id": "other", "title": "Other", "items": ["hat"]}],
    "items": {
        "bag": {"ingredients": [{"id": "hide", "name": "Hide", "qty": 1, "save": "0000000a",
                                 "where": {"checklist": "beasts", "item": "deer"}}]},
        "hat": {"ingredients": [{"id": "felt", "name": "Felt", "qty": 1}]},
    },
}


@pytest.fixture
def root(tmp_path):
    packs = tmp_path / "packs"
    write_game(packs, GAME, modes={"main": (MODE, {})}, checklists={"main": {
        "beasts": {"name": "Beasts", "sections": [{"id": "s", "items": [
            {"id": "deer", "name": "Deer"}, {"id": "crow", "name": "Crow"}]}]},
        "gear": {"name": "Gear", "sections": [{"id": "s", "items": [
            {"id": "bag", "name": "Bag"}, {"id": "hat", "name": "Hat"}]}]},
    }})
    checklists = packs / "valley" / "main" / "checklists"
    # deer: public points only; crow: local groups replace its points
    (checklists / "beasts.locations.json").write_text(json.dumps(
        {"deer": [[-10, 10], [-10, 40], [-90, 10]], "crow": [[-1, 1]]}))
    (checklists / "beasts.locations.local.json").write_text(json.dumps({
        "source": "t",
        "groups": [{"id": "always", "name": "Always"}, {"id": "net", "name": "Net", "on": False}],
        "items": {"crow": {"groups": {"always": [[-5, 5, 0, 0]], "net": [[-6, 6], [-50, 50]]}}},
    }))
    (checklists / "gear.guide.local.json").write_text(json.dumps(GUIDE))
    (packs / "valley" / "main" / "areas.local.json").write_text(json.dumps(AREAS))
    return packs


@pytest.fixture
def client(tmp_path, root):
    return TestClient(create_app(root, tmp_path / "cairn.db"))


def counts(client, query=""):
    return client.get(f"{BASE}/lives-here{query}").json()["counts"]


def test_areas_lists_valid_types_regions_groups_and_deposit_guides(client):
    data = client.get(f"{BASE}/areas").json()
    assert [t["id"] for t in data["types"]] == ["game", "birds"]
    assert [(r["id"], r["spoiler"]) for r in data["regions"]] == [("north", None), ("south", "two")]
    assert data["circle"] == {"min": 2, "max": 30, "default": 10}
    assert [g["id"] for g in data["groups"]] == ["always", "net"]
    assert [g["id"] for g in data["deposit_groups"]] == ["bags"]
    assert data["deposit_groups"][0]["items"][0]["key"] == "check:gear/bag"


def test_a_game_without_the_file_has_no_types_or_regions(client, root):
    (root / "valley" / "main" / "areas.local.json").unlink()
    data = client.get(f"{BASE}/areas").json()
    assert (data["types"], data["regions"], data["circle"]) == ([], [], None)
    assert counts(client) == {"beasts/deer": 3, "beasts/crow": 3}


def test_counts_in_a_region_leave_out_points_outside_it(client):
    assert counts(client, "?region=north") == {"beasts/deer": 1, "beasts/crow": 2}


def test_counts_in_a_circle(client):
    assert counts(client, "?lat=-10&lng=10&radius=1") == {"beasts/deer": 1}
    assert counts(client, "?lat=-10&lng=10&radius=8") == {"beasts/deer": 1, "beasts/crow": 2}


def test_switched_off_mode_groups_are_not_counted(client):
    assert counts(client, "?region=north&off=net") == {"beasts/deer": 1, "beasts/crow": 1}


def test_hidden_regions_are_neither_counted_nor_answered(client):
    assert counts(client, "?hide=two")["beasts/deer"] == 2
    assert counts(client, "?lat=-90&lng=10&radius=3&hide=two") == {}
    assert client.get(f"{BASE}/lives-here?region=south&hide=two").status_code == 404
    assert client.get(f"{BASE}/lives-here?region=nowhere").status_code == 404


def test_circle_needs_all_of_its_numbers(client):
    assert client.get(f"{BASE}/lives-here?lat=-10&lng=10").status_code == 422
    assert client.get(f"{BASE}/lives-here?lat=nan&lng=10&radius=3").status_code == 422


def test_all_guides_come_in_one_answer_with_groups_as_references(client, root):
    guide = root / "valley" / "main" / "checklists" / "gear.guide.local.json"
    doc = {**GUIDE, "groups": [*GUIDE["groups"], {"id": "again", "title": "Again", "items": ["bag", "hat"]}]}
    guide.write_text(json.dumps(doc))
    data = client.get(f"{BASE}/guides").json()
    assert data["items"] == {
        f"gear/{i}": client.get(f"{BASE}/guides/gear/{i}").json()["entry"] for i in ("bag", "hat")
    }
    assert data["groups"] == [
        {"id": "bags", "checklist": "gear", "title": "Bags", "note": None, "deposit": "post",
         "items": ["gear/bag"]},
        {"id": "other", "checklist": "gear", "title": "Other", "note": None, "deposit": None,
         "items": ["gear/hat"]},
        {"id": "again", "checklist": "gear", "title": "Again", "note": None, "deposit": None,
         "items": ["gear/bag", "gear/hat"]},
    ]


def test_a_broken_guide_file_leaves_the_other_lists_in_the_batch(tmp_path, root):
    checklists = root / "valley" / "main" / "checklists"
    (checklists / "beasts.guide.local.json").write_text(json.dumps({"items": {"deer": {"how": "Track it."}}}))
    client = TestClient(create_app(root, tmp_path / "cairn.db"))
    assert sorted(client.get(f"{BASE}/guides").json()["items"]) == ["beasts/deer", "gear/bag", "gear/hat"]
    (checklists / "gear.guide.local.json").write_text("{not json")
    data = client.get(f"{BASE}/guides").json()
    assert (list(data["items"]), data["groups"]) == (["beasts/deer"], [])


def test_a_mode_without_guides_has_an_empty_batch(tmp_path, root):
    (root / "valley" / "main" / "checklists" / "gear.guide.local.json").unlink()
    client = TestClient(create_app(root, tmp_path / "cairn.db"))
    assert client.get(f"{BASE}/guides").json() == {"items": {}, "groups": []}


def test_counts_in_a_box_include_its_edges(client):
    assert counts(client, "?south=-10&west=5&north=-5&east=10") == {"beasts/deer": 1, "beasts/crow": 2}


def test_a_box_leaves_hidden_regions_out(client):
    everything = "south=-100&west=0&north=0&east=100"
    assert counts(client, f"?{everything}")["beasts/deer"] == 3
    assert counts(client, f"?{everything}&hide=two")["beasts/deer"] == 2


def test_region_and_circle_win_over_a_box(client):
    box = "south=-90&west=10&north=-90&east=10"
    assert counts(client, f"?region=north&{box}") == counts(client, "?region=north")
    assert counts(client, f"?lat=-10&lng=10&radius=1&{box}") == {"beasts/deer": 1}


@pytest.mark.parametrize("query", [
    "south=-10", "south=-10&west=5&north=-5", "south=nan&west=5&north=-5&east=10",
    "south=-10&west=5&north=inf&east=10", "south=-5&west=5&north=-10&east=10",
    "south=-10&west=10&north=-5&east=5",
])
def test_a_bad_box_is_refused(client, query):
    r = client.get(f"{BASE}/lives-here?{query}")
    assert (r.status_code, r.json()["detail"]) == (422, "a box needs south, west, north and east")


@pytest.mark.parametrize(("value", "owned"), [
    ("0x0000000B", "0000000b"), ("0000000b", None), ("0x12", None), (11, None), ([], None),
])
def test_a_recipe_says_which_save_item_means_owned(tmp_path, root, caplog, value, owned):
    guide = root / "valley" / "main" / "checklists" / "gear.guide.local.json"
    guide.write_text(json.dumps({"items": {"bag": {"how": "Buy it.", "owned": value}, "hat": {"owned": "0x0000000c"}}}))
    with caplog.at_level("WARNING", logger="cairn"):
        client = TestClient(create_app(root, tmp_path / "cairn.db"))
    entry = client.get(f"{BASE}/guides/gear/bag").json()["entry"]
    assert entry.get("owned") == owned
    assert client.get(f"{BASE}/guides").json()["items"]["gear/bag"] == entry
    assert client.get(f"{BASE}/guides/gear/hat").json()["entry"] == {"owned": "0000000c", "confirmed": True}
    assert any("owned must be" in r.getMessage() for r in caplog.records) is (owned is None)
    assert client.get(f"{BASE}/progress").json()["done"] == []
