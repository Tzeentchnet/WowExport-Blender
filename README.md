<p align="center"><img width="150" src="src/images/logo.webp" alt=""></p>

# WowExport-Blender

<img src="docs/whats-new-0.3.6.webp" alt="What's new in 0.3.6, as listed in the changelog">

<img src="docs/behind-the-scenes-0.3.6.webp" alt="Behind the scenes in 0.3.6: how the map viewer loads faster, map tiles as GLB files, textures of newer buildings, creatures without names, and how the loudness of sounds is measured">

WowExport-Blender is an independent fork of **[Kruithne/wow.export](https://github.com/Kruithne/wow.export)**, the export toolkit for World of Warcraft. It modernizes how wow.export works with Blender: a new extension for Blender 5.0+, direct export to `.blend`, and fixes to the exports Blender relies on.

This page covers what the fork adds. For the full feature list, the roadmap and official downloads of wow.export, see the original project.

> [!NOTE]
> The original project was not interested in accepting pull requests for these improvements, which is why they are in an independent fork. It is developed separately and is not affiliated with or supported by the original project.
>
> It has its own name, install folder and settings, so it can be installed alongside the official version.

## What this fork adds

### Blender 5.0+ extension
- Imports OBJ, glTF/GLB and complete map tiles, from the import menu or by dropping files into Blender. **Import Last Export** in the sidebar imports everything you exported last, without having to find the files.
- Recreates materials from the original shaders, including glows, reflections, texture animations and terrain blending.
- Turns exported animations into Blender Actions, which can be switched in the sidebar. Footsteps, attack hits and other events become pose markers.
- Fades surfaces and changes their color during animations like the game does. Effects which are only visible during an attack no longer cover the model all the time, and skies go from night to day.
- Lights rooms like they are in the game, including windows which are lit at night, and adds the shading of terrain.
- Has flares, beams and similar parts always face the camera, except on models which are placed in buildings or on maps.
- Adds empties for attachment points and particle emitters, and the cameras of portraits, if you exported them.
- Scatters grass, flowers and pebbles over map tiles using the game's own placement data. Density and the amount shown in the viewport can be changed at any time from the sidebar.
- Adds which file of the game each object on a map is, so that scripts can find or replace them.
- Imports water, lava and slime, both on map tiles and inside buildings and dungeons ([#488](https://github.com/Kruithne/wow.export/issues/488)).
- Uses features of Blender 5.2 where available, such as texture animations without keyframes.
- Can be installed from the Blender screen in the app.

See [KB012](src/help_docs/KB012_BLENDER_IMPORT.md) for how to use it. The original add-on is still included for Blender 2.8 to 4.5, and imports OBJ files.

### Mounts & Pets tab
Lists every mount and battle pet that players can collect, rather than having to know which creature or model it is. Filter them by where they come from, by type of mount or by family of pet. Those with several looks can be previewed and exported with each of them.

### Export to .blend
Models, creatures, mounts, pets, decor, characters and maps can be exported straight to `.blend` files with their textures packed inside. This needs Blender 5.0 or newer installed, which the app runs in the background. The extension is not needed for it.

Models are built in Blender directly, without a glTF file in between. A human with all of their animations takes about 4 seconds, see [Faster app](#faster-app).

For game engines, the settings can change units to metres, turn models to another front, and give each surface a single texture and UV map with **Simple Materials**. This also applies to glTF and GLB files.

**Batch Blends** puts every skin of a model in one file. A menu in Blender switches between them, changing geosets and textures like the skin list in the app does.

### Maps for any 3D software
Map tiles can be exported as GLB files, with terrain, buildings, objects and water in a single file. These open in most 3D software and game engines, without needing Blender. Objects which appear several times share their model and textures: a tile of Elwynn Forest with more than 3,000 objects is about 78 MB. See [KB007](src/help_docs/KB007_EXPORT_MAPS.md).

### AI assistants
AI assistants such as Claude can use the app for you, with an [MCP](https://modelcontextprotocol.io) server that is included. Ask for something like "export a murloc with all of its skins as a .blend file", and the app opens in the background and does it.

They can search, describe and export models, creatures, NPCs, mounts, pets, textures, map tiles and data tables. They find music and sounds by where the game uses them, such as in a zone, at a position on a map or for a creature, and export them too, to folders with the names that your game needs. They also create characters with the race, appearance and equipment that you ask for, make up everything else, or export those you saved in the app. To choose between several of them, they look at a picture with up to 16 at once, even of sounds. They can also export a part of a map, such as a town, as a single `.blend` or GLB file, and models for games with only the animations you need. For each file, they know its triangles, materials and size, and for sounds their length and loudness. Everything stays on your computer: files are only created in your export directory and in other folders that you add in the settings, such as the one of your game, and websites and other computers can't connect to it. See [KB018](src/help_docs/KB018_AI_ASSISTANTS.md) for how to set it up.

### Previews and map viewer
- Previews of models show their shine, glows and moving textures, such as lanterns and the glowing eyes of blood elves.
- The map viewer is more than four times as fast in cities, and has the light, fog, sky and color of water of each zone.
- Skies change with the time of day, and waterfalls, portals and magic move like in the game.
- Selecting an object in the map viewer shows its position, rotation and size, in the coordinates of the game ([#588](https://github.com/Kruithne/wow.export/issues/588)).

See [KB019](src/help_docs/KB019_MAP_VIEWER.md) for how to use the map viewer.

### Faster map imports
Nine map tiles around Stormwind (about 16,800 objects) import in about 30 seconds, compared with about 13 minutes using the original add-on. This was measured in Blender 5.2.2 on a Ryzen 7 9800X3D, without foliage and game objects; your times will vary.

### Faster app
**Map tiles export in less than a quarter of the time of the original, and the map viewer is more than four times as fast in cities.** Tabs with a lot of content open sooner:

| | wow.export 0.2.21 | WowExport-Blender | |
| --- | --- | --- | --- |
| Export a map tile as OBJ (about 2,200 files) | 36.0 s | **8.0 s** | **78% less time** |
| Export the same tile as `.blend` | not available | **3.7 s** | |
| Export a human with all animations as `.blend` | not available | **4.1 s** | |
| Open the Creatures tab | 8.0 s | **4.9 s** | **39% less time** |
| Open the Items tab | 4.5 s | **2.3 s** | **49% less time** |
| Open the Models tab | 2.7 s | **1.7 s** | **39% less time** |
| Load Stormwind City in the map viewer | 26.8 s | **2.5 s** | **91% less time** |
| Draw Stormwind City in the map viewer | 51 ms | **8 ms** | **84% less time** |

- Textures are decoded and saved as PNG with less work, and only once for each export, no matter how many objects share them. OBJ files are written in large pieces instead of line by line.
- File names are looked up without reserving memory for the whole list each time, which kept the app busy cleaning up.
- Rows of game data tables are found with an index, instead of searching the table for each of them.
- Models are built in Blender directly for `.blend` files, without a glTF file in between. Blender is only searched for the first time.
- The map viewer only draws what is in view, and draws water together instead of each square on its own.
- Previews of models are only drawn again if something in them changes, and not at all while another tab is open.

Both apps export the tile with the same models and textures, apart from what was fixed, such as the shading of terrain. PNG files are about 2% larger, and there is one more file, for placing foliage in Blender.

Each was measured once, with caches already filled, on a Ryzen 7 9800X3D with a GeForce RTX 5070, using a local installation of the game. Exports to `.blend` include starting Blender 5.3. The tile is in Elwynn Forest and has all of its buildings and objects. The map viewer looks over the whole city in a window of 2055 x 1312 pixels. Loading the city ends when all of its districts are complete. Everything around it is there after 9.4 s, compared with more than 280 s in the original.

### Character and NPC fixes
- Weapons, helmets and shoulders are placed correctly in glTF and posed OBJ character exports, and keep the right size during glTF animations ([#437](https://github.com/Kruithne/wow.export/issues/437)).
- Nightborne and other allied races use their own animations in glTF exports instead of those of the race they are based on.
- NPCs export with their helmets, shoulders and weapons, and no longer end up with each other's skin when exported together.
- NPCs whose names are missing from the game files can be found, such as the guards of Stormwind in Classic (display IDs `3167` and `5446`). Those you met in the game are listed by name, all others by their display ID with `Show unknown creatures` in the settings. They wear their armor, but which weapons they hold has to be looked up elsewhere. For these guards, Retail has the answer: `Monster - Sword, Long Basic` and `Monster - Shield, Stormwind Guard`, which can be exported from the Items tab. See [KB016](src/help_docs/KB016_MISSING_FILES.md).
- Worn armor and weapons keep their glow and shine, and follow the animations of whoever wears them.
- Faces have their own shape, and not only their own texture ([#358](https://github.com/Kruithne/wow.export/issues/358), [#359](https://github.com/Kruithne/wow.export/issues/359)).
- Saved characters keep the geosets that you changed by hand ([#585](https://github.com/Kruithne/wow.export/issues/585)).
- Cloaks have their textures, and customization choices show the right parts of the model, such as the ears of orcs.

### Easier lists
- Lists can be searched for several words at once, in any order ([#279](https://github.com/Kruithne/wow.export/issues/279)).
- Files can be browsed by folder ([#579](https://github.com/Kruithne/wow.export/pull/579)).
- Lists of geosets, WMO groups and equipment can be filtered and resized. With a filter, enabling or disabling only affects what is shown ([#264](https://github.com/Kruithne/wow.export/issues/264)).
- **Split Geosets** exports each geoset of a model to its own OBJ file.
- **Separate Geosets** in the Blender extension keeps geosets as separate objects when importing OBJ files too.

<img src="docs/geosets.png" width="329" alt="Geoset list filtered to hair, with buttons to enable or disable what is shown">

### Other export fixes
- glTF exports include transparency and double-sided materials, so leaves, hair and cloth look right in any program that supports glTF ([#409](https://github.com/Kruithne/wow.export/issues/409)). Glowing surfaces are exported as transparent, as glTF has no equivalent, but the Blender extension recreates them.
- glTF exports include animation events such as footsteps and attack hits.
- Bones which move on their own, such as spinning parts, do so in every animation of glTF exports.
- glTF and `.blend` exports can include the size creatures have in the game, the cameras of their portraits, and their particle emitters. In Blender, emitters are empties with the settings needed to recreate the effect.
- glTF and `.blend` exports can be in metres instead of yards, and face +Y or -Y instead of +X. This includes map tiles in `.blend` and GLB files.
- glTF and `.blend` exports can include attachment points, which become empties in Blender for placing weapons, armor and effects ([#223](https://github.com/Kruithne/wow.export/issues/223)).
- WMOs can be exported with their collision, which is imported into Blender as a wireframe. This uses the **Export Model Collision** setting ([#227](https://github.com/Kruithne/wow.export/issues/227)).
- glTF animations work when exporting without the bone prefix.
- Cancelling an export no longer causes missing textures or doodads in the next one.
- Textures no longer turn black in the original add-on on newer Blender versions ([#594](https://github.com/Kruithne/wow.export/pull/594) by Wobblucy).
- Large buildings export without decoding the same textures repeatedly ([#591](https://github.com/Kruithne/wow.export/pull/591) by Wobblucy).

### Updated help articles
The help screen in the app has nine new articles, and the existing ones were corrected and brought up to date:

- Installing the Blender extension, importing into Blender, and exporting `.blend` files.
- Exporting characters and creatures, with their animations, geosets and attachment points.
- Installation and updates, and where your settings and exports are kept.
- What to do when files are missing, encrypted or do not load.
- Finding and equipping new items of World of Warcraft: Forever.
- Setting up AI assistants, and what to ask them for.
- Using the map viewer.

Open them with the question mark in the top-right corner of the app, or read them in [src/help_docs](src/help_docs).

### Streamlined builds
**The Windows installer is a third of the size of the original, and the installed app takes up a quarter of the space**, with the same export features:

| Windows | wow.export 0.2.21 | WowExport-Blender | |
| --- | --- | --- | --- |
| Installer download | 361 MB | **121 MB** | **66% smaller** |
| Portable download | 320 MB | **157 MB** | **51% smaller** |
| Installed (space on disk) | 591 MB | **148 MB** | **75% smaller** |

| Linux | wow.export 0.2.21 | WowExport-Blender | |
| --- | --- | --- | --- |
| Installer download | 358 MB | **111 MB** | **69% smaller** |
| Portable download | 319 MB | **143 MB** | **55% smaller** |
| Installed (space on disk) | 679 MB | **337 MB** | **50% smaller** |

What was removed:
- The community showcase on the home tab, with its videos (77 MB). The list of what's new now uses the whole tab.
- Shader compiler libraries for WebGPU, which the app does not use (25 MB).
- Debug symbols in the Linux libraries (133 MB installed), and unused interface languages in the macOS version (48 MB installed).
- Support for Macs with an Intel processor.

What was changed:
- The updater and installer were rewritten in Rust. Each is now about 0.5 MB instead of 110 MB.
- The installer uses stronger compression (zstd), and checks that its files are not damaged.
- On Windows, installed files are compressed using a feature of Windows, going from 346 MB to 148 MB on disk. This adds a few seconds to installing, and about 0.15 seconds to the first start of the app after restarting the computer. The portable version is only compressed once it updates itself.
- Installing or updating removes files of the previous version that are no longer used, which is about 136 MB when coming from 0.3.0. Your settings and exports are not touched.
- Loading animations are now AVIF instead of GIF, going from 19 MB to 0.6 MB.
- Images in the help articles are now WebP instead of PNG, going from 14 MB to 1.5 MB.

[Bun](https://bun.sh) is no longer included in the app. It is still used to build it: to install packages, run the build scripts and bundle the source code. We plan to remove it from the build later, which will not affect the size of downloads.

## Installing

Download the [latest release](https://github.com/Tzeentchnet/WowExport-Blender/releases/latest) for your system:

| System | File |
| --- | --- |
| Windows | `WowExport-Blender-win-x64` |
| Linux | `WowExport-Blender-linux-x64` |
| macOS (Apple Silicon) | `WowExport-Blender-osx-arm64` |

> [!NOTE]
> The files for macOS are built separately, so they can be added to a release later than the others. Until then, use the last of the [earlier releases](https://github.com/Tzeentchnet/WowExport-Blender/releases) that has them, or [build it yourself](#building-from-source).

Extract the whole archive and run the installer inside it. Macs with an Intel processor are not supported. The files starting with `portable` can be used without installing. The app is not signed with a paid certificate, so your system may warn you about it.

Then choose **Install Blender Add-on** from the top-right menu of the app.

### Building from source

```
git clone https://github.com/Tzeentchnet/WowExport-Blender.git
cd WowExport-Blender
```

Then follow the build steps in [CONTRIBUTING.md](CONTRIBUTING.md#building-developers-only), starting from `bun install`.

### Foliage
For plants to show up in Blender, export map tiles with this version and **Export Foliage** turned on. They are not supported yet on terrain with more than four texture layers, which is new in Midnight.

### Updates
On startup, the app updates itself if there is a newer [release](https://github.com/Tzeentchnet/WowExport-Blender/releases) of this fork. Start it with `--disable-auto-update` to turn this off.

The Blender extension and add-on are part of the app. If they are newer than what is installed in Blender, the app offers to update them.

On macOS, versions up to 0.3.4 do not find updates. Download and install a newer one once, and it updates itself from then on.

### Tested on
So far this has been tested on Windows with Blender 5.2 and 5.3. The app itself was also tested on a Mac with Apple Silicon. The Linux version has not been tested yet.

## Credits

The Blender 5.0+ extension and the other changes listed above are by [Tzeentchnet](https://github.com/Tzeentchnet), except where noted.

wow.export is created and maintained by [Kruithne](https://github.com/Kruithne) and its [contributors](https://github.com/Kruithne/wow.export/graphs/contributors). Please report problems with this fork in [its own issue tracker](https://github.com/Tzeentchnet/WowExport-Blender/issues), and only report them to the [original project](https://github.com/Kruithne/wow.export/issues) if they also happen in the official version.

## License

- **wow.export and the changes to it** are under the [MIT License](LICENSE). The original code is copyright Kruithne and Marlamin, and the changes made in this fork are copyright 2026 Tzeentchnet.
- **The Blender 5.0+ extension** in [addons/blender/wow_export](addons/blender/wow_export) is copyright 2026 Tzeentchnet, under the [GNU General Public License](addons/blender/wow_export/LICENSE), version 2 or later. Its materials are based on wow.export's shaders, as credited in its [NOTICE.txt](addons/blender/wow_export/NOTICE.txt).
- **The original Blender add-on** in [addons/blender/io_scene_wowobj](addons/blender/io_scene_wowobj) is by Marlamin, Kruithne and contributors, also under the GNU General Public License, version 2 or later.

Licenses of fonts and libraries are listed in [LEGAL](LEGAL).
