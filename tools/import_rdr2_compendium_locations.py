"""Where to find RDR2 compendium animals, wild horses, plants and common fish, from RDOMap.

Usage:
    git clone https://github.com/jeanropke/RDOMap.git /tmp/rdomap
    uv run python tools/import_rdr2_compendium_locations.py /tmp/rdomap packs

Writes packs/rdr2/story/checklists/{animals,horses,plants,fish}.locations.json:
{item id: [[lat, lng], ...]}, which the checklist's "Show on map" draws.

Source: jeanropke/RDOMap (Unlicense): data/animal_spawns.json (static spawn points
per spawn group, "x" = lat, "y" = lng, the same map units as Cairn's RDR2 map),
data/plants.json and data/hm.json (its "fish" group, "lat"/"lng" in the same map
units). These are Red Dead Online's spawns: the same world as Story mode
and mostly the same places, but not exactly (no Guarma, for one). Points closer
than GRID map units are merged, which keeps the files small (0.25 units is about
23 pixels at the closest zoom).

A spawn group is a kind of spawn point, not a compendium species: ANIMALS_DUCKS
spawns mallards and Pekin ducks alike. SPAWN_GROUPS below says which entries each
group can produce; groups for poisoned, rabid, spirit or generic animals are left
out on purpose, and so are the legendary animals, which have their own map markers.
The legendary fish have no points in hm.json; they keep their own pins.

The red swamp crayfish has no spawn group either: its points are the crayfish holes of
data/singleplayer.json, the one Story mode list used here.
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path

import yaml

GRID = 0.25

# Spawn group (data/animal_spawns.json) -> compendium animal item ids (checklists/animals.yaml).
SPAWN_GROUPS = {
    "ANIMALS_ALLIGATOR": ["american-alligator"],
    "ANIMALS_ALLIGATOR_SML": ["american-alligator-small"],
    "ANIMALS_ARMADILLO": ["nine-banded-armadillo"],
    "ANIMALS_BADGER": ["american-badger"],
    "ANIMALS_BATS": ["little-brown-bat"],
    "ANIMALS_BEAR": ["grizzly-bear"],
    "ANIMALS_BEARBLACK": ["american-black-bear"],
    "ANIMALS_BEAVER": ["north-american-beaver"],
    "ANIMALS_BLUEJAY": ["blue-jay"],
    "ANIMALS_BOAR": ["wild-boar"],
    "ANIMALS_BUCK": ["whitetail-buck"],
    "ANIMALS_BUFFALO": ["american-bison"],
    "ANIMALS_BULL": ["angus-bull", "devon-bull", "hereford-bull"],
    "ANIMALS_BULLFROG": ["american-bullfrog"],
    "ANIMALS_CALIFORNIA_CONDOR": ["californian-condor"],
    "ANIMALS_CARDINALS": ["northern-cardinal"],
    "ANIMALS_CAT": ["american-domestic-cat"],
    "ANIMALS_CEDARWAXWING": ["cedar-waxwing"],
    "ANIMALS_CHICKENS": ["dominique-chicken", "java-chicken", "leghorn-chicken"],
    "ANIMAL_HEN": ["dominique-chicken", "java-chicken", "leghorn-chicken"],
    "ANIMALS_ROOSTER": ["dominique-rooster", "java-rooster", "leghorn-rooster"],
    "ANIMALS_CHIPMUNK": ["western-chipmunk"],
    "ANIMALS_CORMORANT": ["double-crested-cormorant"],
    "ANIMALS_CORMORANT_SOUTH": ["neotropic-cormorant"],
    "ANIMALS_COUGAR": ["cougar"],
    "ANIMALS_COWS": ["florida-cracker-cow"],
    "ANIMALS_COYOTES": ["california-valley-coyote"],
    "ANIMALS_CRAB": ["cuban-land-crab"],
    "ANIMALS_CRANEWHOOPING": ["whooping-crane"],
    "ANIMALS_CROWS": ["american-crow"],
    "ANIMALS_DEER": ["whitetail-deer"],
    "ANIMALS_DOG_AUSTRALIANSHEPERD": ["australian-shepherd"],
    "ANIMALS_DOG_BLUETICKCOONHOUND": ["bluetick-coonhound"],
    "ANIMALS_DOG_CATAHOULACUR": ["catahoula-cur"],
    "ANIMALS_DOG_CHESBAYRETRIEVER": ["chesapeake-bay-retriever"],
    "ANIMALS_DOG_COLLIE": ["border-collie"],
    "ANIMALS_DOG_HOUND": ["american-fox-hound"],
    "ANIMALS_DOG_HUSKY": ["siberian-husky"],
    "ANIMALS_DOG_LAB": ["labrador-retriever"],
    "ANIMALS_DOG_STREET": ["mutt"],
    "ANIMALS_DOGS_STREET": ["mutt"],
    "ANIMALS_DOG_HOBO": ["mutt"],
    "ANIMALS_DONKEY": ["standard-donkey"],
    "ANIMALS_DUCKS": ["mallard-duck", "pekin-duck"],
    "ANIMALS_EAGLES": ["bald-eagle", "golden-eagle"],
    "ANIMALS_EGRET": ["little-egret", "snowy-egret", "reddish-egret"],
    "ANIMALS_ELK": ["rocky-mountain-bull-elk"],
    "ANIMALS_ELK_FEMALE": ["rocky-mountain-cow-elk"],
    "ANIMALS_FOX": ["american-red-fox", "american-gray-fox", "silver-fox"],
    "ANIMALS_GILAMONSTER": ["banded-gila-monster"],
    "ANIMALS_GOAT": ["alpine-goat"],
    "ANIMALS_GOOSE": ["canada-goose"],
    "ANIMALS_HAWKS": ["red-tailed-hawk", "ferruginous-hawk", "rough-legged-hawk"],
    "ANIMALS_HERONS": ["great-blue-heron", "tricolored-heron"],
    "ANIMALS_IGUANA": ["green-iguana"],
    "ANIMALS_IGUANA_DESERT": ["desert-iguana"],
    "ANIMALS_JAVELINA": ["collared-peccary"],
    "ANIMALS_LOON": ["common-loon", "pacific-loon", "yellow-billed-loon"],
    "ANIMALS_MOOSE": ["western-bull-moose", "western-moose"],
    "ANIMALS_MULE": ["mule"],
    "ANIMALS_MUSKRAT": ["american-muskrat"],
    "ANIMALS_ORIOLE": ["baltimore-oriole"],
    "ANIMALS_ORIOLE_HOODED": ["hooded-oriole"],
    "ANIMALS_OWL": ["great-horned-owl", "coastal-horned-owl"],
    "ANIMALS_OWL_WEST": ["californian-horned-owl"],
    "ANIMALS_OXEN": ["angus-ox", "devon-ox"],
    "ANIMALS_PANTHER": ["panther", "florida-panther"],
    "ANIMALS_PELICAN": ["american-white-pelican", "brown-pelican"],
    "ANIMALS_PHEASANTS": ["ring-necked-pheasant", "chinese-ring-necked-pheasant"],
    "ANIMALS_PIGEONS": ["rock-pigeon", "band-tailed-pigeon"],
    "ANIMALS_PIGS": ["berkshire-pig", "big-china-pig", "old-spot-pig"],
    "ANIMALS_POSSUMS": ["virginia-opossum"],
    "ANIMALS_PRAIRIE_CHICKEN": ["greater-prairie-chicken"],
    "ANIMALS_PRONGHORN": ["american-pronghorn-buck"],
    "ANIMALS_PRONGHORN_FEMALE": ["american-pronghorn-doe"],
    "ANIMALS_PRONGHORN_DESERT": ["baja-california-pronghorn-buck", "sonoran-pronghorn-buck"],
    "ANIMALS_PRONGHORN_DESERT_FEMALE": ["baja-california-pronghorn-doe", "sonoran-pronghorn-doe"],
    "ANIMALS_QUAIL": ["california-quail"],
    "ANIMALS_RABBIT": ["black-tailed-jackrabbit"],
    "ANIMALS_RACCOON": ["north-american-raccoon"],
    "ANIMALS_RAM": ["rocky-mountain-bighorn-ram"],
    "ANIMALS_RAM_FEMALE_ROCKY": ["rocky-mountain-bighorn-sheep"],
    "ANIMALS_RAM_DESERT": ["desert-bighorn-ram"],
    "ANIMALS_RAM_FEMALE_DESERT": ["desert-bighorn-sheep"],
    "ANIMALS_RAM_SIERRA": ["sierra-nevada-bighorn-ram"],
    "ANIMALS_RAM_FEMALE_SIERRA": ["sierra-nevada-bighorn-sheep"],
    "ANIMALS_RAT": ["black-rat", "brown-rat"],
    "ANIMALS_RAVENS": ["western-raven"],
    "ANIMALS_ROBIN": ["american-robin"],
    "ANIMALS_SEAGULL": ["herring-gull", "ring-billed-gull", "laughing-gull"],
    "ANIMALS_SHEEP": ["merino-sheep"],
    "ANIMALS_SKUNK": ["striped-skunk"],
    "ANIMALS_SNAKE_BLACKTAILRATTLE": ["black-tailed-rattlesnake"],
    "ANIMALS_SNAKE_COPPER": ["northern-copperhead-snake", "southern-copperhead-snake"],
    "ANIMALS_SNAKE_FERDELANCE": ["fer-de-lance-snake"],
    "ANIMALS_SONGBIRD": ["scarlet-tanager-songbird"],
    "ANIMALS_SONGBIRD_WEST": ["western-tanager-songbird"],
    "ANIMALS_SPARROWS": ["american-tree-sparrow", "eurasian-tree-sparrow", "golden-crowned-sparrow"],
    "ANIMALS_SPARROW_RIGS": ["american-tree-sparrow", "eurasian-tree-sparrow", "golden-crowned-sparrow"],
    "ANIMALS_SPOONBILL": ["roseate-spoonbill"],
    "ANIMALS_SQUIRREL": ["western-gray-squirrel", "american-red-squirrel", "black-squirrel"],
    "ANIMALS_TOAD": ["western-toad"],
    "ANIMALS_TOAD_DESERT": ["sonoran-desert-toad"],
    "ANIMALS_TURKEYS": ["eastern-wild-turkey", "rio-grande-wild-turkey"],
    "ANIMALS_TURKEYS_WILD": ["eastern-wild-turkey", "rio-grande-wild-turkey"],
    "ANIMALS_TURTLE": ["alligator-snapping-turtle"],
    "ANIMALS_VULTURES": ["western-turkey-vulture"],
    "ANIMALS_VULTURES_EAST": ["eastern-turkey-vulture"],
    "ANIMALS_WATERSNAKE": ["northern-water-snake", "midland-water-snake"],
    "ANIMALS_WOLF": ["gray-wolf", "timber-wolf"],
    "ANIMALS_WOODPECKER": ["pileated-woodpecker", "red-bellied-woodpecker"],
}
# Wild horse spawn groups -> compendium horse breeds (checklists/horses.yaml).
HORSE_PREFIX = "ANIMAL_HORSE_WILD_"
# data/plants.json keys that differ from the compendium plant ids (checklists/plants.yaml).
PLANT_IDS = {"black_berry": "blackberry", "black_currant": "blackcurrant", "wild_carrots": "wild-carrot"}
# data/singleplayer.json group with the red swamp crayfish's holes.
CRAYFISH_HOLES = "sp_crayfish_holes"

# data/hm.json "fish" keys -> compendium fish item ids (checklists/fish.yaml).
FISH = {
    "fish_bluegill": ["bluegill"],
    "fish_bullheadcat_brown": ["bullhead-catfish"],
    "fish_chainpickerel": ["chain-pickerel"],
    "fish_channelcatfish": ["channel-catfish"],
    "fish_lake_sturgeon": ["lake-sturgeon"],
    "fish_largemouthbass": ["largemouth-bass"],
    "fish_longnosegar": ["longnose-gar"],
    "fish_muskie_clear": ["muskie"],
    "fish_northernpike": ["northern-pike"],
    "fish_perch": ["perch"],
    "fish_redfinpickerel": ["redfin-pickerel"],
    "fish_rockbass": ["rock-bass"],
    "fish_smallmouthbass": ["smallmouth-bass"],
    "fish_salmon_sockeye": ["sockeye-salmon"],
    "fish_steelheadtrout": ["steelhead-trout"],
}


def thin(points: list[tuple[float, float]]) -> list[list[float]]:
    """One point per GRID cell, rounded to two decimals."""
    seen, out = set(), []
    for lat, lng in points:
        cell = (round(lat / GRID), round(lng / GRID))
        if cell not in seen:
            seen.add(cell)
            out.append([round(lat, 2), round(lng, 2)])
    return out


def write(path: Path, data: dict[str, list[tuple[float, float]]], ids: set[str]) -> None:
    unknown = set(data) - ids
    if unknown:
        sys.exit(f"{path.name}: not in the checklist: {sorted(unknown)}")
    body = {k: thin(v) for k, v in sorted(data.items()) if v}
    path.write_text(json.dumps(body, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"  {path.name}: {len(body)} of {len(ids)} entries, {sum(len(v) for v in body.values())} points")


def checklist_ids(path: Path) -> set[str]:
    return {i["id"] for s in yaml.safe_load(path.read_text(encoding="utf-8"))["sections"] for i in s["items"]}


def main(rdomap: Path, packs: Path) -> None:
    out = packs / "rdr2" / "story" / "checklists"
    commit = subprocess.run(["git", "-C", str(rdomap), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    print(f"RDOMap {commit or '(not a git checkout)'}")
    spawns = json.loads((rdomap / "data" / "animal_spawns.json").read_text(encoding="utf-8"))
    missing = sorted(set(SPAWN_GROUPS) - set(spawns))
    if missing:
        print(f"  spawn groups no longer in RDOMap: {missing}")

    animals: dict[str, list] = {}
    for group, items in SPAWN_GROUPS.items():
        for item in items:
            animals.setdefault(item, []).extend((p["x"], p["y"]) for p in spawns.get(group, []))
    story = json.loads((rdomap / "data" / "singleplayer.json").read_text(encoding="utf-8"))
    holes = next((g["locations"] for g in story if g["key"] == CRAYFISH_HOLES), [])
    if not holes:
        sys.exit(f"singleplayer.json: no {CRAYFISH_HOLES}")
    animals["red-swamp-crayfish"] = [(p["x"], p["y"]) for p in holes]
    write(out / "animals.locations.json", animals, checklist_ids(out / "animals.yaml"))

    horses: dict[str, list] = {}
    for group, points in spawns.items():
        if group.startswith(HORSE_PREFIX):
            breed = group[len(HORSE_PREFIX):].lower().replace("_", "-")
            horses.setdefault(breed, []).extend((p["x"], p["y"]) for p in points)
    write(out / "horses.locations.json", horses, checklist_ids(out / "horses.yaml"))

    plant_ids = checklist_ids(out / "plants.yaml")
    plants: dict[str, list] = {}
    for plant in json.loads((rdomap / "data" / "plants.json").read_text(encoding="utf-8")):
        item = PLANT_IDS.get(plant["key"], re.sub(r"_", "-", plant["key"]))
        if item in plant_ids:
            plants.setdefault(item, []).extend((p["x"], p["y"]) for p in plant["locations"])
        else:
            print(f"  plant {plant['key']!r} isn't in the story compendium; skipped")
    write(out / "plants.locations.json", plants, plant_ids)

    hm = json.loads((rdomap / "data" / "hm.json").read_text(encoding="utf-8"))
    fish_groups = next((g["data"] for g in hm if g["key"] == "fish"), [])
    missing = sorted(set(FISH) - {e["key"] for e in fish_groups})
    if missing:
        print(f"  fish keys no longer in RDOMap: {missing}")
    unknown = sorted({e["key"] for e in fish_groups} - set(FISH))
    if unknown:
        sys.exit(f"hm.json: fish keys not in FISH: {unknown}")
    fish: dict[str, list] = {}
    for entry in fish_groups:
        for item in FISH[entry["key"]]:
            fish.setdefault(item, []).extend((p["lat"], p["lng"]) for p in entry["data"])
    write(out / "fish.locations.json", fish, checklist_ids(out / "fish.yaml"))


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(Path(sys.argv[1]), Path(sys.argv[2]))
