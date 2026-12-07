# Playlist Sorter (TidaLuna plugin)

A [TidaLuna](https://github.com/Inrixia/TidaLuna) plugin to reorder TIDAL playlists without fighting with drag and drop in TIDAL itself.

## Install
In TIDAL: Luna Settings > Plugin Store, paste one of these into the URL field and install:
- Plugin only: `https://github.com/Rykers81/tidaluna-playlist-sorter/releases/download/latest/playlist-sorter`
- As a store (shows future updates): `https://github.com/Rykers81/tidaluna-playlist-sorter/releases/download/latest/store.json`

## Develop locally
1. Double-click `start-server.cmd`. It serves `dist/` on http://127.0.0.1:3000.
2. Luna Settings > Plugin Store shows a "[DEV]" store, install the plugin from there.
3. To release: bump `version` in `dist/playlist-sorter.json`, run `node build-release.mjs`, then upload `release/*` to the `latest` release (`gh release upload latest release/* --clobber`).

## Use
- Right-click one of your playlists > **Sort playlist…**, or click the **⇅ Sort playlist** button on a playlist page.
- **Sort** the whole playlist by artist, title, album, release date, date added, duration or popularity. You can also **Shuffle** or **Reverse** it. If 2 or more tracks are selected, these act on the selected tracks only, in the positions they already hold.
- **Move tracks:** select them (click, Shift+click, Ctrl+click, or type in "Find & select" and press Enter). Then use Top / Up / Down / Bottom / Move to #, or drag them in the list.
- **Keys:** Alt+↑/↓ moves the selection, Alt+Home/End sends it to the top/bottom, Ctrl+A selects all, Ctrl+Z undoes, Esc closes.
- Nothing changes in TIDAL until you press **Save to TIDAL**. The plugin moves only the tracks it has to, then checks the result against TIDAL. "Date added" is kept, because tracks are moved, not removed and re-added.
- If TIDAL's own playlist view is sorted by a column, switch it back to the custom/default order to see the saved order.

## Files
- `dist/playlist-sorter.mjs`: the plugin, plain JavaScript (no build step).
- `dist/playlist-sorter.json`: the manifest. The server adds a `hash` of the code to it, so Luna notices changes.
- `serve.mjs`: a tiny local server for development.
- `build-release.mjs`: writes `release/` with the files for the GitHub release.
