# Pack format (format 1)

A **game pack** is a directory under `packs/` named after the game id. It holds one or more **modes**, which are what progress is tracked against.

```
packs/<game-id>/
  game.yaml                        format version, name, platforms, sources, maps
  assets/                          optional files the UI can load, such as map images
  <mode-id>/
    mode.yaml                      categories and options for this mode
    markers/<category-id>.yaml     markers in one category
    checklists/<checklist-id>.yaml one checklist, such as story missions
```

A mode needs marker categories, checklists, or both.

Ids match `[a-z0-9][a-z0-9_-]*` and must equal their directory names. Packs are validated at startup. A broken pack stops the app with a list of every problem found, rather than loading partly.

## game.yaml

```yaml
format: 1                      # required; Cairn refuses formats it does not know
id: rdr2
name: Red Dead Redemption 2
platforms:                     # optional; used by sync adapters
  steam: {app_id: 1174180}
  save: {format: rdr1}         # optional; this game's save files can be imported (formats: cairn/saves.py)
sources:                       # optional; shown in the UI footer
  - {name: ..., url: ..., licence: ...}

theme:                         # optional; the game's colours in Cairn (all #rrggbb, any subset)
  bg: "#131011"                # page background (keep it dark: the UI's other colours assume so)
  panel: "#1d1718"             # panels and cards
  panel_2: "#2a2122"           # inputs and buttons
  border: "#3e3132"
  text: "#ede6df"
  muted: "#a89c94"             # secondary text
  accent: "#e05a4e"            # highlights; also used as text, so keep it >= 4.5:1 on panel
  on_accent: "#1b1b1b"         # text on accent-coloured buttons and tabs
maps:                          # optional; a game with no maps is checklist-only
  - id: world
    name: World
    tiles:                     # a tile pyramid ...
      url: https://.../{z}/{x}/{y}.jpg
      attribution: ...         # HTML shown on the map
      bounds: [[-144, 0], [0, 176]]   # optional; the area that has tiles
    bounds: [[-160, -120], [25, 250]] # required for tiles: pan limit and where markers may go
    center: [-70, 111.75]             # required for tiles
    zoom: 3
    min_zoom: 2
    max_zoom: 7
    metres_per_unit: 64.43     # optional: how far one map unit is in the game world; a marker's sheet then gives the
                               # distance to the closest unfound things
    styles:                    # optional: other looks for the same map, picked under the map
      - id: sepia              # controls ("Default" is the tiles above)
        name: Sepia
        background: "#2b2419"  # optional: shown where there are no tiles
        default: true          # optional: shown until the browser picks another (one style at most)
        tiles:
          url: https://.../sepia/{z}/{x}/{y}.png   # or a path inside assets/
          attribution: ...
          max_zoom: 6          # optional: the deepest zoom with tiles; closer, they're scaled up

  - id: farm
    name: Farm
    image:                     # ... or one image
      url: maps/farm.png       # a path inside assets/, or an http(s) URL
      width: 1280
      height: 1040
    # bounds and center come from the image size; zoom defaults to 0, min -3, max 3
    # styles: an image map can have styles too: each is a tile pyramid over the image's pixels
    # (zoom 0 is the image's own size; tile x, y at zoom z covers pixels 256x/2^z to 256(x+1)/2^z).
    # It's drawn over the image from zoom 0 in, and the picker's first choice, "Image", hides it.
```

A game with a Steam app id (`platforms.steam.app_id`) also shows its Steam logo under the game
picker and its library banner at the top of the Checklist and History views. The browser loads
both from Steam's CDN (`cdn.cloudflare.steamstatic.com/steam/apps/<id>/logo.png` and
`library_hero.jpg`); nothing is stored. If they don't load, the page just has the colours.

Positions use Leaflet's `CRS.Simple` and are written `[lat, lng]` in the map's own units, not real-world coordinates.

- **Tile maps:** the tile pyramid's units. For RDR2 these match jeanropke's data.
- **Image maps:** pixels with the origin at the image's top-left corner, written `[-y, x]`. The image spans `[[-height, 0], [0, width]]`.

### map-styles.yaml (local only)

A game folder in a server's data volume can also hold `map-styles.yaml`: more styles for its maps, for tiles that are fine to use at home but not to publish. Pack upgrades never ship or replace it, and a mistake in it is logged and skipped rather than stopping the game from loading. It maps a map id to a list of styles in the format above:

```yaml
world:
  - id: dark
    name: Dark
    background: "#3d3d3d"
    tiles: {url: "rdomap/darkmode/{z}/{x}_{y}.webp", attribution: "..."}
```

A local style marked `default: true` takes over from a pack's default. `tools/add_rdomap_styles.py` writes one for RDR2, and `tools/add_gtadb_map.py` one for GTA VI. Never commit these files (`.gitignore` covers `packs/*/map-styles.yaml`, `packs/*/assets/rdomap/` and `packs/*/assets/gtadb/`).

Image files for commercial games are usually copyrighted. Leave them out of the repo: add them to `assets/` in your own data volume, or point at a URL you are allowed to use.

## mode.yaml

```yaml
id: story
name: Story
maps: [world]                  # optional; which game maps this mode uses, in order. Default: all
previous_ids: [rdr2]           # optional; old ids whose saved progress moves to this mode

variant:                       # optional; one dimension markers can belong to
  label: Cycle
  values: [1, 2, 3, 4, 5, 6]

spoilers:                      # optional; ordered levels checklist entries can be hidden behind
  label: Chapter
  levels:
    - {id: ch1, name: Chapter 1}   # names are shown while a level is still hidden,
    - {id: ch2, name: Chapter 2}   # so keep them spoiler-free

spoiler_areas:                 # optional; map regions whose pins are hidden behind a level
  - map: world                 # a map id from game.yaml
    spoiler: ch2               # a level id from spoilers
    polygon:                   # [lat, lng] points in map units, at least 3 (edges included)
      - [-141, 0]
      - [-96, 0]
      - [-96, 93]
      - [-141, 93]

categories:
  - id: dinosaur_bones
    name: Dinosaur bones
    group: Collectibles        # group heading in the map's sidebar
    colour: "#e0c068"
    tracked: true              # false = landmark: shown, not counted, not markable
    expected_total: 30         # optional; counts markers not yet placed
    description: ""            # optional; shown on the category's marker sheets
    shown: true                # optional; false starts the layer hidden on the map
    icon: bone                 # optional; the map pin's icon, a name from web/icons.js
```

Zoomed in (from two levels short of the map's closest zoom), markers are map pins in the category's colour with its icon, pointing at the spot; further out they are dots. A category without an `icon` gets pins with a plain dot. The icons are generic line drawings (`web/icons.js`: bag, bone, card, chest, fish, …); add a new one there, and a test checks every icon a pack names exists.

## markers/<category-id>.yaml

```yaml
- id: bone-near-rhodes        # unique within the category
  name: Bone near Rhodes
  map: world                  # optional; defaults to the mode's first map
  pos: [-53.75, 98.125]       # [lat, lng]; must be inside the map's bounds
  notes: On the ridge.        # optional
  links: [https://...]        # optional
  variant: "1"                # optional; one of the mode's variant values
  save: found:bone_02         # optional; save-file fact that marks this marker done (see below)
  item: a-game-at-dinner      # optional; in a category a checklist owns, the entry this pin is
```

Edits made in the app rewrite the whole category file, and comments in it are not kept.

## checklists/<checklist-id>.yaml

```yaml
name: Story missions
group: Story                   # sidebar heading; default "Checklists"
order: 10                      # optional; lists show by order (default 100), then id
counted: false                 # optional; entries can be marked but stay out of the mode's overall totals
markers: treasure              # optional; a category (tracked: false) whose pins are this list's items
previous_ids: [compendium]     # optional; old checklist ids whose saved progress moves here
sections:
  - id: ch2                    # unique within the checklist
    name: "Chapter 2: Horseshoe Overlook"   # hidden while the section's level is hidden
    spoiler: ch2               # optional; a level id from mode.yaml
    items:
      - id: who-is-not-without-sin   # unique within the whole checklist
        name: Who Is Not Without Sin
        spoiler: ch3           # optional; overrides the section's level
        notes: ...             # optional
        links: [https://...]   # optional
        steam: Achievement12   # optional; Steam achievement API name that marks this done when synced
        save: mission:12       # optional; save-file fact that marks this done when a save is imported
        implies: [check:story/x, marker:graves/grave-01]   # optional; items (entries or markers) certainly done once this is
        secret: true           # optional; like a hidden achievement, name and notes stay hidden until done
        needs: {of: checklist:animals, count: 50}   # optional; done once 50 of that list's entries are
```

`tools/import_steam_achievements.py` generates an achievements checklist from Steam's achievement list.

Sections and entries without a spoiler level are always shown.

**Entries done by a count** (`needs`), for goals such as "discover any 50 animal species".
`of` names what is counted: `checklist:<id>` (every entry of that checklist), `category:<id>`
(every marker of a tracked category) or a list of item keys. `count` is how many must be done;
left out, it is all of them. The entry is done while the count is met, worked out each time and
never stored, so unticking something it counts can untick it again. The player can still tick it
by hand, for when the game counts something Cairn hasn't. An entry can't count itself or another
entry with `needs`.


**A checklist that owns a marker category** (`markers: <category id>`). Use it when the map pins
only approximate a list of steps, such as RDR2's treasure hunts, where some steps have no position.
A pin whose id equals an item id is that item: it shows as found when the item is done, and marking
it found ticks the item. A pin with `item: <item id>` is that item instead, so several pins can be
one entry, such as a Skyrim skill book with copies in several places: any copy's pin ticks the book.
`item:` must name an entry of the owning checklist, and like `save:` it belongs to the pack, so an
update brings it to a player's edited copies of the bundled markers. The map's sidebar shows one row, in the category's group, with the checklist's
count and the category's colour; clicking the row shows or hides the pins. The category must be
`tracked: false`, so nothing is counted twice.

**Renaming or splitting a checklist** (`previous_ids`). Saved progress is keyed
`check:<checklist>/<item>`. List the old checklist id in `previous_ids` and, on start, Cairn
moves every profile's done marks, unticks and notes from `check:<old>/<item>` to the item of the
same id in this checklist (a restored backup is moved the same way). Several checklists may name
the same old id, so one checklist can be split into many. An old id may not still be a checklist
of the mode. Pack upgrades remove a bundled file the new bundle no longer has, unless the user
changed it.

**Where to find each entry** (`checklists/<checklist-id>.locations.json`, optional). A JSON
object of item id to a list of `[lat, lng]` points on the mode's default map:

```json
{"nine-banded-armadillo": [[-81.2, 37.5], [-80.9, 38.1]]}
```

Each entry with points gets a "Show where to find it on the map" link that draws them (served one
entry at a time by `GET .../locations/<checklist>/<item>`). Unknown item ids are a pack error.

**How to get each entry** (`checklists/<checklist-id>.guide.local.json`, optional and local only). A JSON object with any subset of `source`, `groups` and `items`; every field is optional and a malformed entry is logged and skipped, never a pack error. The file is never committed (`.gitignore` covers `packs/*/*/checklists/*.guide.local.json`) and, like `locations.local.json`, is re-read on request when its mtime changes. Its text is shown as written: the mode's translation catalogue does not touch it.

```json
{
  "source": "example.org",
  "groups": [{"id": "satchels", "title": "Satchels", "note": "optional text", "items": ["satchel-a", "satchel-b"]}],
  "items": {
    "satchel-a": {
      "ingredients": [
        {"id": "deer-pelt", "name": "Perfect deer pelt", "qty": 1, "quality": "perfect",
         "where": {"checklist": "animals", "item": "white-tailed-deer"}}
      ],
      "unlock": ["text"], "available": "text", "missable": "text", "how": "text",
      "effect": "text", "price": "text", "places": ["text"],
      "sources": [{"label": "text", "url": "https://example.org"}],
      "confirmed": true, "conflict": "text", "owned": "0x0000000B"
    }
  }
}
```

- `groups`: ordered list of `{id, title, note?, items}`; members keep the file's order and unknown items are skipped. The group's needs are summed by ingredient name and quality in the page.
- `items`: maps an item id to its guide. `ingredients` is a list of `{id, name, qty?, quality?, where?}`; `id` is unique within the item and `qty` defaults to 1. `unlock` and `places` are lists of text; `available`, `missable`, `how`, `effect`, `price` and `conflict` are text; `sources` is a list of `{label?, url}`; `confirmed` is a boolean. `owned` is the item's code in the save (`0x` and 8 hex digits, like an ingredient's `save`): it says the player has the item and never marks progress.
- `where` names another checklist entry as `{checklist, item}`. It is kept only when that entry exists in the mode and has locations to draw ("Show where to find it on the map"); otherwise the ingredient stays, without the map button. `sources[].url` must be `http` or `https`.
- The mode API lists each checklist's `guided` item ids. `GET /api/games/<game>/modes/<mode>/guides/<checklist>/<item>` serves the item's guide and, when it belongs to a group, every member's entry; 404 when the item has no guide.
- `GET /api/games/<game>/modes/<mode>/guides` serves every guide of the mode at once: `{"items": {"<checklist>/<item>": entry}, "groups": [{id, checklist, title, note, deposit, items}]}`, where a group's `items` are references (`<checklist>/<item>`), not copies of the entries. Checklists without a readable guide are left out.

A profile's delivered ingredient counts are a mode setting (`PUT .../settings` with `delivered`, stored under the `delivered` key): `{item key: {ingredient id: count}}`, at most 500 items, 2000 counts and 64000 bytes, each count checked against that item's guide and quantity. Counts for an ingredient the guide no longer has are left out when the page loads. They never count towards progress or the percentage. Backups carry the setting (a backup's value is used only when the profile has none, like `reveal`); the CSV export lists entries only and carries no settings.


## What missions unlock (local only)

`<mode>/unlocks.local.json` feeds the "Unlocks" part of a mission's sheet and the ability level on the Now screen. Never commit it.

```json
{"missions": {"story/first-job": {"sold": [{"en": "Long rifle"}], "given": ["Rope"]}},
 "ability": {"name": {"en": "Sharp eye"}, "levels": [{"about": "text", "mission": "story/first-job"}]}}
```

- `missions`: what shops sell only after the mission (`sold`) and what the mission hands over (`given`), keyed by `<checklist>/<item>`. `limited: true` says that some of what is sold is only in certain shops or regions. Names are text or `{language: text}`.
- `ability`: its name and levels in order, each with what it does and the mission that gives it. One unusable level drops the whole ability.
- `GET /api/games/<game>/modes/<mode>/unlocks` serves the missions and, when the profile's last save records it, `{name, level, about, next}`. For a save imported before the level was kept, it is counted from the missions that save ticked; no level is given when one of them was ticked another way. The page names a mission only when it is open at the reveal level.

## Camp upgrades (local only)

`<mode>/camp.local.json` feeds the "Camp" block of the Now screen and a line in the "Unlocks" part of the mission that opens the ledger. Never commit it.

```json
{"name": {"en": "Camp ledger"}, "mission": "story/first-job", "until": ["story/last-job"],
 "upgrades": [{"id": "coop", "name": "Chicken coop", "from": "ch2", "steps": [{"price": "$10", "about": "Better stew."}]}]}
```

- `mission` opens the ledger. Once a mission in `until` is done, the save no longer tells what was bought and the block goes away.
- `upgrades`: each with its steps in order, and optionally the reveal level it shows from (`from`). `id` is the save reader's name for it (`RDR2_CAMP_UPGRADES`). Names, prices and `about` are text or `{language: text}`. One unusable part drops the whole file.
- The `unlocks` route above carries the upgrades as `camp`, `[{name, bought, steps, next, from}]`, only when the profile's last save records all of them. A save imported before this was kept shows nothing until the next import.

## Species types and regions (local only)

`<mode>/areas.local.json` groups the animals and plants shown on the map and feeds "What's here". Never commit it.

```json
{"types": [{"id": "birds", "name": {"en": "Birds"}, "order": 3, "on": false, "entries": ["animals/crow"]}],
 "regions": [{"id": "hills", "name": "Hills", "polygons": [[[-60, 90], [-60, 95], [-65, 95]]]}],
 "circle": {"min": 1, "max": 8, "default": 3}}
```

`on` is whether the type starts selected in the panel. Polygons are `[lat, lng]` on the default map. A region that falls mostly in a `spoiler_areas` polygon stays unnamed until that level is revealed. Counts are spawn points, not odds. Without the file, each located checklist is its own group.

## Icons (local only)

A mode folder can hold `icons.local.json`, which maps `category/<category-id>` or `<checklist-id>/<item-id>` to a PNG or SVG inside the game's `assets/`:

```json
{"category/relics": "icons/relic.png", "animals/elk": "icons/elk.svg"}
```

- A category with an image shows it on its map pins instead of the drawn icon; the pin's shape, colour and faded "found" look stay.
- Any other key, such as `items/<name>`, is an image for the inventory: an item names it in `icon`, and it is sent with the inventory only.
- An entry with an image shows it beside its name, and its "Where to find" spots show it when the map is zoomed in as far as pins appear. Further out they stay dots or the heat map.

The file is read on each request for the mode. A broken file, or a value that is not a PNG or SVG inside `assets/`, is logged and skipped. Never commit it or commercial artwork: `.gitignore` covers `packs/*/*/icons.local.json` and `packs/*/assets/icons/`, and pack updates never ship or replace the file. Browsers cache `assets/` files, so give a changed image a new name.

## Translations

A mode can ship its text in other languages, in an `i18n/` folder next to `mode.yaml`. English stays the source of truth: the pack files are never translated in place, and anything without a translation shows in English.

```
<mode-id>/
  i18n/
    pt-BR.json          shipped with the pack
    pt-BR.local.json    only on a server's data volume; wins over the public file, field by field
```

A translation file is a JSON object keyed by the pack's keys, each with the fields that have text:

```json
{
  "mode": {"name": "…"},
  "variant": {"label": "…"},
  "source:https://example.org/list": {"name": "…"},
  "spoilers": {"label": "…"},
  "spoiler:act-2": {"name": "…"},
  "group:Collectibles": {"name": "…"},
  "category:relics": {"name": "…", "description": "…"},
  "checklist:quests": {"name": "…"},
  "section:quests/act-1": {"name": "…"},
  "check:quests/first-step": {"name": "…", "notes": "…"},
  "marker:relics/sun-coin": {"name": "…", "notes": "…"}
}
```

| Key | Fields | Where it comes from |
|-----|--------|---------------------|
| `mode` | `name` | `mode.yaml` `name` |
| `variant` | `label` | `mode.yaml` `variant.label` |
| `source:<url>` | `name` | `game.yaml` `sources[].name` |
| `spoilers` | `label` | `mode.yaml` `spoilers.label` |
| `spoiler:<level-id>` | `name` | `mode.yaml` `spoilers.levels[].name` |
| `group:<group>` | `name` | `group` of a category or checklist |
| `category:<category-id>` | `name`, `description` | `mode.yaml` categories |
| `checklist:<checklist-id>` | `name` | `checklists/<id>.yaml` `name` |
| `section:<checklist-id>/<section-id>` | `name` | a section's `name` |
| `check:<checklist-id>/<item-id>` | `name`, `notes` | checklist entry `name`, `notes` |
| `marker:<category-id>/<marker-id>` | `name`, `notes` | marker `name`, `notes` |

Only these fields are read; other keys are ignored. A field that is missing, not a string, or blank is ignored too, so the public file's text, then the English text, shows instead. In `pt-BR.local.json` each field wins over the public `pt-BR.json` field by field. Translation text is plain text, never HTML.

A translation stays until its file changes: it is applied on top of the English text each time the pack loads, so editing a translated pin's `name` or `notes` in the app changes the English text, and the page keeps showing the translation from the file.

Translations never change the pack or progress: item keys, save facts and marker files stay as they are. Game names, map names, map credits, licences and links stay in English; a source's `name` may be translated, keeping proper names as they are. A broken translation file is logged and ignored, and the page falls back to English.

The mode route (`GET /api/games/<game-id>/modes/<mode-id>`) lists the mode's `languages`, and `GET /api/games/<game-id>/modes/<mode-id>/i18n/<lang>` serves one language's catalogue (404 for a language the mode does not have). Never commit a `.local.json` file: `.gitignore` covers `packs/*/*/i18n/*.local.json`, and pack updates never ship or replace one. A translation file's name must be a valid language tag: two or three letters, an optional script of four letters, and an optional region of two letters or three digits (`pt-BR`, `es`, `zh-Hant`, `es-419`). A file named otherwise, such as `pt_BR.json` or `pt-BR-old`, is ignored with a warning in the log.

The page's own interface text lives in `web/i18n/<lang>.json`: a flat JSON object keyed by the English phrase, such as `{"Save": "Salvar"}`. A phrase that is missing or empty stays in English.

## Spoiler hiding

Each profile has a **reveal level** per mode, which starts at the first level. Sections and entries whose level comes after it are hidden in the UI: a hidden section shows only its level name and entry count, and a hidden entry shows only "Hidden until <level>".

- Marking an entry done raises the reveal level to that entry's level, since the player has reached it. It never lowers it.
- The player can raise or lower it in Settings. Raising it asks for confirmation first.
- Hiding happens in the UI. The API returns every name, so this is protection against accidental spoilers, not secrecy.

**Pins in `spoiler_areas`.** A marker on the area's map whose position is inside its polygon (edges included) gets that spoiler level when the pack loads, and likewise when it is added or moved in the app; where areas overlap, the latest level in the `spoilers` list wins. A pin past the reveal level is left out of the map, search, "Left near here" and the nearest-unfound jump, and the CSV export calls a hidden, unfound pin "Hidden entry". With **Hide regions not open yet** unticked, the player sees these pins; checklist entries and the CSV export stay as they are. A pin that a checklist owns then shows its name on the map, but search still follows the checklist. A pin already marked found stays visible. History and the ticked list only hold done items, so pins there show their names; checklist entries stay "Hidden entry" in History even when done. Counts include hidden pins, as they include hidden checklist entries. Spots from "Show where to find it on the map" (`checklists/<checklist-id>.locations.json`) are not covered by `spoiler_areas`. Marker files do not store the level, so pack upgrades and edits never lose it.

## Sync sources (Steam)

A mode can sync when its game has `platforms.steam.app_id` and at least one checklist entry has `steam:`. A sync reads the player's unlocked achievements and marks done each linked entry, plus everything in its `implies`. The rules:

- A sync only ever marks items done. It never unticks anything.
- If the player unticks an item, syncs leave that item alone until the player ticks it again.
- Items marked by a sync are recorded with their source and shown with a "Steam" tag.
- Completing an entry through a sync raises the reveal level, just as ticking it by hand does.

Only add an `implies` link when the achievement guarantees the other item is done.

## Item keys and progress

Progress is the set of done **item keys** per profile, game and mode, stored in SQLite. Every key starts with its item type:

| Item type | Key |
|-----------|-----|
| Marker | `marker:<category-id>/<marker-id>` |
| Checklist entry | `check:<checklist-id>/<item-id>` |
 Renaming a marker id, or moving a marker to another category, changes its key and loses its done state. Renaming a mode keeps progress if the old id is listed in `previous_ids`.

Totals are always computed from the pack:

- category total = max(markers placed, `expected_total`)
- only `tracked` categories count; every checklist entry counts unless its checklist has `counted: false`
- done keys whose item has been removed are ignored but kept, so an item restored under the same key gets its state back.

## Upgrading from the first release (no format version)

Packs from the first release had `pack.yaml` at the top level and no game level. At startup Cairn:

1. moves each one to `packs/.legacy/<id>/`;
2. seeds the bundled packs (Docker image);
3. merges any markers from the old pack that the new mode lacks (for example ones placed in the app) into the mode whose `previous_ids` lists the old pack id, then renames the old folder to `<id>.merged`;
4. copies saved progress to the new keys, keeping the old table as `found_v0`.

## Sync sources (save files)

A game with `platforms.save.format` can import progress from the player's save file. The format's reader (`cairn/saves.py`) turns the file into facts such as `mission:12`, and each checklist entry or marker whose `save:` matches a fact is marked done (a checklist entry together with its `implies`). The rules are the same as for Steam sync: it only adds marks, and it skips anything the player unticked. Formats that need a key read it from the server's environment (`CAIRN_RDR1_SAVE_KEY` for `rdr1`, `CAIRN_RDR2_SAVE_KEY` for `rdr2`). The `rdr2` format stores names only as hashes, so its facts are written with the game's own names (`mission:wnt1`, `found:bone_02`) and hashed when compared; `found:0x91377ff2` gives a hash directly where the name isn't known. A fact can tick one checklist entry and one marker (the same thing, listed and on the map, such as a treasure hunt rank and its pin), but not two entries or two markers. Save links on markers belong to the pack: when a player has edited a marker file, an update still brings the bundled `save:` links to their copies of the bundled markers. Without it, the UI says that import is not set up.

## Inventory (local only)

`<mode>/inventory.local.json` adds an Inventory tab listing what the last imported save holds.
It is never committed, counted or backed up.

```json
{"groups": [{"id": "bag", "name": {"en": "Bag", "pt-BR": "Bolsa"}}],
 "places": {"0000000a": {"id": "bag", "label": "Bag", "group": "bag"}},
 "items": {"0000000b": {"name": "Example", "group": "bag", "pinned": false, "icon": "animals/example"}}}
```

Keys of `places` and `items` are the save's hashes, 8 lowercase hex digits. A row goes to its
place's `group`, else its item's, else the last group; `pinned` makes the item's group win.
Items without a name are only counted. `icon` is a key of `icons.local.json`.
RDR2 saves keep what is tied to a horse outside the inventory; it is read too, as place `00000001`.

Clicking an item opens its window, from these optional fields: `about`, `note` and `value` (texts),
`where` (`{"checklist", "item"}`, for "Where to find") and `uses`, a list of
`{"name", "qty", "by", "set", "entry"}`: what the item makes, how many it takes, who makes it, the
set it belongs to and its `<checklist>/<item>`, which links to the guide and shows when it is done.

In a guide file, an ingredient's `save` (`"0x0000000B"`) shows where the save holds it, and a
group's `deposit` (a place `id`) counts what is held there as delivered, without marking it.
