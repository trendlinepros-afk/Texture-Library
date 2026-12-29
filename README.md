# Texture Library

A Windows desktop app for browsing and organising textures, HDRIs and 3D models that live on a network share (or a local drive). Every computer on the network points at the same two folders and sees the same library.

**[Download for Windows](https://github.com/trendlinepros-afk/Texture-Library/releases/latest/download/Texture-Library-Setup.exe)**. The installer is not code signed, so Windows SmartScreen may show a warning: choose *More info*, then *Run anyway*.

## Using it

- **First start:** choose the texture share and the 3D model share. More folders can be added in Settings.
- **Everything is physical.** Creating, renaming, moving or deleting in the app does the same to the files on the share.
- **Moving:** drag an asset onto a folder, or right-click and choose *Move to*. Dragging an asset out of the window drops its files into your 3D software.
- **Adding:** drop files or folders on the window, or use *Add*. *New texture* names the files by map type for you.
- **Deleting** goes to a Trash on the share, from which anyone can restore. Emptying it is permanent.
- **Notes and tags** are shared with everyone.
- **Scanning** happens at start, every hour while the app is open, and with *Refresh*.
- **Theme:** light, dark or same as system, in Settings.
- **Updates** are checked at every start and with *Check for Update*.

### Formats

| | Shown with a preview | Listed without one |
|---|---|---|
| Textures | PNG, JPG, TIFF, TGA, BMP, WebP, GIF, AVIF, SVG, PSD, PSB, EXR, HDR, DDS, KTX2 | JP2, JXL, HEIC, SBSAR, SBS, TX and others |
| Models | FBX, OBJ, glTF, GLB, STL, PLY, DAE, 3DS, 3MF, USD; BLEND shows the preview saved in the file | MAX, MA, MB, C4D, SKP, ABC, STEP and others |

An asset "without a preview" uses any image named `preview`, `thumb` or `render` next to it.

## Connecting Claude (MCP)

Settings, *Claude (MCP)*:

- **Claude Desktop:** press *Connect Claude Desktop*, then quit and reopen Claude. Claude opens the app by itself if it isn't running.
- **Claude Code:** press *Copy Claude Code command* and run it in a terminal.

Claude can search, look at thumbnails and maps, create and rename folders, move, rename, tag, annotate, import, export and delete (to the Trash). The server only listens on this computer and needs a token.

## Where data is kept

- On the share, in a `.texturelibrary` folder inside each library: notes, tags, thumbnails and the Trash. Don't delete it.
- On each computer, in `%APPDATA%\Texture Library`: settings and a cache.

Notes are matched to files again if you move them in Explorer, as long as the files themselves are unchanged.

## Development

```
npm install
npm start           # build and run
npm test            # file handling and name recognition
npm run smoke       # drives the whole app with generated sample files
npm run dist        # Windows installer
```

Pushing to `main` builds, tests and publishes a new release; installed apps pick it up.
