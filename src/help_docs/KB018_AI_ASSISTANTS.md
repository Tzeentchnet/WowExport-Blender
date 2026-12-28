! ai assistant claude mcp server folder directory path project cursor agent automation script llm chat maps textures icons sounds music audio ogg mp3 loudness volume pitch spectrogram silence lufs ambience voice footsteps mounts pets characters race equipment items armor weapons sets random seed units metres front origin town area game engine animations simple materials attachment points bones events triangles polygons file size ground street
# KB018: AI Assistants
AI assistants such as Claude can use WowExport-Blender for you. Describe what you want, for example:

- "Export a murloc with all of its skins as a .blend file."
- "Find the model of the human farm, and export it as GLB without the furniture."
- "Export Archmage Arugal and Fenrus with their animations."
- "Export all mounts and pets from Icecrown Citadel as .blend files."
- "Export Goldshire as a .blend file, with the best looking terrain."
- "Export everything within 200 yards of Gadgetzan to one .blend file."
- "Export a male dwarf who carries Thunderfury."
- "Show me ten random goblins, and export the two that look most like pirates."
- "Export three wolves for my game, in metres and facing -Y."
- "Export the riding horse with only Run and Stand, and call them run and idle."
- "Export the icons of all swords as PNG files."
- "Find a texture for a muddy road that fits Hyjal."
- "Which textures are the streets of Gadgetzan made of?"
- "Export the music of Grizzly Hills."
- "Export every sound that Ragnaros makes."
- "Export the names of all maps to a CSV file."

They can search, look at and export models, creatures, NPCs, characters, mounts, pets, textures and sounds. They can also search and export maps and data tables. If you have the ID of a file, ask for its name, or the other way around.

## Setting It Up
Your assistant needs to support MCP servers on your own computer, which most of them do. Each assistant has to be set up once.

**Claude Desktop, and most others**
1. Click `Copy Configuration` next to `Allow AI Assistants` in the settings of WowExport-Blender.
2. Open the configuration file of your assistant. In Claude, click `Edit Config` under `Developer` in its settings.
3. Paste it into the file. If the file already has `mcpServers`, only add the part with `wowexport-blender` to it.
4. Restart your assistant.

**Claude Code**
Run this in a terminal, with the path of `mcp.exe` on your computer. On Linux and macOS, it is called `mcp`. It is in the folder that WowExport-Blender is installed in, see [KB015](::KB015).

`claude mcp add --scope user wowexport-blender -- "C:\path\to\mcp.exe"`

## Using It
You do not have to open WowExport-Blender. It starts minimized when your assistant needs it, and stays open until you close it.

Your assistant opens the game you used last. If you have not opened one yet, tell it which folder World of Warcraft is in. Only installed games can be opened, not those from the Battle.net CDN.

While your assistant is using WowExport-Blender, a message shows what it is doing and lets you cancel exports. You can use the app yourself in between, but not both at the same time.

## What Assistants Can Do
- Files are only created inside of your `Export Directory`, and in other folders that you add yourself, see below. Files with the same name can be replaced, unless you turned off `Always Overwrite Existing Files`.
- Your settings are not changed. They are used for everything that you do not mention, such as whether to include animations.
- Nothing is sent to anyone by WowExport-Blender, but your assistant sees the results, including pictures and the paths of exported files.
- Other computers and websites can't connect to it.

To turn this off, disable `Allow AI Assistants` in the settings.

## Exporting to Other Folders
Your assistant can export directly to where you need the files, such as the folder of your game. Add this folder under `Export Folders for AI Assistants` in the settings, and tell your assistant to use it. You can add several.

- This includes everything inside of the folder, so add the one for models rather than all of your project if you can.
- Your assistant can't add folders on its own. If you ask for one that is not in the list, it can tell you to add it.
- If a folder in it is a link to another place, add this place as well.
- Everything you do not mention a folder for is still exported to your `Export Directory`.

## Choosing Between Several
Names of files often do not say what something looks like. Your assistant can look at a picture of up to 16 models, skins, creatures, NPCs, characters, mounts, pets, textures or sounds at once, without exporting any. Ask it to compare them, or describe what you are looking for.

- Everything is shown as large as possible, so ask for the size of models if it matters.
- Particles such as smoke and fire are not part of pictures.
- Some models are partly light blue, as the game only decides on their textures when it uses them.
- Sounds are shown with their volume and pitch over time. This is enough to tell a short knock from a long rumble, or speech from music, but not whether something sounds good.
- Your assistant needs an AI model that can see images. Not all of them show you the pictures as well.

## Exporting Mounts and Pets
Your assistant can search for them by name, or by where they come from, such as a boss, vendor or zone. If a mount or pet has several looks, ask for the one you want, or for all of them.

This is the same list as in the `Mounts & Pets` tab, see [KB014](::KB014).

## Creating Characters
Your assistant can create characters like those of players. Choose as much as you want, as everything you leave out is random:

- **Race, sex and appearance**: These are the options of the `Characters` tab, such as hairstyles and tattoos. Many choices, such as faces, only have a number, so describe what you are looking for and let your assistant compare pictures.
- **Class**: Random equipment is something that this class can wear, and a random race is one that can have this class. Death knights and demon hunters also have their own eyes, horns and tattoos.
- **Equipment**: Any armor and weapons of the game, by their name. Ask for a set of armor to get all of its pieces, such as "the Judgment Armor from Blackwing Lair". What you do not choose is a random set of armor with fitting weapons. If you want nothing else, or no helmet, say so.

Each random character has a number, which is also part of the name of its file. Ask for the same number again to get the same character, such as in another format. If you have asked for something else about it, such as its race, this has to be the same as well. Updates of the game can add new choices, so keep the description that your assistant gets along with it, or the file.

Characters that you saved in `My Characters` can be exported by their name, and also with other equipment. If several have the same name, your assistant asks which one you mean. It can't change saved characters or save new ones. See [KB014](::KB014) for how to create them yourself.

## Exporting Textures
Textures such as icons are found by their name, and exported as PNG, WebP or BLP files. BLP is the format of the game, which most other programs can't open.

## Exporting Music and Sounds
Sounds are exported as the original OGG and MP3 files of the game, which most programs can open. Your assistant can find them by words in their file name, or by what the game uses them for:

- **Places**: The music and background sounds of a zone, town, dungeon or building. Many have others by day than by night. Smaller places without their own have those of the zone they are in. If there are several places with the same name, such as Dalaran, your assistant asks which one you mean.
- **Positions on a map**: What plays at a position, and at other places nearby. If you export a part of a map, ask for its music too. With its height, your assistant also finds the room of a building or city that a position is in. Dungeons without terrain are a single building, so ask for the sounds of its model instead.
- **Creatures, mounts and pets**: What they sound like when they attack, get wounded or die, their footsteps on each kind of ground, and what NPCs say when you talk to them.
- **Models**: The sounds of doors, chests and other objects, of all rooms of a building, and of the creatures with this model.
- **Animations**: Which animations play a sound, such as the wing flaps of a gryphon. Together with the times of these events, this is what you need to use them in a game.

A sound often has several files, of which the game plays a random one. Your assistant can look up how long each of them is, whether it repeats, and how loud and how high the game plays it. It can't listen to them, but look at pictures of their volume and pitch. To choose between them yourself, search for their names in the `Audio` tab.

It also knows how loud the files themselves are, and how much silence they start and end with. Ask for this if some sounds of your game are too loud next to others, or if there is a gap when a sound repeats. Loudness is in LUFS, which most audio programs show as well: closer to 0 is louder, and 10 more sounds about twice as loud.

Sounds have the same folders as in the game. You can also choose a folder and a name for each of them, such as `gryphon/wing_flap` for all wing flaps of a gryphon. If several files would have the same name, they are numbered.

Some things have no sounds here, such as what characters say during quests. Ask for words in their file name instead, such as the name of a character. Speech is more than half of all files, so say if you don't want it. A few files are encrypted until the game needs them.

The data of the game also doesn't say which engine some vehicles have, such as goblin trikes. For these, your assistant gets sounds with a similar name, so listen to them before you use them.

## Exporting Maps
Your assistant finds zones, towns and dungeons by name, and exports the map tiles they are on. Each tile is a separate file, which usually takes up to half a minute, or longer in recent maps, and can be more than 100 MB, so ask for a town rather than an entire zone at first.

It can choose everything that you can in the `Maps` tab, see [KB007](::KB007), but only exports maps as `.blend`, GLB, OBJ or raw files. GLB files work in any 3D software, and do not need Blender.

To get a town or another place without the rest of its map tiles, ask for everything around it, up to 500 yards away. This is a single `.blend` or GLB file with the place at its origin, no matter which tiles it is on. Terrain consists of squares of 33 yards, so its edge is not perfectly round, and buildings are always complete.

Before exporting anything, it can look up what is on map tiles or around a place: which textures the ground has and how much of it they cover, how many buildings and objects there are, how high the ground is, and how much of it is below water. Around a place, a small radius such as 5 yards is best to find the texture of a street.

Map tiles are often far away from the origin of the file, as this is where they are in the world. Ask for the origin to be at the tile or at a position in the game instead, which is only possible for `.blend` and GLB files. If you need more tiles later, ask for the same origin, so that they fit.

## Units and Front
Your assistant can export in metres instead of yards, and choose which way models face. If you do not mention this, `Units of Exports` and `Front of Exports` in the settings are used. OBJ, STL and raw files always have those of the game. See [KB014](::KB014) for models, and [KB007](::KB007) for which way is north on maps.

## Models for Games
Your assistant can export models so that a game can use them right away:

- **Only some animations**: Most creatures have many, and characters have hundreds. Ask for those you need, and for new names if your game expects them. The file is much smaller this way.
- **Simple materials**: Each surface has a single texture and UV map, for game engines which do not understand more. Your assistant is told what was left out, and which materials are still see-through or cut out. If you do not mention this, `Simple Materials` in the settings is used. See [KB012](::KB012).
- **Where things go**: It can look up the attachment points of a model and where they are while it stands, such as where the rider of a mount sits, and the names of its bones.
- **When things happen**: It can look up how fast the model moves in each animation, and when its feet touch the ground or an attack hits.

## Size of Exports
For each file it exports, your assistant is told how many triangles, objects and materials it has, how large it is in space, and how much disk space it needs. Ask for this if there is a limit to what you can use, such as in a game.

- The numbers are those of the file. For `.blend` files, they are what Blender shows, where parts of a model are joined and duplicate triangles are removed. Other formats can have a few more for the same model.
- Grass and other small plants on maps are not counted, and collision is listed on its own.
- For maps as OBJ files, only the terrain is counted, along with how many models are placed on it.
- With animations, the size in space is that of the model at the start of standing.

## Common Problems
- **A creature can't be found**: The game only knows some of its creatures by name, as the others are only known to its servers. Ask for its model instead.
- **Another version of the game has to be opened**: Restart WowExport-Blender first.
- **WowExport-Blender does not answer**: Open its window, as it can be waiting for you. If that does not help, restart it.
- **The tools are missing in your assistant**: Check that the path in its configuration is correct, and restart it. The configuration has to be updated if you move the portable version.
