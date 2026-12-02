# Comet Tab Archive

A Chrome extension for saving, organizing, and restoring tab groups from the browser side panel.

## Features

- Save open tab groups as individual saved groups.
- Combine selected open and saved groups into named collections.
- Close selected open groups after adding them to a collection.
- Restore a saved group or restore every group in a collection.
- Automatically save a snapshot when an open tab group is closed.
- Continuously save open-group changes, with periodic recovery for missed events.
- Combine duplicate and near-duplicate saved groups while keeping their differing tabs.
- Keep saved data in Chrome's local extension storage.
- Neutral Comet-style interface with matching light and dark themes, consistent rounded corners, and reduced-motion support.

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

The sidebar follows your browser's light or dark appearance. Version 2.5 adds a neutral palette, consistent 12px corners, and smooth transitions. Background archive updates keep expanded groups and keyboard focus in place. Animations respect the system's reduced-motion preference.

Open groups are automatically snapshotted as tabs change; you do not need to save manually before a normal browser or computer restart. Collection groups also refresh their saved contents while open. Recovery runs when the background worker starts and on a repeating one-minute browser alarm. The browser may delay alarms during sleep or heavy load. A storage failure keeps existing saved data and is reported when the sidebar next reads the archive; later browser activity or the recovery alarm retries saving.

The archive lives in the same browser profile on this computer. It survives browser restarts, computer restarts, and extension reloads. It does not sync to another computer or browser profile. Uninstalling the extension removes its archive. Recovery can only recover writes the browser completed; a power failure before a write finishes can lose the latest edit. See Chrome's [storage documentation](https://developer.chrome.com/docs/extensions/reference/api/storage) and [alarm behavior](https://developer.chrome.com/docs/extensions/reference/api/alarms).

### Duplicate groups

Duplicate consolidation is automatic within **Saved groups** and separately within each collection, including existing archives on startup. Named collections remain separate. Live groups are not reorganized until you use the archive's save or open actions.

Exact URL matches consolidate even if names, colors, or tab order differ. Near matches require at least two shared tabs and at least 80% overlap with the larger group. Groups with the same nonempty name can also match when each differs by at most one tab and at least two-thirds of their tabs overlap. A name or website domain alone does not cause a merge. Query parameters, fragments, HTTP versus HTTPS, and meaningful path differences stay distinct.

The survivor keeps its name, color, and tab order, with additional tabs appended. Repeated copies of one URL are preserved up to the largest count in either source. Saved merge history prevents a chain of slightly different groups from gradually absorbing unrelated groups. Opening an already-live member of a merged entry adds missing saved pages before a restore can consume the archive.

Opening an already-open collection group focuses its existing copy. Failed restores keep the saved entry and attempt to close tabs created by that attempt; the sidebar reports incomplete cleanup. If **Restore all** stops on an error, successful groups stay open and the remaining entries stay saved. Ungrouping tabs or moving a group between windows does not archive still-open tabs.

If tabs created by a failed restore have been moved, ungrouped, or navigated, cleanup leaves those tabs open. Unsupported addresses, including external application links and temporary `blob:` addresses, are rejected before a collection save closes its selected tabs.

## Development

Run `npm test` with Node.js 18 or newer. The dependency-free regression suite uses a simulated Chrome API and a small DOM harness for the shipped sidebar. It includes 1,000 deterministic integration scenarios across ten workflow families, over 1,200 duplicate-matching cases, and focused failure and race regressions. These check autosave, restoration, concurrent events, storage failures, session recovery, worker startup, unavailable APIs, connection retries, stale UI replies, and collection-dialog recovery without touching your browser tabs.

Version 2.4.1 adds another 7,000 deterministic cases, bringing the main suite to 9,365 tests: 2,000 merge cases, 2,000 lifecycle cases, 2,000 transaction cases, and 1,000 sidebar schedules. Fixtures vary tab counts, identities, windows, URL semantics, repeated tabs, failure positions, and event ordering. The new cases check simple workflows through interrupted writes, rapid tab exchanges, native group-ID changes, reordered restart recovery, stale asynchronous replies, and malformed response identities. They reproduced and now guard fixes for restore-time navigation loss, replacement-event retry, stale group membership, collection handoff order, stalled window lookup, and ambiguous sidebar data.

Run `npm run test:mutations` to check whether the tests detect ten deliberate faults in temporary source copies. Every unmodified control must pass, every modified source must remain syntactically valid, and each seeded fault must trigger a behavioral assertion. The script never edits the working extension. This checks test sensitivity to known faults; it does not establish that unknown faults are absent.

For real Chromium integration checks with Node.js 20 or newer, run `npm ci`, `npx playwright install chromium`, then `npm run test:browser`. These checks use a disposable profile and local fixture pages. They exercise the actual extension, collection dialogs, merging, autosave, restore, a browser-process restart, an abrupt browser crash, exchanged tabs, and user navigation during restore setup. They do not access your normal browser profile. A real operating-system restart and power loss still require separate manual testing; passing tests cannot establish that any app has zero bugs.

The same checks can run against an installed Chromium-based browser by setting `TAB_ARCHIVE_BROWSER_EXECUTABLE`. On macOS, the Comet command is `TAB_ARCHIVE_BROWSER_EXECUTABLE='/Applications/Comet.app/Contents/MacOS/Comet' npm run test:browser`. Phase 1 was verified with both bundled Chromium and the installed Comet browser using separate test profiles.

After changing the extension, reload it from `chrome://extensions` (`comet://extensions` in Comet) and reopen its side panel. Version 2.4 adds the `alarms` permission for periodic recovery. For a browser smoke check, create a group with several tabs, save it to a collection, open it, change a tab, and close the group. Confirm that the collection contains the updated tabs in the correct order. Also check **Restore all** in a second window.

## Connection and recovery

If the sidebar reports that the background service is unavailable (including “Receiving end does not exist”), use **Refresh**. Reads retry brief connection failures automatically. If the error persists, open `chrome://extensions` (`comet://extensions` in Comet), reload **Comet Tab Archive**, then close and reopen the sidebar. An old sidebar can lose its extension connection after an update or reload.

A failed read replaces the initial loading message with recovery instructions and preserves any archive already displayed. **Refresh groups** in a collection dialog reloads available groups while keeping the name and selections that still exist. Actions that change the archive are not automatically retried after a lost response, because the action might already have completed.

If automatic archiving cannot initialize, valid saved entries remain readable and deletable so storage space can be freed. A warning remains until tracking can resume. Invalid tracking data is preserved and reported rather than silently overwritten. Do not uninstall the extension to fix a connection issue: uninstalling removes its local archive.

## Permissions

- `tabs`: read tab titles and URLs, create tabs when restoring, and close selected tabs when saving a collection.
- `tabGroups`: read and recreate tab groups.
- `sidePanel`: display the extension interface in Chrome's side panel.
- `storage`: store snapshots and collections locally in the browser.
- `alarms`: periodically retry automatic snapshots and recover missed group-close events.

AI-based tab grouping is reserved for phase 2 and is not implemented in this release.
