## 0.3.7 (01-01-2027)
- Added shapes of faces to characters, and to NPCs which look like them. Many faces also change the shape of the head in the game, such as the nose, jaw and eyebrows, and not only its texture. They are in previews and all exports.
- Added searching for several words at once to lists, in any order and with spaces or commas between them, such as `dragon academy wmo`. Use quotes for words that belong together, such as `"lord of"`.
- Added `Folders` below lists of files, which shows them in the folders that they are in.
- Added position, rotation, scale and size of the selected object to the map viewer. They are in the same coordinates as in the game.
- Added changes made with `Custom Geoset Control` to saved characters, and to those exported as a JSON file. AI assistants use them too.
- Improved speed of the map viewer in cities. Buildings and objects at the border of map tiles were drawn up to four times in the same place, which also changed how their see-through parts looked. Stormwind City now has over 50% more frames per second on a Mac with an M5, and Suramar about 20%.
- Improved battery life on macOS while the app is hidden with Cmd+H. The map viewer and previews now stop drawing until you show it again, as they already did for minimized windows.
- Changed `Custom Geoset Control` to keep your changes while you choose other equipment or customizations. Only what these change themselves is updated, such as boots after choosing other ones. `Reset` undoes your changes.
- Fixed the app closing while exporting very large buildings as OBJ or BLEND, such as the raid of Ula'tek, as it ran out of memory. These exports now need less than half as much.
- Fixed shields being held in the hand instead of being strapped to the forearm, for characters and NPCs in previews and exports.
- Fixed characters imported from Wowhead having items in the wrong slots, such as a shield on the back, and missing others. They now also have the face, hair and everything else that was chosen, instead of a default look.
- Fixed one-hand weapons only fitting the main hand in the `Characters` tab. Weapons can now be chosen for either hand, and the list for the main hand has all of them instead of only a few.
- Fixed a few swords, such as Akama's Edge, appearing twice in the off-hand.
- Fixed `Display File Lists in Numerical Order` in the settings, which had no effect. Lists of textures, models and other files are now sorted by name unless it is enabled.
- Fixed about 5,000 files in the lists which could not be opened, as they only exist in other languages of the game or in a version with less violence.
- Fixed damaged files of a local installation causing errors. They are now downloaded instead, like missing ones.
- Fixed opening a game which is on an external drive on macOS, which could fail with "offset out of bounds".
- Fixed `Browse Raw Client Files` and `Browse Install Manifest` being in the menu before a game is open, where they only caused errors.
- Fixed X and Y of the camera being swapped in the map viewer, and also the two numbers of the map tile.
- Fixed an error in the `Characters` tab when choosing another race or body while the previous one was still loading.
- Fixed guild tabards losing their design when importing a character from a JSON file.
- Fixed the signature of the app on macOS, which was not valid. Copies which are already installed are fixed along with the next update.

## 0.3.6 (28-12-2026)
- Added `Export GLB` for map tiles. Each file has the terrain, buildings, objects and water of a tile, for any 3D software and without needing Blender. Objects which appear several times share their model and textures, which keeps files small.
- Added GLB files to what AI assistants can export of maps, both for map tiles and for a part of a map, such as a town.
- Added loudness to what AI assistants know about sounds: on average, at the loudest moment and at the highest peak, along with the silence at both ends. This helps them to choose between sounds, or to give all sounds of a game the same loudness.
- Added pictures of sounds for AI assistants, as they can't listen to them. They look at the volume and pitch of up to 16 sounds at once, for example to tell a short knock from a long rumble.
- Added creatures that you met in the game to the `Creatures` tab and to what AI assistants can find. The game files only have the names of some, which are very few in Classic. This needs a local installation.
- Added `Show unknown creatures` to the settings, to find all other creatures by their display ID. This includes the guards of Stormwind in Classic, for example. See KB016 in the help for how to find these IDs.
- Improved speed of loading the map viewer. The districts of Stormwind City are complete after about 3 seconds instead of 10, and everything around the city after 9 instead of 22. Moving around while a map loads is also smoother.
- Fixed textures not being saved as WebP, which always failed unless you built the app yourself. Maps of zones and parts of textures only failed with a quality of 100.
- Fixed edges of some textures in the map viewer, such as those of leaves. Objects can repeat the same texture in different ways, but the first one to load decided this for all others.
- Fixed buildings, trees and other objects which are tilted being turned the wrong way in the map viewer. AI assistants also missed sounds of rooms in tilted buildings when looking for them by position. Exports were not affected.
- Fixed walls, roofs and floors of many newer buildings having wrong textures in Blender, such as stripes on the towers of Silvermoon City. This affected OBJ, glTF and GLB files of everything since Dragonflight which blends several textures, but not .blend files. Export them again and update the Blender extension for this.
- Fixed pink textures of OBJ files from Windows in Blender, if you import them without the Blender extension. This affected all textures in other folders, such as those of helmets, weapons and buildings. Export them again for this.
- Fixed glTF files with `Simple Materials` having textures next to them which they do not use.
- Fixed wrong ground textures in the Blender extension for map tiles exported with `Split Alpha Maps` disabled. They now look the same as those exported with it.
- Fixed thin dark lines between map tiles in the Blender extension if they have baked textures.
- Fixed light blue eyes of Gilneans in human form, and light blue hair and beards for some of their hair styles. Their eyes are now gray, as the data of the game does not say which color they have.
- Fixed missing quivers and books of artifact weapons, such as Thas'dorah and The Silver Hand. Characters and NPCs now have them on their back or at their belt.
- Fixed missing animations of models which share those of another. This includes most attacks of Sylvanas in Shadowlands, `CustomSpell06` of female Nightborne and how aspirants sit and lean. They are now in previews as well.
- Fixed `No Animation` in previews, which showed some characters walking or attacking instead of standing, such as male Nightborne and female void elves.
- Fixed parts of models which stood still or were turned the wrong way in previews and the map viewer, as they move on their own during all animations.
- Fixed open hands of NPCs which hold a weapon, in previews and exports with `Apply pose`. Without an animation, this was most of them. Nightborne, void elves, mechagnomes and others with animations of their own also had it with an animation, and as characters.

## 0.3.5 (27-12-2026)
- Added characters to what AI assistants can look at and export. They choose the race, appearance and equipment that you ask for, and everything else is random. Each random character has a number, which creates the same one again.
- Added characters from `My Characters` to what AI assistants can export.
- Added items and sets of armor to what AI assistants can find, for characters to wear.
- Added music and sounds to what AI assistants can find and export. They know which ones the game uses for a zone, building, position on a map, creature, mount or object, when it plays them, and in which animations. You can choose a folder and name for each sound.
- Added `Export Folders for AI Assistants` to the settings. AI assistants can export directly to the folders that you add there, such as the one of your game, and not only to your export directory.
- Added which materials are still see-through or cut out to what AI assistants know about exports with `Simple Materials`, as game engines often need to treat them differently.
- Added the Cmd key on macOS for selecting several entries of lists and tables, copying them, and selecting all tiles of a map. It does the same as Ctrl.
- Fixed furniture being in exports twice in the same place, for the few buildings which have it in two of their sets, such as the inn of Gadgetzan. This made it flicker.
- Fixed animations in .blend files missing their last frame when Blender exports them as glTF. Many of them ended just before a whole frame, such as at 69.99 instead of 70.
- Fixed `Discard` in the settings not undoing changes if you have already applied others since starting the app.
- Fixed some MP3 files without a known name not being recognized in the `Audio` tab and in `Browse Raw Client Files`, which exported them without the right extension.
- Fixed NPCs missing parts such as horns, blindfolds and the beards of Earthen in previews and exports.
- Fixed armor and helmets of another race floating around characters and NPCs of some races, such as void elves, mechagnomes and Earthen. They now wear what they do in the game, and nothing if it does not fit, such as helmets on dracthyr.
- Fixed buckles missing from most belts of characters and NPCs.
- Fixed some helmets, rucksacks and pouches floating above characters along with other armor, such as those of several sets for mages and hunters.
- Fixed items for a single shoulder, such as Herod's Shoulder, being on both.
- Fixed some bracers showing a whole set of armor.
- Fixed quivers of a few artifacts lying on the ground. They are left out for now.
- Fixed weapons and shoulders of dracthyr being invisible in previews and broken in exports with `Apply pose`.
- Fixed dracthyr NPCs missing the texture of their chest.
- Fixed horns having the jewelry of all other horns as well.
- Fixed helmets and shoulders lying on the ground in OBJ and STL files of characters without `Apply pose`. Weapons are only in the hands of characters with it.
- Fixed textures of some items missing from OBJ files of characters and NPCs.
- Fixed horns, blindfolds and similar parts of characters missing their textures in exports.
- Fixed 3D previews being drawn while another tab is open or the window is minimized, which kept the graphics card busy.
- Fixed 3D previews being empty after changing the size of the window in another tab.
- Fixed 3D previews showing wrong textures in some cases, such as a bright blue saddle on a mount.
- Fixed 3D previews becoming a little larger each time the size of the window changes, and not getting smaller along with it.
- Fixed updates on macOS, after which the app did not start again. Copies of 0.3.4 and older do not find this version, so it has to be downloaded and installed once.
- Fixed macOS listing the app as a web browser and a viewer for images and documents, and showing the wrong version.
- Fixed the installer failing on macOS if the app is already installed.
- Improved speed of exporting map tiles. Some take about half as long as before. Textures which several objects have in common are only saved once, and PNG files are saved faster but are 2 to 7% larger.
- Improved speed of the map viewer. Each frame of Stormwind City takes about 40 to 60% less time, mainly due to its water, and those of Suramar City about 10% less.
- Improved 3D previews, which are only drawn again if something in them changes. A model which does not move needs about a third of the processor time it did, measured on a Mac.

## 0.3.4 (26-12-2026)
- Added pictures for AI assistants. They can look at up to 16 models, creatures, NPCs, mounts, pets or textures at once, and choose between them without exporting any.
- Added `Units of Exports` and `Front of Exports` to the settings, to export in metres instead of yards, and with models facing +Y or -Y instead of +X. They are for models in .blend, glTF and GLB files, and for map tiles in .blend files. AI assistants can choose them for each export.
- Added a choice of the origin for map tiles which AI assistants export as .blend files. Without it, they can be thousands of yards away from the center of the scene.
- Added parts of maps to what AI assistants can export. They get everything around a position, such as a town, as a single .blend file, no matter which map tiles it is on.
- Added `Simple Materials` to the settings, for game engines and other software that can't show everything the game does. Each surface has a single texture and UV map, and reflections, glows and other effects are left out. It is for .blend, glTF and GLB files, and is also in the import options of the Blender extension. AI assistants can choose it for each export, and are told what was left out.
- Added a choice of animations to what AI assistants can export, instead of all or none. They can also give them new names, and these files are often much smaller.
- Added more details about models for AI assistants: the names of bones, attachment points such as where riders sit, and the speed, blend times and events of animations.
- Added numbers to what AI assistants know about exports: triangles, objects and materials, the size in space, and the size of the files.
- Added more details about maps for AI assistants. For map tiles or the surroundings of a place, they can look up which textures the ground has, how many buildings and objects there are, how high it is, and how much is below water, without exporting anything.
- Added a UV map to water and other liquids in Blender, for using your own textures.
- Added which file of the game each object is to buildings and map tiles in Blender, as custom properties. Scripts can use them to find or replace objects.
- Added more about maps, units, game engines and AI assistants to existing help articles.
- Fixed previews in other tabs not working until the app is restarted, after choosing certain races in the Characters tab such as Dracthyr.
- Fixed terrain being lit from the wrong side in exports of maps, which made some mountains black in renders. Maps have to be exported again for this.
- Fixed collision of buildings and objects missing from map tiles in Blender, even if `Export Model Collision` is enabled. It is in a hidden collection.
- Fixed buildings and objects at the edge of map tiles being in several .blend files if these tiles are exported together. They are now only in one of them.
- Fixed terrain in .blend files having the wrong textures if `Split Alpha Maps` is disabled.
- Fixed the original Blender add-on importing only one of the game objects on each map tile. Export the tiles again for this.
- Fixed GLB and glTF files of models without any surfaces being rejected by some software.
- Fixed STL files being mirrored, with weapons in the other hand and text the wrong way around. Models which you already made from them are mirrored as well.

## 0.3.3 (26-12-2026)
- Added a `Mounts & Pets` tab with everything players can collect. It can be filtered by where they come from, by type of mount and by family of pet, shows this next to the preview, and has a list of looks for those with more than one.
- Added maps to what AI assistants can export. They find zones, towns and dungeons by name, and export their tiles as .blend, OBJ or raw files.
- Added mounts and pets to what AI assistants can find and export. They search for them by name or by where they come from, such as a boss, vendor or zone, and can export each look of those which have several.
- Added textures to what AI assistants can export, such as icons, as PNG, WebP or BLP files. They can also look up which file belongs to an ID, and the other way around.
- Added an expert mode to the settings, which shows options that most people do not need. The first one is to export empty animations.
- Added a help article about the map viewer, and more about skies, armor and AI assistants to existing ones.
- Fixed AI assistants being told that options were used which make no difference for the chosen format, such as metadata for GLB files.
- Fixed AI assistants being able to choose the size of a creature when exporting its model, which did nothing. This is only possible when exporting the creature itself.
- Fixed AI assistants being referred to data tables which do not exist.
- Fixed exports of several textures stopping if one of them fails.
- Fixed the second texture layer of models being upside down in previews. About a quarter of creatures and items use one.
- Fixed UV layers being upside down when showing them on a texture in previews.
- Fixed previews of models not showing their shine and glow, such as the glowing eyes of blood elves, lanterns and wet skin.
- Fixed reflections on models being upside down in previews and the map viewer.
- Fixed missing parts of worn items and of objects in buildings in previews, such as some helmets, crystals and beams of light. Their glow was also too strong in some cases.
- Fixed glows and moving textures of worn items and of objects in buildings standing still in previews.
- Fixed parts of some mounts and NPCs being bright pink in previews and exports, such as the lights of Delver's Dirigible.
- Fixed skies in Blender showing the wrong clouds, or none, for the time of day. They now change from night to dawn, day and dusk during their animation.
- Fixed some crystals, banners and similar surfaces being too faint in glTF exports and Blender.
- Fixed some helmets, shoulders and belts failing to export with animations.
- Fixed glow and shine of some worn armor and weapons being a single color, or missing, in glTF exports and .blend files.
- Fixed glTF and GLB files listing animations in which nothing moves, which the format does not allow. Most items had some of them. Armor still moves with whoever wears it.
- Fixed names of preview images from the Creatures tab being cut off at the last dot, such as for creatures named "Dr.".
- Fixed objects under water being invisible in the map viewer, such as ruins, corals and fish.
- Fixed waterfalls, portals, magic and lights in the map viewer standing still, being too bright or having no color, and showing parts which should be hidden.
- Fixed transparent parts of objects in the map viewer not covering what is behind them in some cases, such as beams of light and magical barriers.
- Fixed skies in the map viewer looking the same all day. Clouds, stars and colors now change with the time of day, and no layers are missing.
- Fixed a few models being too faint or invisible in previews, such as some crystals and skies.
- Fixed ground in the map viewer staying blurry with the `Full` texture mode if it finishes loading after you stopped moving.
- Fixed distant ground in the map viewer being grainy and flickering with the `Full` texture mode.
- Fixed wrong terrain textures when exporting several maps after each other, if some of them are older than others.
- Fixed terrain textures and metadata of map tiles being replaced even if "Always Overwrite Existing Files" is disabled.
- Improved speed of exporting models, creatures and characters to .blend files. Characters take about half as long as before.
- Improved speed of exporting buildings and map tiles to .blend files.
- Improved speed of exporting to .blend files again, as Blender is only searched for the first time.

## 0.3.2 (24-12-2026)
- Added support for AI assistants such as Claude, which can search and export models, creatures, NPCs and data tables for you. See the new help article for how to set this up.
- Added "Batch Blends" to the Models and Creatures tabs, which exports all skins of a model to one .blend file. A menu in Blender switches between them, including their geosets and textures.
- Added animation events to glTF exports, such as footsteps and attack hits. These become pose markers in Blender, along with the movement speed and blend times of animations.
- Added animated opacity and tint of surfaces to Blender imports. This hides effects which are only visible during certain animations, and gives some models their proper color.
- Added glows and reflections of buildings to Blender imports, including windows which are lit at night.
- Added further layers of surfaces to Blender imports, such as glows on ice and crystals.
- Added the light of rooms to Blender imports of buildings, which were dark before. Its strength can be changed for all buildings at once.
- Added the shading of terrain to Blender imports of map tiles with alpha maps, which gives it more variety in color.
- Added billboards to glTF exports and Blender. Flares, beams and similar parts of models always face the camera, rather than being invisible from the side.
- Added an option to export the size creatures have in the game (glTF, GLB and Blend).
- Added an option to export the cameras which the game uses for portraits (glTF, GLB and Blend).
- Added an option to export particle emitters, which become empties with their settings in Blender (glTF, GLB and Blend).
- Improved the camera of model previews, which now frames the visible model. Many characters and creatures were far too small, or out of view.
- Improved the list of skins, which now has the versions of items with glows and other effects.
- Improved the speed of the map viewer, which is about three times as fast in cities. Buildings and doodads outside of the view are no longer drawn.
- Fixed many creatures being shown with the skin of another creature.
- Fixed creatures being exported without textures, with the skin of another creature or with all of their geosets at once, unless they were being previewed.
- Fixed nothing happening when starting WowExport-Blender again while its window is minimized.
- Fixed empty slots in the texture list of characters on the Creatures tab. It now shows their skin, hair, eyes and jewelry.
- Fixed bright blue shapes on items with glows and other effects, and incorrect textures on some items. This also affected exports of characters and NPCs.
- Fixed bones which move on their own, such as spinning parts, only being animated in the first animation of glTF exports, or not at all.
- Fixed reflections and many glows being a single color in Blender 5.3.
- Fixed glows and other effects of OBJ models in Blender which need a second UV layer, without having to export it.
- Fixed additive glows of buildings being imported into Blender as ordinary transparency from glTF files.
- Fixed signs, banners and other game objects missing from exports of map tiles.
- Fixed some buildings on map tiles having the furniture and other doodads of several versions of them at once, in exports and the map viewer.
- Fixed glows of some buildings having the same strength everywhere, in exports and previews.
- Fixed previews of buildings and the map viewer showing the wrong mix of textures on many surfaces, such as moss on stone.
- Fixed some buildings being far too bright in the map viewer.
- Fixed everything which faces away from the sun being black in many zones of the map viewer.
- Fixed some textures being black in previews and the map viewer, such as the banners of Stormwind.
- Fixed the map viewer using the same light, sky, fog and color of water everywhere on a map. Each zone now has its own.
- Fixed water in the map viewer being black or green, and lava and ground fog having the wrong color or no texture. This could change with each visit.
- Fixed the app freezing in the map viewer near a few doodads, and when exporting these with animations.
- Fixed white shapes in exports of items, for glows and other effects which the selected skin does not have.

## 0.3.1 (23-12-2026)
- Added help articles about Blender, characters and creatures, installing and updating, missing files, and items of World of Warcraft: Forever.
- Added "Random Equipment" to the Characters tab.
- Added names of items which the game received from the server, for local installations. This includes many new items of World of Warcraft: Forever.
- Improved existing help articles, with corrections and information about the Blender extension.
- Improved speed of exporting map tiles, which takes about half the time.
- Improved speed of opening the Models, Creatures, Items, Maps and Textures tabs.
- Improved download size, with the Windows installer being a third of the size of the original.
- Improved disk usage, by compressing installed files on Windows and removing unused files of previous versions.
- Fixed "Import Last Export" in Blender not finding the export on macOS/Linux.
- Fixed links between help articles not working.
- Fixed export options covering "Clear All Equipment" on the Characters tab. These options are now in its settings.
- Fixed items without a name having no icon, models or textures, and not being equippable. These are listed with "Show unknown items" enabled.
- Fixed "Use 3D camera" on the Characters tab moving the character up, and not returning to the default view when disabled.
- Fixed equipping an item set only adding the left shoulder.
- Fixed equipment models being loaded twice, or left behind when quickly changing equipment.
- Removed the community showcase from the home tab.

## 0.3.0 (23-12-2026)
First release of WowExport-Blender, an independent fork of wow.export. It has its own name, install folder and settings, so it can be installed alongside wow.export.
- Added an extension for Blender 5.0+, which imports OBJ, glTF/GLB and complete map tiles.
- Added terrain foliage, liquids of maps and WMOs, texture animations and Actions to Blender imports.
- Added exporting straight to .blend files (requires Blender 5.0 or newer).
- Added transparency and double-sided materials to glTF exports.
- Added options to export attachment points (glTF) and the collision of WMOs.
- Added "Split Geosets" to export each geoset to its own OBJ file.
- Added filtering and resizing to lists of geosets, WMO groups and equipment.
- Added equipment models to NPC exports.
- Improved speed of map imports in Blender.
- Improved speed of exporting large WMOs (thanks Wobblucy).
- Fixed placement and size of equipment in character exports.
- Fixed animations of allied races in glTF exports.
- Fixed glTF animations when exporting without bone prefixes.
- Fixed missing cloak textures and incorrect geosets of customization choices.
- Fixed NPCs sharing skins when exported together.
- Fixed missing textures and doodads after cancelling an export.
- Fixed black textures in the original Blender add-on on newer Blender versions (thanks Wobblucy).
- Updates are now downloaded from the releases of this fork.
- Removed support for Macs with an Intel processor.

## 0.2.21 (06-11-2026)
- Fixed issue with CDN fallback for local builds for wowf and wow_anniversary.

## 0.2.20 (02-11-2026)
- Added support for World of Warcraft: Forever.

## 0.2.19 (22-06-2026)
- Fixed a regression causing modern map exports to fail.
- Fixed an issue that prevents certain WMO minimaps from exporting fully.

## 0.2.18 (22-06-2026)
- Added an "Export WMO Minimap" button to the model viewer for WMOs with minimaps.
- Added "Maps" tab to MPQ Legacy builds with map previews and exports.
- Added ability to export minimaps directly from maps for MPQ legacy builds.
- Added ability to export terrain with pre-baked and alpha map support for MPQ legacy builds.
- Added support for extended character customization (Dracthyr, Demon Hunter, Mechagnome etc).
- Added support for gender/class item texture variants.
- Added orthographic camera mode to model viewer.
- Added JSON sidecar for minimap exports with world-space metadata.
- Added dungeon journal encounter overlay on to map viewer.
- Fixed terrain blending in the map viewer.
- Fixed WMO minimaps to render properly for preview/export.
- Fixed an issue that caused Mechagnome customization textures to render incorrectly.
- Fixed GLTF primitives missing material index crashing Unreal Engine.
- Improved rendering of WMO models in the map viewer.

## 0.2.17 (09-05-2026)
- Implemented a new map viewer tool for exploring maps in 3D directly in wow.export.
- Implemented a new "ADT LoD" option for terrain exporting which uses the in-game LoD textures.
- Implemented a new "Export Minimap Tiles" option to the map exporter.
- Fixed a bug that prevented the correct WMO doodad sets from exporting on ADT exports.

## 0.2.16 (29-04-2026)
- Fixed a regression causing terrain UV maps to be broken.
- Fixed crash when loading Dracthyr characters (thanks Natnat).

## 0.2.15 (26-04-2026)
- Added ability to equip left and right shoulderpads independently.
- Added support for item variants in character customization.
- Added support for conditional character models (such as upright orcs).
- Added working builds for macOS Apple Silicon (ARM64). (3)
- Added ad-hoc codesigning to portable macOS builds to reduce security warnings.
- Added 'Apply Pose' checkbox to export models in their animated pose as OBJ/STL.
- Importing from Battle.net now uses the correct item appearance in character customization.
- Importing from Battle.net now loads your character's guild tabard customization.
- Improved item equipping in character customization to be quicker and easier.
- Improved 3D previews for WMO models.
- Improved 3D preview rendering with animated texture effects, submesh colors, and looping visual effects. (1)
- Improved rendering order of transparent and layered model parts in the 3D previewer. (1)
- Improved blend mode rendering for glowing and transparent model effects. (1)
- Improved output of newer WMO models when exporting directly as OBJ.
- Fixed issues that would prevent wow.export from functioning correctly on macOS. (2)
- Fixed 3D preview failing on macOS due to shader uniform limit. (2)
- Fixed crash when copying item IDs in character tab.
- Fixed an issue preventing the wireframe view from rendering correctly in the modelviewer.
- Fixed missing or incorrect textures on equipped items in the character viewer. (1)
- Fixed broken animations on models with long-running looping effects. (1)
- Fixed lighting being incorrectly applied to unlit model parts such as glowing overlays. (1)
- Fixed an issue that would cause wow.export to crash is last_export was a directory.
- Fixed an issue that would cause unnamed files to no longer appear in the raw client files list.
- Fixed an issue that would prevent Earthen characters from importing from Battle.net.
- Fixed item model exports missing material textures.
- Fixed an issue that prevents copying/exporting rows from the data table while a filter is active.
- Fixed an issue that prevented colour channel UI being inaccessible when previewing large textures.
- Fixed an issue that would cause the binary listfile to become corrupt in rare circumstances.
- Fixed an issue preventing some models from importing in to Blender (unsupported operand type).
- Fixed model animations not applying texture weight transparency, causing invisible geometry to render opaque.
- Fixed an issue causing the first texture of an WMO export to be missing when exporting from MPQ archives.
- Fixed an issue that caused posed characters exported as OBJ to have their skin upside down.
- Fixed an issue preventing the "Import Last Export" Blender add-on feature from working on macOS/Linux.
- Thank you to jarveson (1), VamooseAddons (2) and 0xUnkn0wN (3) for contributions included in this release.

## 0.2.14 (19-03-2026)
- Added "Creatures" tab, allowing export of NPCs with both custom and character models.
- Added ability to select/export multiple DB2 tables at once.
- Fixed some character item textures being selected for the wrong race/gender.
- Fixed an issue that caused Auto Camera to reset the camera when changing animations.
- Fixed an issue that would prevent data tables with BigInt values from opening in the data tab.
- Fixed an issue that would cause wow.export to crash when previewing UV layers on texture previews.
- wow.export will now optionally collect anonymous cache data for NPCs and quests for community usage.

## 0.2.13 (21-02-2026)
- Added guild tabard customization to character tool.
- Added housing decor categories to quickly filter decor models.
- Fixed an issue that prevented certain animations from exporting correctly.
- Fixed an issue that would prevent certain models from loading/exporting.
- Fixed a regression that caused WMO exports to error.
- Fixed a crash when opening the runtime log from the popup on the character tab.
- Fixed "Export Animations" checkbox missing on house decor tab.
- Fixed a bug that would cause the installer to hang under certain conditions.
- Fixed a bug that results in a partially-corrupt listfile state on network issues.
- Fixed house decor tab showing decor that doesn't exist in the game files.
- Fixed various issues with macOS builds (thanks schlumpf!)
- Blender add-on will no longer stop dead when importing if it encounters an error with one object (thanks BrettMCoding!).
- Removed casc.wago.tools as CDN fallback due to it missing files and replaced it with archive.wow.tools for now.
- Added a warning to the installer when trying to execute out of a ZIP archive.

## 0.2.12 (19-02-2026)
- Added cdn.blizzard.com and casc.wago.tools as CDN fallbacks.
- Added user-setting option to configure CDN fallback hosts.
- Fixed an issue that would cause functionality to fail after network errors.
- Fixed an issue that caused WMOs to incorrectly split by group on ADT exports.

## 0.2.11 (19-02-2026)
- Fixed an issue that would cause an error when exporting models with "Textures" disabled.

## 0.2.10 (02-02-2026)
- Added support for the new WoW Classic: TBC Anniversary product.
- Fixed a crash updating the Blender addon from the "update available" notification.

## 0.2.9 (31-01-2026)
- Added character hand-grip posing when holding weapons.
- Added a "Show Base Map" option to zone map exports to allow for overlay-only exports. 
- Fixed an animation loading priority bug for races with inherited animations.
- Fixed an issue that preventing exporting multiple maps from the zones tab at the same time.
- Fixed an issue that caused characters to wield bows in the wrong hand.
- Fixed an issue that would prevent the realm from persisting on the Battle.net import window.
- Fixed an issue that would cause equipment to render on characters in the wrong order.
- Fixed a regression that prevented automatic blender add-on install from working (again).

## 0.2.8 (24-12-2025)
- Added a "Replace Item" option to the context menu when clicking an equipment slot.
- Added a "Copy Item ID" and "Copy Item Name" option to equipment context menus.
- Added a status bar to the DB2 viewer to show total table row count.
- Improved automatic geoset visibility for helmets (ears, hair, etc).
- Adjusted customization controls (randomize, geosets, etc) to always be visible.
- Fixed an issue that caused the Battle.net realm to reset after every import.
- Fixed an issue that caused external animations (such as emotes) to be broken.
- Fixed an issue that caused "Hidden" transmog items to hide parts of the character's body.
- Fixed an issue that caused wow.export to crash when pausing an animation.
- Fixed an issue that would cause setting "Underwear" to "Hidden" to hide clothes.
- Fixed a regression that prevented WMO doodads from being previewed.
- Fixed a regression that prevented map tiles from being exported as OBJ.
- Fixed a regression that prevented automatic blender add-on install from working.

## 0.2.7 - The Christmas Miracle (23-12-2025)
- Rewrote the 3D modelviewer in WebGL2 for faster and more accurate previews.
- Equipment can now be previewed and exported on characters!
- Added ability to save/load characters in the characters tab.
- Added "Character Save Directory" setting to customize character save location.
- Added new "Decor" tab, allowing browsing and exporting of all housing decor.
- Added new "Item Sets" tab, allowing browsing and equipping of full item sets.
- Added new "Fonts" tab for CASC + MPQ installations, allowing preview/export of game fonts.
- Added animation playback controls to model and character viewers.
- Added keyboard shortcut to deselect all tiles on the map viewer.
- Added option to export character models as OBJ (posed).
- Added dropdown menu to select phase on zones map viewer.
- Added option to export videos as MP4 (video + audio) from videos tab.
- Added option to export subtitles from cinematics in the videos tab.
- Added option to export audio as MP3 from cinematics in the videos tab.
- Added global WMO minimap preview to terrainless maps in the map viewer.
- Added "Export WMO Minimap" option to export global WMO minimap as PNG.
- Added option to export individual character textures from the character viewer.
- Added option to export models and characters (posed) in STL format (for 3D printing).
- Added ability to copy rows/fields from the data table viewer (CTRL+C or right-click).
- Added option to export DB2 tables as SQL (with optional table creation).
- Added quick filters for OGG, MP3 and UNK to the audio tab.
- Added quick filters for LUA, XML, TXT, SBT, WTF, HTM, TOC, XSD and SRT to the text tab.
- Added ability to view raw binary strings from the install manifest tab.
- Added ability to choose custom coloured backgrounds on the character viewer.
- Added "box select" mode to the map viewer, making large tile selections easier.
- Added right-click context menus to most file lists, allowing numerous new actions.
- Added an item quality filter to the items tab.
- Added the option to import characters from Classic realms.
- Added "Data" tab to legacy MPQ installations allowing viewing/exporting of DBC tables.
- Added option to preview and export M2 and WMO models from legacy MPQ installations.
- Blender: Added a wow.export tab to the View3D toolbar, providing quick access to importing.
- Blender: Added an "Import Last Export" button to automatically import the last export.
- Unknown cinematics are now immediately available in the cinematics tab.
- Cinematic playback in videos tab now includes audio and subtitles.
- Optimized "Maps" tab to load 33x (97%) faster.
- Optimized map viewer to load initial tiles must faster.
- Heightmaps are now rotated by 90° CW when exported to better align with other software.
- Navigation bar has been redesigned because we've added too many features.
- Removed minimum width/height restrictions on the wow.export window.
- Fixed numerous playback issues in the "Audio" tabs (MPQ & CASC).
- Fixed an issue that caused GLTF animations to be missing a frame.
- Fixed an issue that would cause wow.export to close immediately after updating.
- Fixed an issue that caused the map viewer to not auto-center on available tiles on a map.
- Fixed an issue that caused map tiles to not immediately render when opening a map.
- Fixed an issue that would cause context menus to appear behind other UI elements.
- Fixed an issue that caused exported map tiles from Classic builds to be completely black.
- Fixed an issue that caused WMOs to export with the wrong textures.
- Fixed an issue that caused characters/models to appear with white eyes.
- Fixed an issue that caused the wrong paths to appear in the toast after exporting.
- Fixed an issue that caused audio playback to stop after 13~ seconds.
- Fixed an issue that caused Wowhead character imports to use the wrong body type.
- Internal: Fixed long-standing double-close bug in development builds.

## 0.2.6 (24-11-2025)
- Added 'Copy Log to Clipboard' button to the crash screen.
- Added 'Use 3D Camera' to character viewer settings for legacy camera control.
- Fixed an issue that prevented Battle.net armour lookups with special characters.
- Fixed an issue that prevented wow.export from working on machines with a UTF8 usernames.
- Improved DB2 table loading performance by utilizing DBD manifest for direct lookups.
- wow.export will remain functional with most features even if listfile fails to load.
- Fixed an issue that would cause wow.export to get stuck in a "Busy" state.

## 0.2.5 (Hotfixes)
- 21/11 Fixed an issue that prevent the "Clear Cache" option from working.
- 21/11 Fixed an issue with "Quick Filter" only working with regular expressions enabled.
- 21/11 Fixed an issue that caused the legacy listfile option to not function correctly.
- 21/11 Fixed an issue that caused some settings options to appear oversized.
- 21/11 Fixed an issue that caused the download size for updates to appear double what it is.
- 21/11 Fixed an issue with WMO LOD/group files appearing in models tab on legacy listfile mode.
- 21/11 Fixed an issue that caused wow.export to crash toggling Show Grid/Show Background.
- 22/11 Fixed an issue that caused a crash when loading the item tab with "Show unknown items" enabled.
- 22/11 Fixed an issue that caused some maps to not be listed in Classic versions of WoW.
- 23/11 Fixed an issue that caused character animations to break when switching to Models tab and back.

## 0.2.5 (21-11-2025)
- This update contains significant internal refactors that reduce wow.exports memory usage by over 1GB and introduces major performance improvements across the whole application, from loading to model previews. This may introduce unexpected bugs or instability, please report them to us.
- Implemented support for legacy MPQ-based installations (0.X - 3.X).
- Source/build selection screen has been redesigned with a new interface.
- Character customization has been redesigned with a new interface and controls.
- Added new binary listfile format (enabled by default), reducing memory usage by 400MB.
- Added new virtual memory backed DB2 support, resulting in significant performance and memory improvements (with scope for further improvements now available in future updates).
- Added support for new variable layer terrain blending on Midnight maps.
- Added support (import + export) for variable layer alpha maps on Midnight maps.
- Added texture height support for alpha maps in Blender add-on.
- Added optional "legacy listfile" option in settings to use old text-based listfiles.
- Added support for custom heightmap resolutions.
- Added support for "external" animations in the 3D model preview.
- Added ability to select and export multiple maps from "Zones" at the same time.
- Added new expansion icons for filtering + listfile views.
- Added animation support in the 3D model viewer for models with external skeletons.
- Added character animation previews in the "Characters" tab.
- Added colour preview/palette selector for colour-based customization options.
- Added the ability to import 1.0/2.0 .chr files from WoW Model Viewer.
- Added the ability to import Wowhead Dressing Room characters from URL.
- Added "Export PNG (3D Preview)" and "Copy to Clipboard (3D Preview)" options to character viewer.
- Added ability to preview cinematics directly in the Videos tab without exporting.
- Added ability to apply baked NPC textures to characters (Textures -> Apply to Character).
- Added "Randomize Customization" button to the character viewer.
- Added support for WoW Classic Titan Reforged in China.
- Reduced load time of characters tab from approximately 50s to 219ms (230x faster).
- 'Show M2/M3/WMO' checkboxes have been replaced with a new quick filter under the models list.
- Removed 'Show File Data IDs', this is now the default behavior.
- Fixed patch service URL for Chinese region.
- Fixed an issue that would cause map tiles to stop rendering when panning/zooming.
- Fixed an issue that caused glitched artifacts to appear on character models.
- Fixed an issue that caused 3D animation previews to appear horribly disfigured.
- Fixed frame timestamp ordering in GLTF exports which prevented import in spec-compliant engines.
- Fixed an issue that caused duplicate bone names in GLTF exports (bone[1] is now prefixed _skeleton).
- Fixed an issue that prevented wow.export from automatically discovering certain file types.
- Fixed an issue causing floating-point precision from data tables to be rounded, making data table exports accurate and solving minor inaccuracies across the application.
- Fixed an issue with alpha premultiplication causing inaccurate alpha map exports.
- Fixed an issue causing seams to appear on maps imported with the Blender add-on.
- Fixed an issue that would prevent exporting raw WMO group files with Enable Shared Children disabled.
- Fixed an issue that caused doodad sets to not appear correctly in 3D previews.
- Fixed an issue that would cause "Clear Cache" to hang indefinitely.
- Fixed an issue that would cause the realm name entered on character import not to persist.
- Fixed an issue that would cause liquid chunks in exported ADT tiles to appear at incorrect heights.
- Fixed an issue that would cause ocean liquid to appear orange when imported into Blender.
- Fixed an issue that would prevent character customization working in 12.X (Midnight).
- The automatic update feature can now be disabled by passing the --disable-auto-update CLI flag (not recommended).
- The last_export logfile is now created if it does not exist, rather than requiring manual creation to enable.
- Internal: update nw.js from 0.69.1 ⇉ 0.104.1
- Internal: build process requires C++ compilation tools (node-gyp, python3, etc)

## 0.2.4 (14-10-2025)
- Reduced memory usage when exporting heightmaps by ~4000x.
- Heightmap resolution is now separate from terrain texture quality.
- Added option to export heightmaps at 64x64 (native non-scaled resolution).
- Added option to export 8-bit (grayscale, 1 byte/pixel, 0-255 range) heightmaps.
- Replaced 32-bit depth toggle for heightmaps with a bit-depth dropdown.
- Added the option to export character models as GLB (GLTF Binary).
- Fixed an issue that prevented character models from being exported.

## 0.2.3 (12-10-2025)
- wow.export now has a built-in help section with common FAQs and tutorials.
- Added new GLB (glTF binary) format for exporting models with full-resource packing.
- Added 'Split WMO Groups' to export WMO groups as separate OBJ files.
- Visually overhauled the `View Recent Changes` tab.
- Allow `View Recent Changes` to work in development builds.
- `Export Raw` option has been removed from maps and merged into the export button.
- Consolidated `Raw`, `Heightmap`, `OBJ` and `PNG` map exports into one button.
- Added an informational notice when viewing a map with no terrain with a global WMO.
- Fix issue that caused opening the `Items` tab to crash.
- Fix issue that caused the auto updater to not restart wow.export automatically.
- Fix regression that caused textures to appear black in terrain baking.
- Fix an issue that would cause a crash-to-desktop when exporting 8k+ heightmaps.
- Fix an issue that prevented glTF character models from exporting with textures.
- Fix an issue that prevented OSX builds from launching due to being 'damaged'.

## 0.2.2 (06-10-2025)
- Implemented option to export textures as WebP (textures, atlas and zone maps).
- Improved CDN fallback support for countries with heavy censorship.
- Requests to Blizzard CDN servers will now use HTTPS instead of HTTP.
- Updated decryption logic to support a file format change in Midnight Alpha.
- Fixed an issue that prevented models with rotation/scale M2Tracks from importing into Blender.
- Fixed an issue that caused Legion and Battle for Azeroth expansion icons to be swapped.
- Fixed an issue that caused the notification toasts to appear underneath other UI elements.
- Fixed an issue preventing "View Recent Changes" from working on non-Windows builds.
- Fixed an issue that prevented the new Blender add-on from working due to a missing script.
- Fixed an issue that caused the horizontal scrollbar to not immediately appear/update when viewing data tables.
- Fixed an issue that caused the vertical scrollbar to go past the viewport on the data table viewer.
- Fixed an issue that caused two rows to be outside the visible viewport on the data table viewer.
- Fixed an issue that would cause an ERR_LOG_OVERFLOW crash on I/O limited machines.
- Fixed an issue that caused the animation preview dropdown to remain visible during texture previews, hiding the UV overlay buttons.
- Fixed issue that prevented the texture atlas regions from being selectable.
- Fixed issue that caused texture atlas region tooltips to render off-screen.
- Fixed issue that caused the texture atlas region overlay to not align properly.
- Removed deprecated Remote Control Protocol (RCP) system that was no longer maintained or used.

## 0.2.1 (01-10-2025)
- Fixed an issue that caused the auto-updater to not restart wow.export after updating (update: this did not fix it, might still happen until next update).

## 0.2.0 (01-10-2025)
wow.export's first update of the year is a big one and with that there's a bunch of new features as well as various improvements, changes and fixes. Please note that some newer features might still be rough around the edges, we expect there to be another update in the next few months that improves these and also adds support for any changes Midnight Alpha might bring.

### General/features
- Added animation previews to the built-in modelviewer (work in progress, many don't preview correctly yet).
- Added "Import Liquids" to Blender add-on, fully supporting all liquid types on map tiles.
- Added "Export Heightmaps" button for maps, allowing 16-bit/32-bit heightmap generation with cross-tile range relativity.
- Added "Show Background" option to set a customizable background colour to the model viewer.
- Added partial support for M3 models (geometry only).
- Map selections can now be exported as stitched PNG images - including the whole map!
- Exported PNG images now properly utilize Sub, Up, Average and Paeth filters, resulting in better compression.
- Added UV layer inspection on the model-viewer. Preview a texture from the ribbon and choose a UV layer to overlay.
- Model textures can now be exported directly from the texture ribbon when previewing a model.
- Importing M2 models into Blender using the wow.export add-on now correctly handles transparency and other basic shader settings (requires exported metadata).
- Added UV animation support to the wow.export Blender add-on (requires exported metadata).
- Added "Show Bones" option to preview model armature in the model viewer.
- Maps can now be filtered by expansion using expansion icons above the map list.
- Added "Zones" tab which allows you to view all zones within the game.

### Data Tables (work in progress)
- Added "Data" tab that allows you to view data tables within the client!
- Per-column data table filtering e.g id:5000 name:"test name" (supports regex).
- Search icon on column headers enables quick per-column filtering.
- Sort icon on column headers enables per-column sorting.
- Data tables can be exported as CSV files (either whole, or based on a selection).

### Loading
- wow.export now only loads data that is necessary on startup. Individual tabs will now incur smaller mini-loading screens as data is required. This reduces initial load times by 30+ seconds and decreases overall memory usage for most users.
- Remote CDN hosts are now speculatively pre-resolved, reducing load times.
- Listfiles are pre-loaded and filtered ahead-of-time, reducing load times.
- Unknown sounds are no longer pre-loaded, reducing load times.
- Texture file data is no longer pre-loaded, reducing load times.
- Model file, creature and item data is no longer pre-loaded, reducing load times.

### Settings
- Added option that controls the inclusion of prefix bones in glTF exports (thanks thunderysteak!).
- Added option that controls the amount of scroll lines, default is 4 which should make scrolling smoother (thanks NoodleBug!).
- Added option to the Blender addon to create collections for WMO doodad sets (thanks KiaArmani!).
- Added option to prefix 3D preview exports to prevent overwrite (enabled by default).
- Metadata exports for M2 and WMOs are now enabled by default.
- Listfile URL no longer supports build wildcard (long unsupported by official endpoints).
- Added "Name Exported File" option which can be disabled to export using fileDataIDs as filenames.

### UI
- Added expansion icon for Midnight.
- Search inputs are now debounced, preventing UI stuttering when typing.
- Changing tab (Models, Textures, etc) no longer resets your scroll position.
- Map viewer can now zoom out two additional levels.

### Technical
- Map viewer no longer keeps map tiles in memory, dramatically improving memory usage.
- Exported CSV files (data tables, model placement, etc) now escape special characters.

### Cross-platform support
- Started generating builds for Linux & MacOS (still a work in progress, not yet finished).
- Added cross-platform support for Linux & MacOS into updater application.
- Blender add-on installation now supports Linux & MacOS.

### Fixes
- Fixed issue with WMO textures being incorrectly assigned in glTF exports.
- Fixed issue causing cyclic glTF animations have incorrect frame ranges.
- Fixed issue that prevented terrain exported with texture quality "None" from being importable due to referencing missing textures.
- Fixed issue that caused MH2O bitmaps in advanced data to be incorrect.
- Fixed issue that preventing texture previews on the model viewer from working.
- Fixed issue causing terrain UV maps to be non-normalized causing visible seams.
- Fixed issue that caused model viewer camera to not properly show the model in frame.
- Fixed issue that caused panning on larger models to be slow and difficult.

### Internal
- Updated three.js from r111 to r179 (some color changes might be observed in model previews).
- Updated Battle.net patch service URLs.
- Updated to Vue 3.5.21.
- Replaced pkg dependency for building updater with bun to eliminate cross-platform issues.
- Removed build dependencies node, acorn, terser, filesize, chalk, request, tar, ssh2-sftp-client, eslint and sass.

## 0.1.65 (31-12-2024)
- Added option to view and export texture atlas regions from the texture viewer.
- Added support for newer root manifest format introduced 11.1+.
- Added patch region for China.

## 0.1.64 (21-07-2024)
- Fix issue with exports not starting for some users due to an issue introduced in 0.1.62.

## 0.1.63 (20-07-2024)
- Added more verbose logging for required downloads during loading to hopefully figure out why some users are having issues.

## 0.1.62 (19-07-2024)
- Added warning for users who set the last export file as a directory.
- Fixed issue with raw map exports skipping certain WMOs.

## 0.1.61 (16-07-2024)
- Fixed issue with raw WMO exports failing due to missing LOD groups.

## 0.1.60 (15-07-2024)
- Added exporting of .skel files and files referenced by .skel files for raw M2 exports.
- Added exporting of WMO LOD groups for raw WMO exports.
- Added exporting of other WDT files for raw map exports.
- Added option to blend the terrain textures from the exported alpha maps in the Blender add-on.
- Improved blending on some character textures.
- Improved memory usage for WMO previewing and exporting.
- Improved CASC loading to fall back to CDN for missing config files.
- Fixed missing map name from raw ADT export filenames.
- Fixed missing bone data from OBJ exports with bone JSON exports enabled.
- Fixed issue where filtering textures by items would only show textures for one gender.
- Fixed issue with alpha maps from early maps such as Emerald Dream being exported incorrectly.
- Fixed issue causing seams to appear on baked character textures.
- Fixed issue with character tab layout being unusable on higher display sizes.
- Fixed issue that caused character texture overlay to stop appearing after changing tabs.
- Fixed issue that caused geoset control in the Models and Character tabs to be linked.
- Fixed issue that caused wow.export to run out of memory when exporting incredibly large WMOs.

## 0.1.59 (29-02-2024)
- Initial support for exporting textured character models and their customizations to glTF. Some customizations are not yet supported.
  Note: Please see the pinned issue on top of our GitHub issues page for known issues/requests before reporting a bug/making a suggestion.
- New and improved 3D camera controls in the model viewer.
- Holding SHIFT and ALT now allows for more precise camera movement.
- Fixed missing animations on models that share rigs (e.g. void elf/upright orc/nightborne).
- Added expansion icon for The War Within.
- Improved default geoset selection.

## 0.1.58 (11-02-2024)
- M2 models can now be exported with all their animations when using glTF. (Beta feature)
- Added additional bone names for non-keybone bones.
- Added optional setting (disabled by default) to also display unnamed/unknown items in the "Items" tab.
- Added exporting of all doodads when exporting raw WMOs.
- Fixed alpha channels not decoding correctly on some BLPs.
- Fixed skin names appearing in raw export filenames for M2s.
- Improved performance when loading models for previewing while "Show Textures" is disabled.
  Note: When enabling the "Show Textures" checkbox a reload of the model is needed for textures to appear.

## 0.1.57 (25-01-2024)
- M2 models can now be exported in the glTF format (complete with armature)! 🎉
- WMO models can now be exported in glTF format (does not support doodads).
- Fixed issue with models added since 9.2+ not containing names.

⭐ [Special thank you to Kathen for contributions in 0.1.57]

## 0.1.56 (20-01-2024)
- Blender add-on fix (make sure to update the addon).

## 0.1.55 (19-01-2024)
- Updated default listfile, encryption key and data definition downloads to come from GitHub.
- Fixed fallbacks for listfile, encryption key and data definition downloads.
- Fixed long material names crashing Blender imports (make sure to update the addon).
- Fixed unnecessary log message always being logged during listfile parsing.

## 0.1.54 (09-12-2023)
- Fixed loading of 10.2.5 installations by adding WDC5 support for DB2 files.

## 0.1.53 (05-12-2023)
- Fixed an issue that caused wow.export to crash on startup.

## 0.1.52 (05-12-2023)
- Updated add-on to support Blender 4.0.

## 0.1.51 (25-09-2023)
- Added fallback URLs for listfile, encryption key and data definition downloads.
- Added support for HTTP 302 redirects when downloading files.
- Added logging of listfile download failure reason.

## 0.1.50 (17-08-2023)
- Fixed loading of 10.1.7 installations after Blizzard changed something.

## 0.1.49 (23-05-2023)
- Added mainline PTR 2 to the product list.
- Added file type detection for .anim (2x), .bls, .tex, .avi and .db2.
- Added exporting of OBJ1/LOD ADT files for raw map exports.
- Fixed an issue that broke unknown file type detection in the raw files tab.
- Fixed an issue where unknown files would fail to export.

## 0.1.48 (10-03-2023)
- Adds preliminary support for reading DB2 tables in 10.1+.

## 0.1.47 (23-01-2023)
- Fixes an issue with DB2 reading for certain DB2 tables.

## 0.1.46 (23-01-2023)
- Fixes an issue that causes M2 models exported as part of an ADT to have the wrong file extension.
- Removed China as a supported region, as the CDN is no longer available.

## 0.1.45 (22-01-2023)
- Updated to support World of Warcraft v10.0.5+ and v3.4.1+.
- The "Textures" option for map tile exporting is now enabled by default.
- Improved load times when previewing large WMO models.
- The following breaking changes have been made to raw M2 exporting to keep it consistent with the other export systems:
	- `.skin` files are now named as they appear on the community listfile instead of `{skinName}.skin`. If the fileDataID does not appear on the listfile, `unknown/{fileDataID}.skin` will be used.
	- `.skel` files are now named as they appear on the community listfile instead of `{modelName}.skel`. If the fileDataID does not appear on the listfile, `unknown/{fileDataID}.skel` will be used.
	- `.bone` files are now named as they appear on the community listfile instead of `{modelName}_{X}.bone`. If the fileDataID does not appear on the listfile, `unknown/{fileDataID}.bone` will be used.
	- `.anim` files are now named as they appear on the community listfile instead of `{modelName}{animID}-{animSubID}.anim`. If the fileDataID does not appear on the listfile, `unknown/{fileDataID}.anim` will be used.
	- Raw `.skin`, `.skel`, `.bone` and `.anim` files exported with M2 models now respect the "Enable Shared Children" option and will be exported accordingly.
	- Raw M2 models will now be exported with a manifest file `{modelName}.manifest.json` which contains metadata about any associated files that were exported with it (textures, bones, skins, etc).
- Added ability to export complete ADT tiles as raw client files.
- Fixed issue that prevented unknown sound files from being auto-detected in "Browse Raw Client Files".
- Fixed exporting of WMO MLIQ data.
- Fixed an issue that caused models to export with incorrect names when exporting multiple models at once.
- Fixed issue that would prevent the "Clear Cache" button in settings to work under certain circumstances.
- Fixed various issues that would prevent certain DB2 files from being read.
- Fixed issue that prevented map tile exporting when "Enable Shared Children" is disabled.
- Fixed an issue where strings from decrypted DB2 data could be corrupt.

## 0.1.44 (24-10-2022)
- Added preview and export support for new texture references used in some Dragonflight WMOs.
- Added expansion icon for Dragonflight.
- Added Classic Era (1.14) to product list.
- Fixed an issue where DB2s could not be exported as raw client files.

## 0.1.43 (29-05-2022)
- Added ability to click + drag when selecting map tiles, making large selections much quicker.
- Added a "Copy to Clipboard" button for the model-viewer, allowing the 3D preview to be directly copied to the clipboard without needing to export, complete with transparency.
- Added a "Copy to Clipboard" button to the texture tab, allowing the currently active  texture to be copied clipboard without needing to export, complete with transparency.
- Added a "Copy to Clipboard" button for the text/script viewer.
- Added the 'View in Explorer' option to the toast menu when exporting PNG previews for 3D models.
- Added 'Preview' option to model viewer texture ribbon, allowing textures to be previewed without switching to the textures tab.
- Added fog data (MFOG) to the advanced meta-data WMO exports under the fog property.
- Added 'Display File Lists in Numerical Order' option to order by file data ID instead of alphabetically by filename.
- Added 'Browse Install Manifest' feature to the right-hand navigation drop-down menu, allowing browsing/exporting of all installation (binary, executable, etc) files for the loaded game client.
- Added 'Browse Raw Client Files' feature to the right-hand navigation drop-down menu, allowing browsing/exporting of all files in the loaded game client.
- Added button to auto-detect file types for unknown files, found on the 'Browse Raw Client Files' screen.
- Added 'Enable Shared Children' option in settings, which can be disabled so that objects within a WMO/ADT are exported into the output directory of the originally selected object instead of to their own directories.
- Added 'Last Export File Location' option to control where the export manifest is written.
- Added MLIQ (liquid) data to WMO JSON data for advanced users (see https://wowdev.wiki/WMO#MLIQ_chunk).
- Fixed an issue that prevented the first texture for an M2 model from showing on the 3D preview texture ribbon.
- Fixed an issue that caused the PNG preview export for 3D models to display the wrong path in the log/toast.
- Fixed a memory issue with PNG writing which should improve performance during exports.
- Fixed an issue that would cause the application to run out of memory and crash when exporting high-resolution textures, or models that included such textures.
- Fixed an issue which caused WMO models to sometimes show the wrong textures in the 3D preview.
- Fixed numerous internal issues related to parsing data tables.
- Fixed an issue that would cause the M2/WMO filtering to break when toggling file data ID visibility.
- Fixed an issue that caused .skel/.bone files included in M2 raw exports to incorrectly include the .m2 file extension.
- Replaced the default Data Table Definition Repository URL with a proxy in the interest of users in China, where GitHub is firewalled.
- Unknown sound, BLP and M2 files dynamically found via data-table scanning will now be placed on file lists as unknown/<id>.<ext> instead of `unknown_<id>.<ext>`.
- Exporting a raw M2 file with the .skin file option enabled will now also export LOD skin files.
- The texture ribbon on the 3D model viewer will now show associated textures for models that have no 3D geometry associated, such as spells.
- Adjusted a number of error messages to provide more helpful information.
- Removed the buttons to view textures/maps on the wow.tools website.
- Features previously accessed via buttons on the right-hand side of the main navigation menu have been consolidated into a single dedicated button found in the same location.
- Implemented numerous tweaks to the visual design of wow.export.
- The default window size of wow.export has been changed to 1370x988.
- Renamed the 'wow_classic_beta' branch to 'Beta: World of Warcraft Classic' with the tag 'Classic Beta'.
- Renamed the 'wow_classic_ptr' branch to 'PTR: World of Warcraft Classic' with the tag 'Classic PTR'.

## 0.1.42 (12-03-2022)
- wow.export now has a new website located at https://www.kruithne.net/wow.export/
- By default, listfiles will now be downloaded from https://www.kruithne.net/wow.export/data/listfile/master
- By default, TACT encryption keys will now be downloaded from https://www.kruithne.net/wow.export/data/tact/wow
- Files do not exist in the loaded game installation will no longer appear in file lists.

## 0.1.41 (16-01-2022)
- Added `ambientColor` field to WMO groups in JSON metadata (MDAL).

## 0.1.40 (20-10-2021)
- Added vertex colour data to ADT export meta JSON.
- Added texture height scale/offset to alpha map meta exports.
- Fixed missing fileDataID column in CSV placement file for ADT exports.
- Fixed issue that caused missing data in merged alpha map exports.
- Fixed issue that prevented M2 .skel files from exporting in raw exports.
- Fixed issue that caused navigation issues from the Blender add-on screen.

## 0.1.39 (14-09-2021)
- Added option to export M2 bone data into a relative *_bones.json file.
- Added an `exportID` property to `EXPORT_` and `HOOK_EXPORT_COMPLETE` RCP messages.
- M2 models exported with a skin will now be named uniquely based on the selected skin.
- Fixed issue with texture ribbon being overwritten by M2 textures when viewing a WMO.

## 0.1.38 (13-09-2021)
- Implemented remote control protocol for advanced users.
- Regular expression matching is now case-insensitive.
- Fixed issue that prevented certain models from rendering while the texture ribbon is active.

## 0.1.37 (01-09-2021)
- Added texture ribbon to the 3D model viewer, allowing inspection of used textures.
- Added ability to copy item names/IDs to the clipboard from the item browser.
- Added ability to view items on Wowhead (external) from the item browser.
- Added button to open maps externally in wow.tools (external) on the map viewer.
- Texture viewer will now export the previewed texture if no user selection has been made.
- Selecting textures/models for an item will now reset the respective filter.
- Consolidated option to view item models/textures into a context menu.
- Removed buttons to toggle sidebar visibility; sidebar is now always visible.
- Changed Discord links in the footer/crash screen to point to new support location.

## 0.1.36 (31-08-2021)
- Added `colors` property to M2 metadata containing color/alpha timelines for models.
- Added `textureWeights` property to M2 metadata containing global texture transparency timelines for models.
- Added `transparencyLookup` property to M2 metadata for texture unit mapping to transparency entries.
- Added `textureTransforms` property to M2 metadata defining texture animation timelines.
- Added `textureTransformsLookup` property to M2 metadata for texture transform lookups.
- Added `skin.fileName` and `skin.fileDataID` properties to M2 skin metadata.
- Added `boundingBox`, `boundingSphereRadius`, `collisionBox`, `collisionSphereRadius` properties to M2 metadata.
- Added `animFileIDs` property to M2 metadata mapping animation IDs to relative `.anim` files.
- Added option to export all associated raw `.anim` files with M2 models.
- Added option to export liquid (water, lava, etc) data for ADT tiles.

## 0.1.35 (30-08-2021)
- Fixed issue that caused invalid OBJ files to be produced for M2 collision geometry.
- Added `skin.subMeshes.enabled` property to M2 metadata, indicating which sub-meshes were exported.
- Added `groups.enabled` property to WMO metadata, indicating which WMO groups were exported.
- Added `textures.fileNameInternal` property to M2 metadata, mapping fileDataID to a listfile entry.
- Added `textures.fileNameExternal` property to M2 metadata, pointing to texture export location (relative to OBJ).
- Added `textures.mtlName` property to M2 metadata, linking to an entry in the MTL file.
- Added `textures` property array to WMO metadata, providing expanded texture mappings.
- Added 'Load Unknown Files' option to toggle loading of unknown files from DB2 tables.
- Added 'Load Model Skins' option to toggle loading of M2 skins for creatures and items.
- Unknown sound files are now listed with the `.unk_sound` extension rather than `.ogg`.
- Unknown sound files are now automatically type-detected on export and given the correct extension.

## 0.1.34 (24-08-2021)
- Added height textures to ADT alpha map exports, mapped in the metadata layer entries.
- Added effectID (GroundEffectTexture#ID) property to ADT alpha map layer metadata.
- Added advanced foliage meta data exporting (disabled by default).

## 0.1.33 (13-08-2021)
- Added support for unknown sound files, now listed as "unknown_xxx.ogg".
- Fixed issue that prevented unknown model/textures from appearing in the listfiles.

## 0.1.32 (28-06-2021)
- Added export/import support for additional UV layers in WMO objects.
- Added export support for additional vertex colour layers in WMO objects.
- Added BLP texture exports for raw WMO files.

## 0.1.31 (04-06-2021)
- Updated Blender add-on to support Blender version 2.93.
- Improved group names in WMO meta data exporting.
- Added option for POSIX-style path formatting in exported files.
- Added option for exporting linked .skel/.bone files with raw M2 exports.
- Added skeletonFileID/boneFileIDs fields to exported M2 metadata.
- Added export support for secondary/tertiary textures on WMO models.
- Fixed issue that prevented certain map tiles from preview/exporting.

## 0.1.30 (01-05-2021)
- Added 'Export Textures' option to sidebar to allow models to be exported without textures.
- Added fileDataID, fileName and internalName fields to exported M2 meta data.
- Added option to export raw WMO group files (when exporting raw WMO models).
- Added support for MWDS, allowing ADT-defined multi-group support on WMO models.
- Added a wireframe rendering mode to the 3D model preview for both M2 and WMO.
- Added model texture controls to the map exporter interface.
- Added product support for Classic TBC / PTR builds.
- Added portal information to exported WMO meta data.
- Added import controls to the Blender importer add-on.
- Replaced the 'Copy File Directories' setting with a 'Copy Mode' control, with a FileDataID option.
- Changed the default alpha mode to CHANNEL_PACKED in the Blender add-on.
- Fixed issue that caused incorrect nesting when imported with the Blender add-on.
- Fixed issue that caused ADT tiles with Alpha Maps to reference missing baked texture.
- Fixed issue that caused a crash when selecting an encrypted model with an unknown TACT key.
- Fixed issue that caused 'invalid installation' error message from not dismissing after retry.
- Fixed issue that caused missing alpha channels on ADT exports for some users.
- Fixed issue that caused invalid collision OBJ files to be exported.
- Fixed issue that caused WMO doodad sets to be incorrectly exported.

## 0.1.29 (29-03-2021)
- Added new 'Items' tab, allowing model/texture look-up of specific game items.
- Added ability to select multiple files for import with the Blender add-on.
- Added ability to toggle individual colour channels in the texture browser.
- Added option in Blender add-on to create vertex groups for submeshes.
- Added option in Blender add-on to bypass anti-duplication check for ADT imports.
- Added render flags and blending mode data to M2 meta data exports.
- Added texture types to M2 meta data exports.
- Fixed issue that prevented tiles with missing textures (such as Pandaria_20_20) from exporting.
- Fixed issue that caused exports to 'cancel' after closing the 'export successful' toast.
- Fixed issue that caused default doodad sets in WMOs to not export for ADT tiles.
- Fixed issue that caused OBJ models to export with unused/loose vertices.
- Fixed issue that caused skins to disappear when switching between item models.
- The 'successfully exported' toast will now remain visible until dismissed.

## 0.1.28 (12-03-2021)
- Added skin selection/export support for creatures/items.
- Added double-sided rendering to M2/WMO 3D previews.
- Added option to display/search file data IDs in listfiles.
- Improved skin naming to fit on screen.
- Improved default selected geosets for models.

## 0.1.27 (27-02-2021)
- Added option to export UV2 data for M2 models as non-standard OBJ property (disabled by default).
- Added texture information (name, dimensions, encoding) to the texture preview window.
- Added option to export meta data for BLP files (disabled by default).
- Added option to export meta data for WMO files (disabled by default).
- Added 'Use Alpha' option to the Blender add-on. If unchecked, alpha channel is disabled and unlinked in the shader.
- Added vertex colouring data into WMO meta data files.
- Renamed import menu option in Blender add-on from 'WoW OBJ (.obj) (experimental)' to 'WoW M2/WMO/ADT (.obj)'.
- Layer meta data for ADT alpha maps is now exported in JSON format.
- Textures for ADT alpha maps are now exported to their own relative path if 'Enabled Shared Textures' is enabled.
- Textures for ADT alpha maps now have resolved names from the listfile, rather than fileDataIDs.
- Fixed issue in Blender add-on that caused doodads to import slightly offset.
- Fixed issue that could cause alpha channel to be linked incorrectly in imported material shaders.
- Fixed issue that preventing pasting into a listfile search under some circumstances.

## 0.1.26 (09-02-2021)
- Added a 'Paste Selection' feature for selecting from clipboard input.
- Added a selection counter underneath listfiles.
- Fixed an issue with broken selection information appearing under the skin menu.

## 0.1.25 (27-01-2021)
- Added legacy fallback support for MDX/MDL files in old WMOs.
- Added a file count indicator under listfiles.
- Fix an issue with spaces being included in MTL material names.

## 0.1.24 (17-12-2020)
- Fixed missing escape slashes in regex guide tooltip.
- Fixed an issue that prevented exporting Classic WMOs with missing materials.
- Added a 3D grid to the model viewer (can be toggled on the sidebar).
- Added the 'Split Large Terrain Maps' options to settings.
- Added the 'Split Alpha Maps option to settings.
- Removed the 'Map Texture Split Threshold' option from settings.

## 0.1.23 (28-11-2020)
- Added a warning to the configuration screen for export directories that contain spaces.
- Added indicator for when regular expression searching is enabled with quick-guide tooltip.

## 0.1.22 (26-11-2020)
- Fixed issue that prevented raw M2/skin exports.
- Fixed an issue with local user-defined listfiles not working without a wildcard.
- Fixed an issue that prevented exporting of cinematics that are locally corrupted.

## 0.1.21 (25-11-2020)
- Added new 'Text' tab which allows preview/exporting of subtitles, Lua, XML, HTML, config and more.
- Fixed an issue that prevented data tables from parsing on newest WoW builds.

## 0.1.20 (23-11-2020)
- Added expansion icons to the map exporter list.
- Added ability to cancel exports that are in-progress.
- Added verbose progress information for heavy export tasks (WMOs, ADTs, etc).
- Added 'Strip Whitespace From Copied Paths' option to settings.
- Fixed an issue exporting pre-baked map tiles that lack height textures. (example: https://i.imgur.com/v9nRgjk.jpg)
- Fixed an issue that caused the toast bar to disappear while an export was in progress.
- Fixed an issue with exported WMO objects having .obj prefixed MTL names.
- Fixed an issue that prevented BLTE from parsing data blocks correctly.
- Using the automatic Blender add-on installer now targets all installed versions of Blender on your system.
- Definitions for data tables are now automatically updated (update repository can be configured in settings).

## 0.1.19 (19-11-2020)
- Added 'Strip Whitespace From Export Paths' option to settings (enabled by default).
- Added the FileDataID field to ModelPlacementInformation CSV files.

## 0.1.18 (10-11-2020)
- Added 'Texture Alpha' option to model exporter, allowing binary control of texture transparency on models.
- Added geoset labels for new Shadowlands customization.
- Fixed issue that prevented wow.export from failing on corrupt game installations.

## 0.1.17 (25-10-2020)
- Added ability to export M2 meta data as .json (disabled by default).

## 0.1.16 (07-09-2020)
- Fixed issue that prevented wow.export from working when launched from the start menu.

## 0.1.15 (16-08-2020)
- Fixed issue that caused wow.export to crash when registering large amounts of encryption keys.
- Exporting M2 models as RAW will now include related BLP files.
- Fixed inconsistency with whitespace in exported file paths (it is now always stripped).

## 0.1.14 (08-08-2020)
- The map viewer now supports selecting all tiles at once (Control + A).
- Added 'Include Holes' option, allowing map tiles to be exported without holes.

## 0.1.13 (30-07-2020)
- Added information tooltips to export control checkboxes.
- Added a 'View Log' button to the top-right navigation for quick access of the application log.
- Fixed issue that prevented mouse wheel navigation on listboxes from being accurate.

## 0.1.12 (23-07-2020)
- Fixed issue that prevented Blender add-on from working on non-English Blender clients.
- Fixed issue that caused exported PNG files to be premultipled (black splotches).
- Added option to export game objects with map tiles (WIP, slightly broken).

## 0.1.11 (21-07-2020)
- Added 'Export .skin files' option for raw M2 exporting.
- Fixed issue that prevented some Classic WMOs from exporting correctly due to filename whitespace.
- Exported models now have proper material names instead of fileDataIDs.
- MTL material names are now prefixed with a non-numeric value for compatibility with Maya.

## 0.1.10 (19-07-2020)
- Fixed issue that prevented doodad sets from exporting/previewing under certain circumstances.
- 3D model panning via W, A, S, D, Q, E keys implemented.
- Allow users to manually configure the map texture split threshold in configuration.
- Added 'Use Absolute Model Placement Paths' option.

## 0.1.9 (13-01-2020)
- 'Enable Shared Textures' now exports textures to their full path, rather than a unified directory.
- Added a 'Use Absolute MTL Paths' option in settings for Cinema 4D users.
- Added a 'Copy File Directories' setting which makes CTRL + C only copy file directories.
- Fixed issue that prevented exported WMOs with empty groups.
- Fixed issue that prevented some files from being available in remote mode.
- Fixed issue in Blender plugin that slowed down imports significantly.
- Fixed issue in Blender plugin where it would crash on models without materials.
- Fixed issue that prevented duplicate WMOs with different doodad sets from exporting on the same ADT tile.
- Fixed issue where there would be extremely visible lines in terrain textures.
- Fixed issue with ADTs failing to export due to bad/missing doodads and/or WMOs.
- The 'Open Export Directory' link after exporting has been replaced with 'View in Explorer' which opens the directory of the last exported item.

## 0.1.8 (11-01-2020)
- NPC variant textures can now be selected/exported for creature models.
- Game clients are now checked for unknown models/textures (listed as 'unknown_xxx').
- Foliage doodads can now be exported along with map tiles in the map exporter.
- Global map WMOs can now be exported for maps that contain them (such as Stormwind Stockade).
- Regular expressions can now be used for filtering (disabled by default, turn on in settings).
- Maps that contain the same WMO with differing doodad sets will no longer conflict.
- Exported models will now use a shared texture directory, dramatically reducing disk space used (can be disabled in settings).
- WMO doodads are now exported to their own relative directory, reducing overall disk space used.
- ADT doodads/WMOs are now exported to their own relative directory, reducing overall disk space used.
- Added settings option to disable file overwriting. Improves export speed but may cause issues between game versions.
- Added 'Auto Camera' checkbox under model control to disable automatic camera repositioning.
- Added 'Changelog' button to the top-right navigation, which displays this changelog.
- Fixed issue with faces/normals being incorrect on exported ADT meshes.
- Fixed issue that caused WMO exports to error if you switched to another model during export.
- Fixed texture files for exported WMOs incorrectly having alpha channels (transparency).
- Fixed issue that prevented certain models (and thus some map tiles) from exporting.

## 0.1.7 (04-01-2020)
- Users will now be prompted when a new version of the Blender add-on is available.
- Automatic installation of the Blender add-on now supports alpha/beta versions of Blender.
- Listfile source can now be configured to point to local listfiles.
- Added fallback to cached listfile if recent listfile fails to download.
- Fixed an issue that prevented recent local installations from appearing on the source selection screen.
- Fixed holes in exported terrain being slightly offset.
- Fixed terrain material name conflicts in Blender by using a unique name per tile.

## 0.1.6 (03-01-2020)
- Fixed crash when exporting modern ADTs.
- Fixed incorrect ADT WMO Blender import rotations.
- Reduce download/update size by compressing loading animation.

## 0.1.5 (03-01-2020)
- Fixed incorrect WMO-only Blender import doodad rotations.

## 0.1.4 (03-01-2020)
- Fixed issue that prevented encryption keys from properly updating.
- Fixed issue that caused map exporter to freeze on certain clients.

## 0.1.3 (02-01-2020)
- Initial public beta.
