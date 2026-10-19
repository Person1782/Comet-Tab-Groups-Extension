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

Requires Chrome 114 or newer, or a Chromium-based browser that implements the tab-group, session-storage, and side-panel APIs.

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

If tabs created by a failed restore have been moved, ungrouped, or navigated, cleanup leaves those tabs open. Unsupported addresses, including external application links and temporary `blob:` addresses, are rejected before a collection save closes its selected tabs.

## Development

Run `npm test` with Node.js 18 or newer. The dependency-free regression suite uses a simulated Chrome API and a small DOM harness for the shipped sidebar. It checks saving, restoration, concurrent events, storage failures, session recovery, worker startup, unavailable APIs, connection retries, stale UI replies, and collection-dialog recovery without touching browser tabs. Browser API failures and storage quota errors are injected; native layout, real worker termination, and browser-process crashes require browser testing.

After changing the extension, reload it from `chrome://extensions` and reopen its side panel. For a browser smoke check, create a group with several tabs, save it to a collection, open it, change a tab, and close the group. Confirm that the collection contains the updated tabs in the correct order. Also check **Restore all** in a second window.

## Connection and recovery

If the sidebar reports that the background service is unavailable (including “Receiving end does not exist”), use **Refresh**. Reads retry brief connection failures automatically. If the error persists, open `chrome://extensions` (`comet://extensions` in Comet), reload **Comet Tab Archive**, then close and reopen the sidebar. An old sidebar can lose its extension connection after an update or reload.

A failed read replaces the initial loading message with recovery instructions and preserves any archive already displayed. **Refresh groups** in a collection dialog reloads available groups while keeping the name and selections that still exist. Actions that change the archive are not automatically retried after a lost response, because the action might already have completed.

If automatic archiving cannot initialize, valid saved entries remain readable and deletable so storage space can be freed. A warning remains until tracking can resume. Invalid tracking data is preserved and reported rather than silently overwritten. Do not uninstall the extension to fix a connection issue: uninstalling removes its local archive.

## Permissions

- `tabs`: read tab titles and URLs, create tabs when restoring, and close selected tabs when saving a collection.
- `tabGroups`: read and recreate tab groups.
- `sidePanel`: display the extension interface in Chrome's side panel.
- `storage`: store snapshots and collections locally in the browser.
