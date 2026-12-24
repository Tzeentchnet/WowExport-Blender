! forever items item set sets equipment armor weapons name unknown id hotfix characters equip shoulder wowf
# KB017: Items of World of Warcraft: Forever
World of Warcraft: Forever adds many new items. Their models and textures are part of the game files, but the names of many items are not. The game only receives those from the server.

This article uses the `Pauldrons of Glory` as an example, which are one of these items.

## Equipping an Item
1. Choose `Open Local Installation` and select World of Warcraft: Forever.
2. Open the `Characters` tab and choose a race.
3. Click on `Shoulder (L)` on the right side and search for `of glory`.
4. Click on `Pauldrons of Glory`.

![searching for an item](res/KB017_search.webp)

Items with the same name but a different ID can look the same, as is the case here.

If the other shoulder is empty, it gets the same item. To use a different one, click on `Shoulder (R)` and choose `Replace Item`.

![Pauldrons of Glory on a dwarf](res/KB017_equipped.webp)

The item is included when you export the character. See [KB014](::KB014) for the available formats.

## Equipping a Whole Set
Open the `Item Sets` tab, search for `of glory` and click on `Equip` next to `Battleplate of Glory`. Then return to the `Characters` tab.

![Battleplate of Glory on a dwarf](res/KB017_set.webp)

## Getting the Names
WowExport-Blender reads the names that your game already received. If items of the set are shown as `Unknown item`, your game does not have their names yet:

1. Start World of Warcraft: Forever and log in to a character.
2. Exit the game, so that it saves the names it received.
3. Restart WowExport-Blender and open your local installation again.

Repeat this after the game was updated. All items in the picture above were unknown before logging in. Some items can remain without a name.

## If the Name Cannot Be Found
If you use `Use Battle.net CDN`, or your game did not receive the name, search for the ID of the item instead:

1. Enable `Show unknown items` in the settings and restart WowExport-Blender.
2. Find the ID of the item, which is part of its address on Wowhead. For the Pauldrons of Glory, this is `273950`.
3. Search for the ID when choosing an item. It is listed as `Unknown item #273950`.

Only the name and the color of its quality are missing. The item looks the same on your character and in exports.

See [KB016](::KB016) if other files are missing.
