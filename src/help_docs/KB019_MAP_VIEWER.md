! map viewer 3d world camera fly time day night sky light fog minimap terrain blurry water find model slow
# KB019: Map Viewer
The map viewer shows the maps of the game in 3D. Use it to look around before you export anything, or to find out which model something is.

Choose a map in the `Maps` tab, and click `Open in Map Viewer (3D)`. If you selected tiles, it starts above the last one.

![map viewer](res/KB019_map_viewer.webp)

## Moving Around
- Drag with the mouse to look around.
- Use `W`, `A`, `S` and `D` to fly, `Q` to go up and `E` to go down.
- Hold `Shift` to fly faster, or `Alt` to fly slower. Press `[` and `]` to change the normal speed.
- Scroll to move in the direction you are looking.
- Click on the minimap to go to that place.
- Press `Alt + Z` to hide everything except for the map, and `Esc` to go back.

## Time of Day
Open `Rendering` at the side, and drag `Time of Day`. This changes the light, the color of the water and the sky, which has different clouds, stars and colors at night. Some skies always look the same, as they do in the game.

Each zone has its own light and sky. `Enable Fog` adds the fog of the zone, which is not shown at first.

## Detailed Ground
The ground is shown with low detail at first. Open `Terrain`, and set `Texture Mode` to `Full` to see it like in the game. `Tex LoD (chunks)` is how far from you the ground has all of its detail.

## Finding a Model
Click on a building or object to select it. Its name and ID are shown at the top, and `Go to Model` opens it in the `Models` tab, where you can export it.

Below this is where the object is, with the same coordinates as in the game: X is north, Y is west and Z is up. Rotations are in degrees around these axes, and the orientation is the one around Z in radians. The size is in yards.

This needs `Allow Model Selection` and `Show Technical Stats`, which are both in `Interface`.

## If It Is Slow
Lower `M2 Render Distance`, which is for trees, rocks and other objects, and `WMO Render Distance`, which is for buildings. Both are in `Rendering`.

## What Is Not Shown
Particle effects such as smoke, grass and other foliage, creatures, and game objects such as signposts are not part of the map viewer. Foliage and game objects can be exported, see [KB007](::KB007) for exporting maps.
