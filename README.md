# Comet Tab Archive

A Chrome extension for saving, organizing, and restoring tab groups from the browser side panel.

## Features

- Save open tab groups as individual saved groups.
- Combine selected open and saved groups into named collections.
- Close selected open groups after adding them to a collection.
- Restore a saved group or restore every group in a collection.
- Automatically save a snapshot when an open tab group is closed.
- Keep saved data in Chrome's local extension storage.

## Install

1. Download or clone this project.
2. Open `chrome://extensions` in Chrome.
3. Turn on **Developer mode**.
4. Select **Load unpacked** and choose this project folder.
5. Select the extension icon to open the side panel.

## Use

Select **New collection**, enter a name, and choose one or more groups. Open groups are taken from the current browser window. Saving the collection closes selected open groups and moves selected saved groups out of the saved-groups list into the collection.

The archive is saved before tabs are closed. Tabs that navigate or move while saving are left open, and the sidebar reports any tabs it could not close. Saving every tab in a window leaves a new tab open so the window stays available.

Use **Edit** on a collection to rename it, remove groups, or add open and saved groups. Use **Open** on a group inside a collection to open just that group while keeping it in the collection. When you close the opened group, its saved tabs are refreshed in the collection. Use **Restore all** to reopen every group and consume the collection entries as they are restored. Use **Restore** on an individual saved group to reopen it. Delete controls remove a saved group or collection from the archive without closing any currently open tabs.

Groups closed outside the collection workflow are automatically added to **Saved groups** when they have tabs to archive.

Opening an already-open collection group focuses its existing copy. Failed restores keep the saved entry and attempt to close tabs created by that attempt; the sidebar reports incomplete cleanup. If **Restore all** stops on an error, successful groups stay open and the remaining entries stay saved. Ungrouping tabs or moving a group between windows does not archive still-open tabs.

## Development

Run `npm test` with Node.js 18 or newer. The regression suite uses a simulated Chrome API to check saving, restoration, concurrent events, storage failures, and session recovery without touching browser tabs.

After changing the extension, reload it from `chrome://extensions` and reopen its side panel. For a browser smoke check, create a group with several tabs, save it to a collection, open it, change a tab, and close the group. Confirm that the collection contains the updated tabs in the correct order. Also check **Restore all** in a second window.

## Permissions

- `tabs`: read tab titles and URLs, create tabs when restoring, and close selected tabs when saving a collection.
- `tabGroups`: read and recreate tab groups.
- `sidePanel`: display the extension interface in Chrome's side panel.
- `storage`: store snapshots and collections locally in the browser.
