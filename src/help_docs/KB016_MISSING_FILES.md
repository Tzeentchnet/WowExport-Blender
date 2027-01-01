! missing encrypted key files unknown slow cache cdn locale listfile error item items name hotfix creature creatures npc guard display
# KB016: Files Are Missing or Do Not Load
## Encrypted With an Unknown Key
Blizzard encrypts content that is not released yet, such as models for a future patch. Until the key is public, these files cannot be opened by any software.

Known keys are downloaded when WowExport-Blender starts, so restart it if a key was published recently. If you have a key yourself, use `Add Encryption Key` in the settings.

## Files Without a Name
The game does not include the names of its files, these are collected by the community. New files can be missing from this list for a while, and are shown as `unknown` with a number.

- The list is downloaded again every few days, which can be changed with `Listfile Update Frequency` in the settings.
- If you know the ID of a file, you can search for the number.
- Make sure that `Find Unknown Files` is enabled in the settings.

## Items That Cannot Be Found
The names of some items are not part of the game files, the game only receives them from the server. This is common for new items, especially in World of Warcraft: Forever.

- Use `Open Local Installation` if you have the game. Names that your game already received are then included. To get more of them, log in to the game, exit it and restart WowExport-Blender.
- To find an item without a name, enable `Show unknown items` in the settings, restart WowExport-Blender and search for the ID of the item. The ID is part of the address of the item on Wowhead.
- Check that the type and quality of the item are enabled on the right side of the Items tab. Items without a name are listed as `Poor`.

See [KB017](::KB017) for an example.

## Creatures That Cannot Be Found
The names of many creatures are not part of the game files either, such as those of the guards of Stormwind. This is most of them in Classic, where the `Creatures` tab only has a few without the following:

- Use `Open Local Installation` if you have the game. Creatures that you met in the game are then included. To get more of them, go to them in the game, exit it and restart WowExport-Blender.
- To find all others, enable `Show unknown creatures` in the settings, restart WowExport-Blender and search for the display ID of the creature. Its page on Wowhead has this in the source code of the page, as `displayId`. For the guards of Stormwind in Classic, these are `3167` and `5446`.

These creatures wear their armor, but the game files do not say which weapons they hold. Export those from the `Items` tab.

If you open Retail, the `Creatures` tab has many more names. The same creature can look different there.

## Files That Exist in the Game but Not Here
- Each version of the game has its own files. Check that you opened the right one, such as Retail, Classic or a test realm.
- Clear the filter above the list. With several words, only what has all of them is shown, in any order. Words in quotes belong together, such as `"lord of"`. If `Regular Expression Filtering` is enabled in the settings, characters such as `.` and `(` have a special meaning.
- If text or audio is missing, set `CASC Locale` in the settings to the language of your game.

## Exports Do Not Change
If you exported something before and changing an option has no effect, check that `Always Overwrite Existing Files` is enabled in the settings. Otherwise, files that already exist are skipped.

## Loading Is Slow
- Use `Open Local Installation` if you have the game. With `Use Battle.net CDN`, everything you open has to be downloaded first.
- When using the CDN, choose the region with the lowest number.
- The first start takes longer, as the list of file names is downloaded.
- With a local installation, files that the game has not downloaded yet still come from the CDN.

## Errors After a Game Update
If files fail to load after the game was updated, close the game launcher and restart WowExport-Blender. If that does not help, click `Clear Cache` in the settings and restart it again.

If the problem remains, see [KB002](::KB002) for how to report it.
