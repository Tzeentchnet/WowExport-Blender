! blender extension import animations foliage geosets collision materials
# KB012: Importing into Blender
This article is about our extension for Blender 5.0 and newer. If you do not have it yet, see [KB011](::KB011).

## Importing
There are several ways to import `.obj`, `.gltf` and `.glb` files:

- Drag the files into Blender.
- Choose `File > Import > wow.export` in Blender. You can select several files.
- Press `N` in the 3D viewport to open the sidebar, then use the `wow.export` tab. `Import Last Export` imports everything from your most recent export, without having to find the files.

For map tiles, import the `.obj` file which starts with `adt_`. Models, liquids and foliage are added to it automatically, as long as the files are still in the folder they were exported to. Import neighbouring tiles together, so that buildings on their borders are only placed once.

Files exported as `.blend` can be opened in Blender like any other, and do not need the extension.

## Which Format to Export
- **glTF / GLB**: Best for creatures, characters and anything else that moves, as these include the skeleton and animations.
- **OBJ**: Best for buildings and maps, or if you do not need a skeleton.

## Import Options
The import dialog has these sections. The most useful options are:

**Model**
- `Animations`: Turns every exported animation into an Action.
- `Attachment Points`: Adds empties for placing weapons, armor and effects.
- `Collision`: Adds the collision as a wireframe that is not rendered, if it was exported.
- `Separate Geosets`: Creates one object for each part of the model, such as hairstyles and gloves.

**Materials**
- `Pack Into .blend`: Stores textures inside your `.blend` file. Otherwise, do not move or delete the exported images.
- `Emissive Blend Modes`: Makes glowing surfaces emit light. Disable this if you are going to export to other software.

**Maps and WMOs**
- `WMOs`, `Doodads`, `Game Objects`, `Liquids` and `Foliage`: Choose what is placed on map tiles.
- `Blend Terrain Layers`: Recreates the terrain of the game if you exported it with `Alpha Maps`, see [KB007](::KB007).

## Playing Animations
Select the model, and open the `wow.export` tab in the sidebar. Click on the name of the current animation to choose another one, then press `Space` to play it.

If there are no animations, make sure that `Export animations` was enabled when you exported the model.

## Changing the Foliage
Select the terrain or one of its plants, and open the `wow.export` tab in the sidebar.

- `Density`: How many plants there are.
- `Viewport Amount`: How many of them are shown while you work. Lower this if Blender is slow, it does not affect renders.

## Something Is Missing
See [KB008](::KB008) for map tiles without models. If the extension shows a warning that items were skipped, the files it lists were not found or could not be read. Export them again to the same folder and import once more.
