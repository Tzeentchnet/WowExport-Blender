# Planned for the Next Version

This is what comes after 0.3.4. There is no date yet, and plans can change. What each version already has is in the [changelog](CHANGELOG.md).

## Characters for AI assistants

**This is finished, and will be in the next version.**

AI assistants can already export NPCs, but nobody can choose what those look like. In the next version, they can create characters for you, such as with:

- "Export a male dwarf who carries Thunderfury."
- "Export five random goblins as .blend files, all of them different."
- "Export my saved character as GLB, with only Run and Stand."

| | |
|---|---|
| **Race, sex and appearance** | Choose as much as you want. Everything you leave out is random. |
| **Equipment** | Any item or set of armor of the game, which assistants can find by its name. What you leave out is a random set of armor with fitting weapons. |
| **Random characters** | You get a number with each of them, which creates the same one again. The result also lists everything that was chosen, as updates of the game can add new choices. |
| **Saved characters** | Those in `My Characters` can be exported by name. If several have the same one, your assistant asks which you mean. |
| **Pictures** | Your assistant can look at up to 16 characters at once, and choose between them before exporting any. |
| **Everything else** | Units, front, simple materials and chosen animations work like they do for creatures. |

## Music and sounds for AI assistants

You can already listen to all sounds in the `Audio` tab, but have to know the names of their files. AI assistants will find them by where the game uses them, and export them for you, such as with:

- "Export the music of Grizzly Hills."
- "Export every sound that Ragnaros makes."
- "Find some wind for the background of my scene."
- "Export this gryphon, along with the sounds of its animations."

| | |
|---|---|
| **Places** | The music of a zone, town or building by day and by night, what plays when you enter it, and its background sounds. |
| **Creatures** | Sounds for attacks, wounds, death and footsteps, and what NPCs say when you talk to them. This includes mounts and pets. |
| **Animations** | Which sound belongs to which event of an animation, for use in game engines. |
| **Everything else** | All of the more than 270,000 sound files, by words in their name. |
| **Files** | The original OGG and MP3 files of the game, without any loss of quality. |

Assistants can't listen to sounds. They choose by the name, the length and what the game uses a sound for, so you may want to listen before you decide.

## Smaller changes

- **Furniture only once.** A few buildings have the same furniture in two of their sets, such as the inn of Gadgetzan. Exports with both sets have each piece twice in the same place, which flickers.
- **Animations with their last frame.** Many animations in .blend files end just before a whole frame, such as at 69.99 instead of 70. When you export them from Blender as glTF, it leaves out the last frame.
- **A list of see-through surfaces.** With `Simple Materials`, AI assistants will be told which materials are still see-through or cut out, as game engines often need to treat them differently.

## Later

These are planned too, but not necessarily for the next version:

- **More folders to export to.** AI assistants can only export to your export directory. They could also use others, such as the folder of your game, but only those that you add in the settings.
- **Map tiles as GLB files.** Terrain, buildings and objects in one file for any 3D software, without needing Blender. Objects which appear several times would share their mesh.

## Known problems

These are not fixed yet:

- Hands of NPCs in the `Creatures` tab are sometimes open instead of closed around their weapon.
- A few animations of female Nightborne and some guards are missing in exports, such as `CustomSpell06` and `BarServerStand`.
- Map tiles exported as OBJ files with `Split Alpha Maps` disabled have the wrong ground textures in the Blender extension. Leave it enabled to avoid this.
- glTF files with `Simple Materials` have textures next to them which they do not use.
- Gilneans in human form have light blue eyes in previews and exports, as their eye color is missing.
- A few artifact weapons are missing their quiver or book, such as Thas'dorah and The Silver Hand.

## Notes for developers

**Music and sounds**
- Sounds are sound kits, which are one or more files that the game chooses from. `SoundKitEntry` has the files of each. It has 1.3 million rows, but `preload` and `getRelationRows()` only need about a second. Sound kits have no names in the game, only their files do, and about 4% of those are not in the listfile.
- Places: `AreaTable` has `ZoneMusic`, `IntroSound` (see `ZoneIntroMusicTable`) and `AmbienceID` (see `SoundAmbience`), and `WMOAreaTable` has the same for buildings. Music and ambience have one sound kit for the day and one for the night. More than half of all areas have no music, but most of those are part of one that does.
- Creatures: `SoundID` of `CreatureDisplayInfo`, or that of `CreatureModelData` if it is 0, is a row of `CreatureSoundData`. `NPCSoundID` is one of `NPCSounds`, for greetings and farewells. `SoundFootstepID` is not a sound kit, as footsteps depend on the ground, see `FootstepTerrainLookup`.
- Animations: the data of events such as `$CSD` is a sound kit. Others, such as `$WNG` for wing flaps, need the sounds of the creature.
- The length has to be read from the files, as the API works without Web Audio. For OGG files, it is in their last page.
- `export_sounds()` in `src/js/modules/tab_audio.js` has to move out of the tab, so that both can use it. Some sounds are encrypted or not part of the installation, which should only be a warning.

**Smaller changes**
- Furniture: the sets are added up in `exportAsOBJ()` and `exportGroupsAsSeparateOBJ()` of `src/js/3D/exporters/WMOExporter.js`, in `WMOLegacyExporter.js`, and in `generate_doodad_placements()` of `src/js/map-viewer/WMORenderer.js`. Doodads are the same if their file, position, rotation and scale are.
- Animations: their length is in whole milliseconds. At 30 frames per second, all 15,000 that were checked are less than 0.05 frames away from a whole one. Rounding `frame_end` in `create_actions()` of `addons/blender/wow_export/rig.py` is enough. The version of the extension has to increase.
- See-through surfaces: `src/js/3D/SimpleMaterials.js` knows them for glTF files, and `simple.py` of the extension for `.blend` files.

**Later**
- `get_directory()` in `src/js/api/export-session.js` is the only place that decides where assistants can export to. It only compares paths as text, so links have to be resolved first. `get_status` should list the folders.
- Only Blender puts terrain, buildings and objects together, so GLB files of map tiles need a new writer.

**Known problems**
- Gilneans have no option for the color of their eyes, so nothing decides on the texture.
- Quivers and books are the second model of an item for the main hand. It is not known which attachment point the game uses for them, so `load_equipment_models()` in `src/js/ui/character-model.js` skips them.
- Hands depend on whether the weapon is loaded before the pose is calculated. `setHandGrip()` in `src/js/3D/renderers/M2RendererGL.js` would have to update the pose.
- The missing animations are those which the race that a model is based on does not have.
- The extension uses the texture layers of a single square of terrain for the entire tile if alpha maps are not split.
