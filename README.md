# Comet Tab Archive

Sort the tabs in each browser window by what you’re working on, then save and restore groups from Comet’s side panel. **Sort all tabs** runs on one click. The language models, page analysis and grouping run on your device and work offline.

A hackathon registration, judging rules and an email about the demo can belong together across three websites. Two products on the same shopping site can belong to different projects. The sorter uses the page contents and how you move between tabs to make that call. Its hardest case is an unfamiliar project whose references are missing. [First-click accuracy](#first-click-accuracy) · [Test case index](tests/README.md) · [Training data](#training-data)

## Install and use

1. Clone the repository or download and extract its GitHub ZIP. Keep the whole folder, including `vendor/`, which contains the offline models.
2. Open `comet://extensions` in Comet or `chrome://extensions` in Chrome. Enable **Developer mode**, select **Load unpacked**, and choose the folder containing `manifest.json`.
3. Open the extension from the toolbar. Click **Sort all tabs** to group eligible tabs in each regular browser window. Tabs stay in their original windows. An uncertain tab can stay ungrouped and be reconsidered on the next click.

The extension requires Chrome 114 or newer, or a Chromium-based browser that implements its tab-group, storage and side-panel APIs. Loading the unpacked extension requires no build step. The side panel follows the browser’s light or dark appearance, uses consistent rounded corners and respects reduced-motion settings.

## First-click accuracy

Version **3.4.4** exceeded 90% precision and recall on the main general and Gmail benchmarks. On a separate set of **108 previously unseen windows**, it recovered **89.57%** of intended pairs, and **70.85%** of the pairs it formed were correct. All evaluation windows contain fictional browsing activity.

Each row starts with empty groups and scores one call to the shipped planner. **Precision** measures how many proposed pairs belonged together. **Recall** measures how many intended pairs the sorter found. Putting an unrelated tab in a group of four creates four wrong pairs. **Exact windows** counts whole windows in which every tab had the intended companions, including tabs meant to stay alone.

| Evaluation | Windows | Pair precision | Pair recall | Exact windows |
| --- | ---: | ---: | ---: | ---: |
| Main general browsing set | 1,000 | 96.95% | 95.21% | 622 |
| Main Gmail-rich set | 200 | 94.88% | 93.09% | 115 |
| ↳ Gmail thread to external page in those same windows | 200 | 96.51% | 92.98% | — |
| Original regression set | 96 | 96.68% | 90.08% | 38 |
| Illustrated examples | 6 | 100.00% | 100.00% | 6 |
| Previously unseen project set | 108 | 70.85% | 89.57% | 30 |
| ↳ Gmail thread to external page in those same windows | 108 | 67.30% | 93.45% | — |

On the unseen set, **107 of 108** Gmail threads with a matching reference found at least one. **54 of 108** threads that should have stayed alone also joined a group. The 108 windows recombine 182 authored inputs covering 32 new activities and distractions. They include mixed-language pages, lookalike projects and unrelated tab switches. The model was frozen before this set was scored. [Unseen cases and scoring method](tools/training/fourth-confirmation.md) · [Intended groups and observed placements](tools/training/data/confirmation-344) · [Per-window scores](tools/training/fourth-first-click-results.json)

The original 96-window baseline had 37.79% recall as first reported and 38.55% when replayed with corrected UTF-8 text. Two other development regression sets contain 410 and 360 windows. On the latter set’s 120 general windows, recall reached 98.99% while precision fell to 71.88%. Two large-window checks (103 and 227 tabs, both orders) grouped the radiation-therapy thread with exactly its three references in all four replays. These benchmarks feed the offline browser the extracted page text and usage signals. Separate browser tests click the real button, read fixture pages and check native tab groups. [Release comparisons](tools/training/first-click-results.md) · [Main results and placements](tools/training/release-344-canonical/method.md) · [Additional regressions and large windows](tools/training/release-344-independent/method.md)

## What the extension reads and keeps

| Signal | How it is used | Where it goes |
| --- | --- | --- |
| Open tab titles, URLs and page text | On a sort, the page reader takes up to 1,800 characters of readable text from each accessible page. When an excerpt is unavailable, the planner can still use the title, URL and other available signals. | Page excerpts and model vectors are processed on the device. The reader skips forms, editable fields and embedded frames. |
| Open Gmail conversations | The reader uses the subject and up to three recent expanded messages. It skips mailbox listings, editable drafts, and text Gmail marks as quoted replies or signatures. | The sorter reads visible thread content through the open page. Training uses separately authored fictional messages. |
| Tab activity | Recent visits, repeated switches in a focused window and which tab opened another can resolve ambiguous pages. Visit and switch counts lose half their weight in 12 hours. Last-viewed recency has a four-hour half-life. | Visit and switch records and the latest sort summary stay in browser-session storage. The extension requests no browsing-history permission. |
| Groups and archive | Existing groups provide examples of your projects. The archive stores saved tab titles, URLs, group names and collections for restoring them. | The archive and hashed manual ungroup preferences stay in the browser profile’s local extension storage. |

Pinned tabs, private windows and browser settings pages are skipped. Page access follows the browser’s site-access controls. The bundled MiniLM model compares the meaning of titles and excerpts. For windows of up to 72 eligible tabs, the sorter can also use a multilingual E5 model to distinguish nearby projects. Bundled translation models handle French and Spanish excerpts. The inference runtime loads its files from the extension itself. [Page reader](page-content.js) · [Usage and sorting](project-sorter.js) · [Permissions and network policy](manifest.json) · [Model sources and licenses](vendor/THIRD_PARTY.md)

## Training data

The datasets were built from authored page titles, excerpts and fictional emails. Generators assemble these into browsing windows, assign expected groups and singletons, and simulate recent visits, switches and opener links. A document can recur across different windows. The published case counts describe distinct scenarios, and all training runs use synthetic observations.

| Training stage | What was used | Data and method |
| --- | --- | --- |
| Initial MiniLM adaptation | 14,728 training tab records and 147,520 labeled training pair examples across 46 purposes. A separately written challenge has 54 documents and 100 pairs. | [Corpus and label schema](tools/training/DATASET.md) · [Generator](tools/training/generate_corpus.py) · [Fine-tuning](tools/training/train-notes.md) |
| Continued MiniLM training | 10,000 distinct training windows, each contributing six related and six unrelated pairs. Another 1,000 validation and 1,000 test windows were reserved. | [Windows](tools/training/data/versions.jsonl.gz) · [Window audit](tools/training/versions-audit.json) · [Training and reproduction](tools/training/versions-training.md) |
| General and Gmail grouping | **10,000 additional general and 2,000 additional Gmail training windows**, with 144,000 labeled pairs, 3,712 distinct training threads and 58 purposes. A validation set and a test set each contain a further 1,000 general and 200 Gmail windows. These labels train models that score purposes, pairs and groups using MiniLM’s representations. | [Documents, labels and windows](tools/training/data/transfer) · [Split and overlap audit](tools/training/data/transfer/audit.json) · [Training recipe](tools/training/transfer-training.md) |
| Unfamiliar and neighboring projects | 4,600 further training windows for recognizing specific tasks and missing references. A later webpage scorer used 28 additional tasks with three authored pages each, reserving six tasks for calibration. | [Unfamiliar-project data and fit](tools/training/open-purpose-training.md) · [Multilingual scoring](tools/training/e5/model-and-evaluation.md) · [Webpage training and calibration](tools/training/web-boundaries/method.md) |

Positive labels link pages serving the same activity, including related pages on different sites. Difficult negatives include unrelated products from the same store, assigned English reading beside leisure reading, a hackathon beside a social event, and a clinic bill beside a radiation-therapy research email. For ambiguous supplies, some examples change the simulated switching behavior while keeping the text fixed. The grouping target is the underlying activity. [Subject and activity catalog](tools/training/corpus_catalog.py) · [General and Gmail catalog](tools/training/transfer_catalog.py) · [Six readable example windows with expected groups](tools/training/first-click-examples.json)

To inspect an individual training case, run this from the repository root. The case includes tab IDs, intended groups, distractors and simulated activity. Look up each ID in the neighboring `documents.jsonl.gz` for its title and body.

```sh
python3 - <<'PYTHON'
import gzip, json
with gzip.open("tools/training/data/transfer/versions.jsonl.gz", "rt") as windows:
    print(json.dumps(json.loads(next(windows)), indent=2))
PYTHON
```

## Tests and reproduction

The [test case index](tests/README.md) links every executable suite and fixture. It covers sorting and archiving, including fragmented History groups, hackathons across sites, project-specific purchases, Gmail with missing or misleading references, permission failures, simultaneous tab operations and recovery after a browser restart. For 3.4.4, **9,473 Node tests and all 16 Comet browser test entries passed**. The mutation checker caught **10 of 10 deliberate faults** in temporary code copies. The browser suites use disposable profiles.

Run these from the repository root with Node.js 20 or newer. The last two commands download the test browser if needed and run the integration suite. To test an installed Comet instead, set `TAB_ARCHIVE_BROWSER_EXECUTABLE` to its executable path and run `npm run test:browser`.

```sh
npm ci
npm test
npm run test:mutations
npx playwright install chromium
npm run test:browser
```

To verify the main report without rerunning model inference, compare its counts against all 1,302 archived first-click placements. The [native benchmark instructions](tools/training/release-344-canonical/method.md) also show how to rerun inference with the bundled model. The [unseen-project instructions](tools/training/fourth-confirmation.md) include the source passages, data generator and replay command.

```sh
node tools/training/e5/audit_native.cjs \
  tools/training/release-344-canonical/results.json \
  tools/training/release-344-canonical/placements.json.gz
```

## Saving and restoring groups

Select **New collection**, enter a name, and choose one or more groups. Open groups are taken from the current browser window. Saving the collection closes selected open groups and moves selected saved groups out of the saved-groups list into the collection.

The archive is saved before tabs are closed. Tabs that navigate or move while saving are left open, and the sidebar reports any tabs it could not close. Saving every tab in a window leaves a new tab open so the window stays available.

Use **Edit** on a collection to rename it, remove groups, or add open and saved groups. Use **Open** on a group inside a collection to open just that group while keeping it in the collection. When you close the opened group, its saved tabs are refreshed in the collection. Use **Restore all** to reopen every group and consume the collection entries as they are restored. Use **Restore** on an individual saved group to reopen it. Delete controls remove a saved group or collection from the archive without closing any currently open tabs.

Groups closed outside the collection workflow are automatically added to **Saved groups** when they have tabs to archive.

Open groups are automatically snapshotted as tabs change. These snapshots support recovery after a browser or computer restart. Collection groups also refresh their saved contents while open. Recovery runs when the background worker starts and on a repeating one-minute browser alarm. The browser may delay alarms during sleep or heavy load. A storage failure keeps existing saved data and appears in the sidebar on its next read. Later browser activity or the recovery alarm retries saving.

The archive lives in the same browser profile on this computer. It survives browser restarts, computer restarts, and extension reloads. It does not sync to another computer or browser profile. Uninstalling the extension removes its archive. A power failure can lose an edit if the browser has yet to finish writing it. See Chrome's [storage documentation](https://developer.chrome.com/docs/extensions/reference/api/storage) and [alarm behavior](https://developer.chrome.com/docs/extensions/reference/api/alarms).

### Duplicate groups

Duplicate consolidation is automatic within **Saved groups** and separately within each collection, including existing archives on startup. Named collections remain separate. Consolidating duplicate archive entries preserves the live groups in your browser.

Exact URL matches consolidate even if names, colors, or tab order differ. Near matches require at least two shared tabs and at least 80% overlap with the larger group. Groups with the same nonempty name can also match when each differs by at most one tab and at least two-thirds of their tabs overlap. A name or website domain alone does not cause a merge. Query parameters, fragments, HTTP versus HTTPS, and meaningful path differences stay distinct.

The survivor keeps its name, color, and tab order, with additional tabs appended. Repeated copies of one URL are preserved up to the largest count in either source. Saved merge history prevents a chain of slightly different groups from gradually absorbing unrelated groups. Opening an already-live member of a merged entry adds missing saved pages before a restore can consume the archive.

Opening an already-open collection group focuses its existing copy. Failed restores keep the saved entry and attempt to close tabs created by that attempt. The sidebar reports incomplete cleanup. If **Restore all** stops on an error, successful groups stay open and the remaining entries stay saved. Ungrouping tabs or moving a group between windows does not archive still-open tabs.

If tabs created by a failed restore have been moved, ungrouped, or navigated, cleanup leaves those tabs open. Unsupported addresses, including external application links and temporary `blob:` addresses, are rejected before a collection save closes its selected tabs.

## Connection and recovery

If the sidebar reports that the background service is unavailable (including “Receiving end does not exist”), use **Refresh**. Reads retry brief connection failures automatically. If the error persists, open `chrome://extensions` (`comet://extensions` in Comet), reload **Comet Tab Archive**, then close and reopen the sidebar. An old sidebar can lose its extension connection after an update or reload.

A failed read replaces the initial loading message with recovery instructions and preserves any archive already displayed. **Refresh groups** in a collection dialog reloads available groups while keeping the name and selections that still exist. Actions that change the archive are not automatically retried after a lost response, because the action might already have completed.

If automatic archiving cannot initialize, valid saved entries remain readable and deletable so storage space can be freed. A warning remains until tracking can resume. Invalid tracking data is preserved and reported rather than silently overwritten. Reloading preserves the local archive. Uninstalling removes it.

## Permissions

The extension uses `tabs` and `tabGroups` to inspect and place open tabs and to save and restore groups. It uses `scripting` and HTTP(S) site access to read excerpts from permitted open pages, `sidePanel` for the interface, `storage` for the archive and session records, and `alarms` for archive recovery. Grouping runs when you click **Sort all tabs**. [Extension manifest](manifest.json)
