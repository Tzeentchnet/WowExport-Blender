! characters creatures npc mounts pets looks models animations size scale cameras portrait particles geosets equipment armor weapons empty expert gltf obj stl attachments pose units metres yards front direction simple materials game engine
# KB014: Exporting Characters and Creatures
Characters are created in the `Characters` tab, and NPCs and monsters are in the `Creatures` tab. What players can collect is in the `Mounts & Pets` tab. The `Models` tab has all models in the game, which includes both, but without their equipment.

## Getting a Character
In the `Characters` tab, choose a race and customize it yourself, or use the buttons at the bottom to import one:

- **Battle.net**: Enter the region, realm and name of a character.
- **Wowhead**: Paste a link from the Wowhead dressing room.
- **WoW Model Viewer**: Open a saved character file.

Click on an equipment slot to choose an item, or on `Random Equipment` to fill all of them. `Randomize Customization` does the same for the appearance.

To keep a character for later, save it with the buttons at the bottom. Saved characters are listed in `My Characters`.

Many faces have their own shape, such as another nose or jaw. This is part of the model in all formats, and not a shape key in Blender.

AI assistants can also create characters for you, or export those that you saved. See [KB018](::KB018).

## Finding Creatures
Search for the name or ID of a creature in the `Creatures` tab. The game files do not have the names of all creatures, especially in Classic. See [KB016](::KB016) if one is missing.

## Finding Mounts and Pets
Choose `Mounts` or `Pets` at the top of the sidebar of the `Mounts & Pets` tab. The filters below only show what comes from certain sources, such as vendors, or is of a certain type or family. Click on the name of a group to switch all of it on or off.

The preview shows where a mount or pet comes from. If it has several looks, choose one from `Looks`, which is then used for exporting it. The others that are selected are exported with their usual look.

## Choosing a Format
- **glTF / GLB**: Includes the skeleton and animations. GLB is a single file, while glTF has separate files.
- **Blend**: The same, as a finished Blender file. See [KB013](::KB013).
- **OBJ**: Without a skeleton, but you can choose the pose. Works in almost any 3D software.
- **STL**: Only the shape, without textures. This is the format for 3D printing.
- **PNG (3D Preview)**: An image of the preview.

## Animations and Poses
In the `Characters` tab, these options are in `Settings` at the bottom-right. In the other tabs, they are in the sidebar.

For glTF, GLB and Blend, enable `Export animations`. All animations of the model are exported, so this can take a while and results in large files. Those in which nothing moves are left out of glTF and GLB files, unless you enable `Expert Mode` and `Export Empty Animations` in the settings.

Most armor and weapons do not move on their own, so they have no animations if you export them from the `Items` or `Models` tab. To have them move, export the character or creature which wears them. They then follow all of its animations.

For OBJ and STL, choose an animation in the preview and pause it at the frame you want. Then enable `Apply pose` and export. If it is disabled, the model is exported in its default pose, usually with its arms spread.

## Attachment Points
`Export attachment points` adds the points where the game attaches weapons, armor and effects. In Blender these become empties, which you can parent your own objects to. They follow the animations of the model, as shown by the orange dots below.

![attachment points](res/KB014_attachments.webp)

## Size, Cameras and Particles
These options are next to `Export attachment points`, and are for glTF, GLB and Blend:

- `Export creature size`: Many creatures are larger or smaller in the game than their model is. Enable this to export them with that size. This is only in the `Creatures` and `Mounts & Pets` tabs.
- `Export cameras`: Adds the cameras which the game uses for the portrait and the character window. They work in any software that supports cameras in glTF files.
- `Export particle emitters`: Adds the position and settings of particle effects, for recreating them in Blender. See [KB012](::KB012).

## Units and Front
The game is in yards, and its models face +X in Blender. Blender and most game engines use metres, and models for them usually face -Y. To not have to scale and turn everything yourself, change `Units of Exports` and `Front of Exports` in the settings.

They apply to all glTF, GLB and Blend files of models, including their animations, attachment points, cameras and particle emitters. OBJ and STL files stay as they are. -Y in Blender is +Z in glTF files, which is what the format has as the front.

## Simple Materials
Many surfaces have reflections, glows or several textures, which most software can't show. Some game engines do not accept models with several UV maps or vertex colors at all. Enable `Simple Materials` in the settings to give each surface a single texture and UV map in glTF, GLB and Blend files, and to leave out everything else. See [KB012](::KB012) for what this includes.

Without it, these files have everything that the Blender extension needs to look like the game.

## Geosets
The parts of a model that can be switched on and off are called geosets, such as hairstyles, beards, gloves and capes. Only the enabled ones are exported.

Type in the box above the list to filter it. With a filter, enabling or disabling everything only affects what is shown. Drag the bottom corner of the list to make it larger.

![geosets](res/KB014_geosets.webp)

- For characters, use `Custom Geoset Control` to change them by hand. Your changes are saved along with a character. They stay when you choose other equipment or customizations, except for the parts that these change themselves. `Reset` undoes your changes.
- `Split Geosets` exports each geoset to its own `.obj` file.
- `Separate Geosets` in the import dialog of the Blender extension keeps them as separate objects instead.

## Collision
Enable `Export Model Collision` in the settings to also export the simplified shape that the game uses for collision. This is mostly useful for buildings.

![collision](res/KB014_collision.webp)
