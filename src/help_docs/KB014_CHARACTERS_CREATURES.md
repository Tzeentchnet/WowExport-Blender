! characters creatures npc models animations geosets equipment armor weapons gltf obj stl attachments pose
# KB014: Exporting Characters and Creatures
Characters are created in the `Characters` tab, and NPCs and monsters are in the `Creatures` tab. The `Models` tab has all models in the game, which includes both, but without their equipment.

## Getting a Character
In the `Characters` tab, choose a race and customize it yourself, or use the buttons at the bottom to import one:

- **Battle.net**: Enter the region, realm and name of a character.
- **Wowhead**: Paste a link from the Wowhead dressing room.
- **WoW Model Viewer**: Open a saved character file.

Click on an equipment slot to choose an item, or on `Random Equipment` to fill all of them. `Randomize Customization` does the same for the appearance.

To keep a character for later, save it with the buttons at the bottom. Saved characters are listed in `My Characters`.

## Choosing a Format
- **glTF / GLB**: Includes the skeleton and animations. GLB is a single file, while glTF has separate files.
- **Blend**: The same, as a finished Blender file. See [KB013](::KB013).
- **OBJ**: Without a skeleton, but you can choose the pose. Works in almost any 3D software.
- **STL**: Only the shape, without textures. This is the format for 3D printing.
- **PNG (3D Preview)**: An image of the preview.

## Animations and Poses
In the `Characters` tab, these options are in `Settings` at the bottom-right. In the other tabs, they are in the sidebar.

For glTF, GLB and Blend, enable `Export animations`. All animations of the model are exported, so this can take a while and results in large files.

For OBJ and STL, choose an animation in the preview and pause it at the frame you want. Then enable `Apply pose` and export. If it is disabled, the model is exported in its default pose, usually with its arms spread.

## Attachment Points
`Export attachment points` adds the points where the game attaches weapons, armor and effects. In Blender these become empties, which you can parent your own objects to. They follow the animations of the model, as shown by the orange dots below.

![attachment points](res/KB014_attachments.webp)

## Geosets
The parts of a model that can be switched on and off are called geosets, such as hairstyles, beards, gloves and capes. Only the enabled ones are exported.

Type in the box above the list to filter it. With a filter, enabling or disabling everything only affects what is shown. Drag the bottom corner of the list to make it larger.

![geosets](res/KB014_geosets.webp)

- For characters, use `Custom Geoset Control` to change them by hand.
- `Split Geosets` exports each geoset to its own `.obj` file.
- `Separate Geosets` in the import dialog of the Blender extension keeps them as separate objects instead.

## Collision
Enable `Export Model Collision` in the settings to also export the simplified shape that the game uses for collision. This is mostly useful for buildings.

![collision](res/KB014_collision.webp)
