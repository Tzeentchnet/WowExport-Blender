# Notes for merging `macfixes`

This branch fixes the app on macOS and makes the map viewer and 3D previews faster. It merges into `main` without conflicts, as of `db0d229c`.

**None of the performance changes are only for Macs.** They are in code that Windows and Linux use as well, but were only tested and measured on a Mac. Please open the map viewer and a 3D preview on Windows before merging.

## Performance

In both places tested, the map viewer was held up by the processor preparing draw calls, not by the graphics card. Chromium translates WebGL to Metal on macOS, and in Suramar City about half the time of its graphics process went into the translation alone. So most of this is about making fewer calls.

| Commit | What it does | Result |
| --- | --- | --- |
| draw water of the map viewer together | One buffer for each kind of water on a map tile, instead of one for each of its squares | Stormwind City: 183 to 293 frames per second, nearly all of it from this commit |
| do not animate objects of the map viewer which never move | Keeps the pose of models without any movement, which are 659 of 732 with bones in view in Suramar City | Suramar City: 69 to 77 frames per second, for all four map viewer commits |
| only set values of shaders which are different | `set_uniform_1i()` remembers the last value | Part of the above |
| drop the depth of finished frames in the map viewer | The graphics card no longer writes it to memory | About 3% less time on the graphics card |
| only draw previews again if something has changed | Compares everything that a frame depends on with the last one | Still model: from about 26% to 8% of a processor core |

These are from an Apple M5 with the limit of 60 frames per second turned off, switching between old and new code in the same scene. Without that, a fast Mac shows no difference in Stormwind City, as it reaches 60 either way.

## What to look at in the review

The commits do not depend on each other, and each can be reverted on its own. Tests still pass then. Update `CHANGELOG.md` in this case, which is also the only file with a conflict when reverting the first one.

- **Previews (`src/js/3D/renderers/FrameState.js`) are the most likely to cause bugs later.** If a renderer starts to use something new that can change after loading, it has to be added to `add_renderer()`, or to `has_frame_changed()` in `model-viewer-gl.js`. Otherwise the preview keeps showing the old picture until something else changes. The same goes for `u_time`, which shaders of previews declare but do not use.
- **Previews need `preserveDrawingBuffer`**, which is already on. Without it, saving a preview could give an empty picture.
- **Values of shaders have to be set with `ShaderProgram`.** Calling `gl.uniform1i()` directly on one of its programs would leave the remembered value wrong. Nothing does this now.
- **Models keep their pose** if no bone has more than one keyframe in the animation that the map viewer plays. Anything that moves bones in another way would have to change `is_pose_fixed()`.

## What was tested

- Map viewer: pictures of old and new code are the same, pixel by pixel, in one view of Stormwind City and three of Suramar City.
- Previews: every frame that was skipped was drawn anyway and compared, without any difference. This was done for creatures, M3 models, a building with its objects, and characters with weapons and armor, while using the camera, animations, geosets, skins, equipment and display settings.
- Saved previews and character thumbnails are the same as before, byte for byte.
- `npm test`: 114 of 115 pass. `nothing is exported outside of the export directory` fails on macOS, and did so before these commits, because it expects paths of Windows.

**Not tested:** Windows and Linux, Macs with Intel processors, models of old versions of the game (`legacy` tabs), and the `Full` texture mode of the map viewer. The last one was opened, but too few of its textures loaded to say anything about it.

## Tried, but not included

- **Hiding objects smaller than about 16 pixels** gave about 16% more frames in Suramar City, on top of the above. It changes the picture, and objects could appear suddenly while flying.
- **Shaders without `discard`** for solid surfaces made no difference.
- **Merging parts of buildings by material** would only save about 10% of their draw calls.
- **Turning `preserveDrawingBuffer` off** saved 0.2 ms for each frame of a preview, and conflicts with only drawing them after a change.

## Earlier commits on this branch

These are not in `main` yet either:

- fix installing over an existing copy on macOS
- fix updates and details of the app on macOS
- stop drawing previews which are not visible
- use the Cmd key like Ctrl on macOS
- save textures once for each export, and PNG files faster
- correct what is needed to build the app
- build native add-ons without node-gyp on macOS and Linux
- allow building with Rust from Homebrew
- update lockfiles to match the packages in use

One of them matters for the release: updates for macOS have a new name, so copies of 0.3.4 and older do not find the next version. Mac users have to download and install it once, which is also in the changelog.

This file is only for the merge, and can be deleted afterwards.
