! blender extension import animations events sky skies time day night glow emission windows night light dark rooms interior vertex colors billboards flares cameras particles foliage geosets collision materials units metres front origin custom properties scripts file id simple game engine unity unreal godot bevy uv
# KB012: Importing into Blender
This article is about our extension for Blender 5.0 and newer. If you do not have it yet, see [KB011](::KB011).

## Importing
There are several ways to import `.obj`, `.gltf` and `.glb` files:

- Drag the files into Blender.
- Choose `File > Import > wow.export` in Blender. You can select several files.
- Press `N` in the 3D viewport to open the sidebar, then use the `wow.export` tab. `Import Last Export` imports everything from your most recent export, without having to find the files.

For map tiles, import the `.obj` file which starts with `adt_`. Models, liquids and foliage are added to it automatically, as long as the files are still in the folder they were exported to. Import neighbouring tiles together, so that buildings on their borders are only placed once.

Map tiles exported as GLB have everything in them, and look the same with or without the extension.

Files exported as `.blend` can be opened in Blender like any other, and do not need the extension.

## Which Format to Export
- **glTF / GLB**: Best for creatures, characters and anything else that moves, as these include the skeleton and animations. Blender can also import them without the extension, but then has no reflections, so that glass looks grey.
- **OBJ**: Best for buildings and maps, or if you do not need a skeleton.

## Import Options
The import dialog has these sections. The most useful options are:

**Model**
- `Animations`: Turns every exported animation into an Action.
- `Animation Events`: Marks footsteps, attack hits and other events in each Action, see below.
- `Attachment Points`: Adds empties for placing weapons, armor and effects.
- `Billboards`: Has flares, beams and similar parts always face the camera, see below.
- `Particle Emitters`: Adds empties with the settings of particle effects, if they were exported. See below.
- `Cameras`: Adds the cameras of the game, if they were exported.
- `Collision`: Adds the collision as a wireframe that is not rendered, if it was exported. For map tiles, it is in a collection which is hidden at first.
- `Separate Geosets`: Creates one object for each part of the model, such as hairstyles and gloves.

**Materials**
- `Pack Into .blend`: Stores textures inside your `.blend` file. Otherwise, do not move or delete the exported images.
- `Emissive Blend Modes`: Makes glowing surfaces emit light. Disable this if you are going to export to other software.
- `Vertex Colors`: Lights rooms like in the game, and adds the shading of terrain. See below.
- `Simple Materials`: Only uses what other software understands, see below.

**Maps and WMOs**
- `WMOs`, `Doodads`, `Game Objects`, `Liquids` and `Foliage`: Choose what is placed on map tiles.
- `Blend Terrain Layers`: Recreates the terrain of the game if you exported it with `Alpha Maps`, see [KB007](::KB007).

## Playing Animations
Select the model, and open the `wow.export` tab in the sidebar. Click on the name of the current animation to choose another one, then press `Space` to play it.

If there are no animations, make sure that `Export animations` was enabled when you exported the model.

## Animation Events
The game uses events for what happens during an animation, such as footsteps, weapon swings and the moment an attack hits. These are pose markers in Blender, which help with timing sounds and effects.

To see them, open the `Dope Sheet`, set its mode to `Action Editor` and enable `Marker > Show Pose Markers`. This is already enabled in files exported as `.blend`. Events at the same time share a marker.

For use in scripts, each Action also has these custom properties:

- `wow_events`: Every event with its ID, name, time in seconds, data and bone. The data depends on the event, for example the ID of a sound.
- `wow_move_speed`: How far the model moves per second, in Blender units. Use this to prevent feet from sliding.
- `wow_blend_in` and `wow_blend_out`: How long the game blends with other animations, in seconds.

## Opacity and Tint
Many models have surfaces which fade or change color during animations, such as effects that are only visible during an attack. These are part of the Actions, so they follow the animation you choose.

The values are custom properties of the armature, named `wow_opacity_` and `wow_tint_` with a number. Materials read them with drivers. To show a surface which is hidden, mute the curve of its property in the `Graph Editor` and set the value yourself.

This only works in Blender, as other software ignores these values in glTF files.

## Skies
The skies of the game are models in `environments/stars`, which you can find in the `Models` tab. Many of them are a whole day in a single animation, which starts at midnight. Clouds, stars and colors change from night to dawn, day and dusk.

Enable `Export animations` when you export the sky, and choose the time of day by going to another frame. Noon is in the middle of the animation.

If you exported a sky with version 0.3.2 or older, export it again, as it only had the clouds of one time of day.

## Glows
Glowing surfaces emit light in Blender, like magic crystals and lava. glTF files have no equivalent for most of them, so the extension uses additional data in the exported files. If you exported a building, model or character with an older version, export it again to get its glows.

Some buildings have windows which are only lit at night, and these are lit by default. To turn them off, open the `Shader Editor`, select the `WoW Night Glow` group in the material of a window and press `Tab`. Setting its value to 0 affects every window in the file.

For OBJ files, glows require the metadata of models and WMOs, which is enabled by default in the settings. WMOs with their groups exported to separate files do not have glows.

Blender does not add a halo around bright surfaces by itself. Use the `Glare` node in the `Compositor` for this.

## Light of Buildings
The game stores the light of rooms in the buildings themselves. The extension uses this, so that you can see the inside of a building without adding any lights. It is in addition to your own lights.

To change its strength, open the `Shader Editor`, select the `WoW Baked Light` group in the material of a building and press `Tab`. This affects every building in the file, and a value of 0 leaves only your own lights.

Terrain has a similar shading, which is only its color. This needs the terrain to be exported with `Alpha Maps`, as other qualities have it as part of their textures.

For OBJ files, the light requires the metadata of WMOs, which is enabled by default in the settings. WMOs with their groups exported to separate files do not have it. If you exported a building with an older version, export it again to get its light.

## Billboards
Flares, beams and similar parts of models are flat, and always face you in the game. In Blender, they face the active camera of the scene. To see this while you work, look through the camera with `Numpad 0`. Without a camera, they face the front of the model.

This is for glTF, GLB and `.blend` files. Models placed in buildings and on map tiles do not have it.

To pose one of them yourself, select its bone in `Pose Mode` and disable the `Billboard` constraint in the `Bone Constraints` tab.

## Particle Emitters
Particle effects such as fire and smoke are not recreated, but you can use the exported emitters to make your own. Every emitter is an empty which follows the animations, and is in the `Particle Emitters` collection. It emits along its Z axis.

The settings are in the `Custom Properties` of the empty. The most useful are:

- `wow_texture`: The image of the particles. `wow_texture_rows` and `wow_texture_columns` are for images with several frames.
- `wow_rate`, `wow_lifespan` and `wow_speed`: How many particles there are per second, how long they last in seconds, and how fast they move.
- `wow_area_length` and `wow_area_width`: The size of the area that they appear in.
- `wow_colors`, `wow_opacity` and `wow_sizes`: How particles change over their lifetime, where a time of 0 is the start and 1 is the end. These are for use in scripts.
- `wow_active_in_stand`: Whether the effect is visible while standing. The others are for attacks, spells and similar.

Settings which change during animations have the value from the start of the `Stand` animation. Some creatures have effects with other colors in the game, which are not included.

## Units, Front and Origin
Files exported with other `Units of Exports` or another `Front of Exports` than those of the game are imported as they are, so nothing has to be scaled or turned. To let you tell them apart, the main object of these files has them in its `Custom Properties`:

- `wow_units` and `wow_front`: What was chosen in the settings. Without these, it is in yards and faces +X.
- `wow_origin`: For map tiles, the position in the game which is at the origin of the file. Without this, everything is where it is on the map.

OBJ files are always in yards and face +X. See [KB014](::KB014) for models, and [KB007](::KB007) for the direction of maps.

## Which File an Object Is
Objects on map tiles and in buildings have these `Custom Properties`, for use in scripts which find or replace them:

- `wow_file` and `wow_file_data_id`: The file of the game, such as `world/wmo/azeroth/buildings/goldshireinn/goldshireinn.wmo`, and its ID.
- `wow_placement_id`: For buildings and doodads on map tiles, a number which only this one has on the entire map.
- `wow_game_object_id`: For game objects, their ID in the `GameObjects` table.

Export files of version 0.3.3 or older again to get all of them.

## Using Models in Other Software
The materials in Blender look like the game, but game engines and most other software only understand simple ones. Enable `Simple Materials` when you import a model, or in the settings of WowExport-Blender for `.blend` files. Each surface then has:

- A single texture and UV map, and no vertex colors.
- The color and opacity that it has while standing.
- No reflections, moving textures or glows. Surfaces which are nothing but an effect are left out, and so are those which are only visible in some animations.

Walls and rocks which blend several textures have the one that covers most of each triangle. The ground of maps needs to be exported with baked or minimap textures, as `Alpha Maps` blend them in the material. Map tiles exported as GLB always have simple materials.

## Changing the Foliage
Select the terrain or one of its plants, and open the `wow.export` tab in the sidebar.

- `Density`: How many plants there are.
- `Viewport Amount`: How many of them are shown while you work. Lower this if Blender is slow, it does not affect renders.

## Something Is Missing
See [KB008](::KB008) for map tiles without models. If the extension shows a warning that items were skipped, the files it lists were not found or could not be read. Export them again to the same folder and import once more.
