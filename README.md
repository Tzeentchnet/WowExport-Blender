<p align="center"><img width="150" src="src/images/logo.png"></p>

# wow.export: Blender modernization

This is an unofficial fork of **[Kruithne/wow.export](https://github.com/Kruithne/wow.export)**, the export toolkit for World of Warcraft. It modernizes how wow.export works with Blender: a new extension for Blender 5.0+, direct export to `.blend`, and fixes to the exports Blender relies on.

For everything else, including official downloads, the full feature list and the roadmap, go to the [original project](https://github.com/Kruithne/wow.export).

> [!NOTE]
> The Blender work is on the [`feature/export-blend`](https://github.com/Tzeentchnet/WowExport-Blender/tree/feature/export-blend) branch. The `main` branch follows upstream and does not include it. There are no prebuilt downloads of this fork yet.

## What this fork adds

### Blender 5.0+ extension
- Imports OBJ, glTF/GLB and complete map tiles, from the import menu or by dropping files into Blender.
- Recreates materials from the original shaders, including texture animations and terrain blending.
- Scatters grass, flowers and pebbles over map tiles using the game's own placement data. Density and the amount shown in the viewport can be changed at any time from the sidebar.
- Imports water, lava and slime, both on map tiles and inside buildings and dungeons ([#488](https://github.com/Kruithne/wow.export/issues/488)).
- Turns exported animations into Blender Actions.
- Uses features of Blender 5.2 where available, such as texture animations without keyframes.
- Can be installed from the Blender screen in wow.export.

The original add-on is still included for older versions of Blender.

### Export to .blend
Models, creatures, decor, characters and maps can be exported straight to `.blend` files with their textures packed inside. This needs Blender 5.0 or newer installed, which wow.export runs in the background.

### Faster map imports
Nine map tiles around Stormwind (about 16,800 objects) import in under 40 seconds, compared with about 13 minutes using the original add-on. This was measured in Blender 5.2.2 on a Ryzen 7 9800X3D; your times will vary.

### Character and NPC fixes
- Weapons, helmets and shoulders are placed correctly in glTF and posed OBJ character exports, and keep the right size during glTF animations ([#437](https://github.com/Kruithne/wow.export/issues/437)).
- Nightborne and other allied races use their own animations in glTF exports instead of those of the race they are based on.
- NPCs export with their helmets, shoulders and weapons, and no longer end up with each other's skin when exported together.
- Cloaks have their textures, and customization choices show the right parts of the model, such as the ears of orcs.

### Long geoset lists
- Lists of geosets, WMO groups and equipment can be filtered and resized. With a filter, enabling or disabling only affects what is shown ([#264](https://github.com/Kruithne/wow.export/issues/264)).
- **Split Geosets** exports each geoset of a model to its own OBJ file.
- **Separate Geosets** in the Blender extension keeps geosets as separate objects when importing OBJ files too.

<img src="docs/geosets.png" width="329" alt="Geoset list filtered to hair, with buttons to enable or disable what is shown">

### Other export fixes
- glTF exports include transparency and double-sided materials, so leaves, hair and cloth look right in any program that supports glTF ([#409](https://github.com/Kruithne/wow.export/issues/409)). Glowing surfaces are exported as transparent, as glTF has no equivalent.
- glTF exports can include attachment points, which become empties in Blender for placing weapons, armor and effects ([#223](https://github.com/Kruithne/wow.export/issues/223)).
- WMOs can be exported with their collision, which is imported into Blender as a wireframe. This uses the **Export Model Collision** setting ([#227](https://github.com/Kruithne/wow.export/issues/227)).
- glTF animations work when exporting without the bone prefix.
- Cancelling an export no longer causes missing textures or doodads in the next one.
- Textures no longer turn black in the original add-on on newer Blender versions ([#594](https://github.com/Kruithne/wow.export/pull/594) by Wobblucy).
- Large buildings export without decoding the same textures repeatedly ([#591](https://github.com/Kruithne/wow.export/pull/591) by Wobblucy).

## Trying it out

Build the `feature/export-blend` branch from source:

```
git clone -b feature/export-blend https://github.com/Tzeentchnet/WowExport-Blender.git
cd WowExport-Blender
```

Then follow the build steps in [CONTRIBUTING.md](CONTRIBUTING.md#building-developers-only), skipping the clone and starting from `bun install`. In the finished app, choose **Install Blender Add-on** from the top-right menu.

For plants to show up in Blender, export map tiles with this version and **Export Foliage** turned on. They are not supported yet on terrain with more than four texture layers, which is new in Midnight.

So far this has been tested on Windows with Blender 5.2 and 5.3.

## Credits

wow.export is created and maintained by [Kruithne](https://github.com/Kruithne) and its [contributors](https://github.com/Kruithne/wow.export/graphs/contributors). Please report problems that are not related to the Blender changes [upstream](https://github.com/Kruithne/wow.export/issues).
