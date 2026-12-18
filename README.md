# Comet Tab Archive

Sort the tabs in your current window by what you’re working on, then save and restore groups from Comet’s side panel. **Sort tabs** runs on one click. The language models and grouping run on your device. Already-loaded pages can be analyzed offline. Restoring a discarded tab may need a connection to its original website, just like opening it normally.

A hackathon registration, judging rules and an email about the demo can belong together across three websites. Two products on the same shopping site can belong to different projects. The sorter uses the page contents and how you move between tabs to make that call. Its hardest case is an unfamiliar project whose references are missing. [First-click accuracy](#first-click-accuracy) · [Test case index](tests/README.md) · [Training data](#training-data)

## Install and use

1. Clone the repository or download and extract its GitHub ZIP. Keep the whole folder, including `vendor/`, which contains the offline models.
2. Open `comet://extensions` in Comet or `chrome://extensions` in Chrome. Enable **Developer mode**, select **Load unpacked**, and choose the folder containing `manifest.json`.
3. Open the extension from the toolbar. Click **Sort tabs** to group eligible tabs in the window where you clicked. Switching windows during sorting keeps the original target. An uncertain tab can stay ungrouped and be reconsidered on the next click. A later click can correct an earlier placement the sorter made when a Gmail message has since loaded and its body identifies a different open reference group.

The progress bar tracks eight stages, from checking the window to saving the result. It shows the current operation, elapsed seconds on that operation, batch counts when available, and each group being updated.

In **3.10.0**, the sorter learns from 114,087 additional examples across 12 public sources. It compares what each page is about, what you’re doing, and which other tabs support the same task. A shared hobby or a suggested archive name can apply to several projects, so the sorter checks those boundaries before combining groups. [Comet results in original and shuffled tab order](tools/training/public-tabs/README.md#version-3100-browser-results)

In **3.9.0**, the sorter also learns from 37,871 new intent examples and headlines, plus 2,335 labeled tabs in 112 additional Mozilla windows. It uses these lessons alongside TabCrew and Mozilla tab groups to recognize related activities across sites. [Comet accuracy results](tools/training/public-tabs/README.md#version-390-browser-results)

In **3.8.0**, the sorter learns from 18,000 additional pairs of Stack Exchange page titles and 1,749 topic-labeled web pages from Mozilla. It compares titles with meaningful words in page URLs. When its two local models disagree, it checks the tabs in a different order and shows that step in the loading bar. [Training data and evaluation](tools/training/public-tabs/README.md)

In **3.7.1**, the sorter uses additional intent-labeled training data and a learned policy for choosing when to merge groups. On an Apple silicon Mac, run `python3 tools/training/public-tabs/native/install.py` from this folder to add the optional TabCrew whole-window model to Comet. It uses about 603 MiB of disk space, reads the eligible tabs together, and can reuse an archived name for the task that best matches its saved pages. The sidebar shows when that model is running. [Training data and measured accuracy](tools/training/public-tabs/README.md)

In **3.6.0**, the sorter also uses relationships learned from Mozilla and TabCrew sessions. A loading bar tracks the current window and stage, including batches of page reads and model comparisons. [Training sources and evaluation](tools/training/public-tabs/README.md)

In **3.5.0**, enter optional instructions before clicking **Sort tabs**. Try “Group robotics tabs into Build Team”, “Keep history and biology separate”, or “Group by website”. Use one instruction per line. Edit it and sort again to revise eligible groups. Clear the field and sort to return to default grouping. The sidebar remembers the last submitted instructions.

In **3.4.7**, the sorter prefers a one-word name when it identifies the interest. Chess puzzles and tournament pages can share **Chess**. A graded photography assignment and a personal photo album can go into separate groups even when both mention the same camera. The sorter reads titles and available page text on your device and can revise groups it created on a later click.

The extension requires Chrome 114 or newer, or a Chromium-based browser that implements its tab-group, storage and side-panel APIs. Loading the unpacked extension requires no build step. The side panel follows the browser’s light or dark appearance, uses consistent rounded corners and respects reduced-motion settings.

## First-click accuracy

In Comet, **3.10.0** reached **97.36% pair accuracy** across 1,357 tabs in 70 synthetic Mozilla and TabCrew windows. The sorter matched every grouping decision in 50 of 70 windows. Pair accuracy counts correct joins and separations. The original 56 windows improved from **94.42%** to **98.07%**. Shuffling those tabs gave **96.65%**. The 14 additional windows scored **94.29%**. These runs used titles and URLs with the optional TabCrew helper installed. [Browser and compact model results](tools/training/public-tabs/README.md#version-3100-browser-results)

For **3.4.7**, we replayed the new interest-grouping step on the saved model recommendations from **1,506 fictional windows**. It reached **96.23% precision and 95.41% recall** on the 1,000 general windows and **95.23% precision and 90.54% recall** on the 200 Gmail-rich windows. The replay uses the original project labels for scoring, so a merge such as book-club reading with leisure reading can count as an error. Run `node tools/training/replay_interests.cjs` to see all seven sets. [Replay](tools/training/replay_interests.cjs)

Version **3.4.5** recovered **95.30%** of the intended pairs at **96.72% precision** on the 108 windows that previously measured 70.85% precision and 89.57% recall. In the main general set, 14,915 of 15,281 tabs with an intended companion found one on the first click. The evaluations use fictional browsing data. [Release method, cases and complete placements](tools/training/release-345/method.md)

**Precision** measures how many pairs the sorter formed correctly. **Recall** measures how many intended pairs it recovered. **Exact windows** counts windows in which every tab ended up with its intended companions, including tabs that should stay alone.

| Evaluation | Windows | Pair precision | Pair recall | Exact windows |
| --- | ---: | ---: | ---: | ---: |
| General browsing | 1,000 | 97.00% | 95.03% | 618 |
| Gmail-rich windows | 200 | 95.23% | 90.47% | 102 |
| ↳ Gmail thread to external page | 200 | 96.71% | 90.01% | — |
| Original regression set | 96 | 96.68% | 90.08% | 38 |
| Illustrated examples | 6 | 100.00% | 100.00% | 6 |
| Previously unseen projects (70.85% precision in 3.4.4) | 108 | 96.72% | 95.30% | 78 |
| ↳ Gmail thread to external page | 108 | 93.19% | 95.63% | — |
| Neighboring-project regression | 48 | 91.10% | 99.54% | 41 |
| ↳ Gmail thread to external page | 48 | 92.31% | 100.00% | — |
| Fresh independent projects | 48 | 91.81% | 97.73% | 40 |
| ↳ Gmail thread to external page | 48 | 91.46% | 98.68% | — |

The final 48-window set was written separately and frozen before scoring. On the previous 108-window set, 15 of 108 threads whose references were missing still joined a group. On the fresh 48, that happened to 4 of 24. A separate 100-window stress test repeatedly used 18 closely related webpages with little distinguishing context. Its offline replay reached **58.35% precision and 49.51% recall**. [Fresh evaluation design](tools/training/data/confirmation-blind-345/README.md) · [Stress-test cases and method](tools/training/concrete-projects/method.md#difficult-neighboring-pages)

Two earlier regression sets cover 360 and 410 windows. The [release report](tools/training/release-345/method.md#earlier-regression-sets) includes their family scores, exact inference methods and per-window evidence. The 103- and 227-tab checks placed the dosimetry thread with all three medical-physics references in both tab orders. [Large-window results](tools/training/release-345/large.json) · [3.4.4 comparison](tools/training/release-344-canonical/method.md)

## What the extension reads and keeps

| Signal | How it is used | Where it goes |
| --- | --- | --- |
| Open tab titles, URLs and page text | On a sort, the page reader takes up to 1,800 characters of readable text from each accessible page. When an excerpt is unavailable, the planner can still use the title, URL and other available signals. | Page excerpts and model vectors are processed on the device. The reader skips forms, editable fields and embedded frames. |
| Open Gmail conversations | The reader uses the subject and up to three recent expanded messages. It skips mailbox listings, editable drafts, and text Gmail marks as quoted replies or signatures. | The sorter reads visible thread content through the open page. When a thread has been discarded, an explicit sort can reload it in the background and wait for the messages to render. When you switch away from a viewed conversation, the worker can retain its excerpt in memory for up to 15 minutes to use if the tab freezes. It keeps at most 16 such excerpts. Closing or navigating the tab, changing site access, or restarting the worker clears the relevant excerpts. The sort summary reports unreadable conversations. |
| Tab activity | Recent visits, repeated switches in a focused window and which tab opened another can resolve ambiguous pages. Visit and switch counts lose half their weight in 12 hours. Last-viewed recency has a four-hour half-life. | Visit and switch records and the latest sort summary stay in browser-session storage. The extension requests no browsing-history permission. |
| Groups and archive | Existing groups provide examples of your projects. The archive stores saved tab titles, URLs, group names and collections for restoring them. | The archive and hashed manual ungroup preferences stay in the browser profile’s local extension storage. |

Pinned tabs, private windows and browser settings pages are skipped. Page access follows the browser’s site-access controls. The bundled MiniLM model compares the meaning of titles and excerpts. For windows of up to 72 eligible tabs, the sorter can also use a multilingual E5 model to distinguish nearby projects. Bundled translation models handle French, Portuguese and Spanish excerpts. For uncertain matches, a bundled Qwen reranker can compare the work described in two tabs on a compatible GPU. Its 452 MiB of model and runtime files are loaded on demand, and the GPU worker is released when idle. If the comparison cannot finish, the sorter uses the smaller local model and says so in the sidebar. The browser models load from the extension. The optional TabCrew helper loads its model from the current user’s Application Support folder. [Page reader](page-content.js) · [Usage and sorting](project-sorter.js) · [Permissions and network policy](manifest.json) · [Model sources and licenses](vendor/THIRD_PARTY.md)

## Training data

The sorter learns from public tab sessions, topic and intent datasets, and authored page titles, excerpts and fictional emails. For the authored examples, generators assemble browsing windows, assign expected groups and singletons, and simulate recent visits, switches and opener links. A document can recur across different windows. The published case counts describe distinct scenarios. [Public sources, splits and benchmarks](tools/training/public-tabs/README.md)

| Training stage | What was used | Data and method |
| --- | --- | --- |
| Initial MiniLM adaptation | 14,728 training tab records and 147,520 labeled training pair examples across 46 purposes. A separately written challenge has 54 documents and 100 pairs. | [Corpus and label schema](tools/training/DATASET.md) · [Generator](tools/training/generate_corpus.py) · [Fine-tuning](tools/training/train-notes.md) |
| Continued MiniLM training | 10,000 distinct training windows, each contributing six related and six unrelated pairs. Another 1,000 validation and 1,000 test windows were reserved. | [Windows](tools/training/data/versions.jsonl.gz) · [Window audit](tools/training/versions-audit.json) · [Training and reproduction](tools/training/versions-training.md) |
| General and Gmail grouping | **10,000 additional general and 2,000 additional Gmail training windows**, with 144,000 labeled pairs, 3,712 distinct training threads and 58 purposes. A validation set and a test set each contain a further 1,000 general and 200 Gmail windows. These labels train models that score purposes, pairs and groups using MiniLM’s representations. | [Documents, labels and windows](tools/training/data/transfer) · [Split and overlap audit](tools/training/data/transfer/audit.json) · [Training recipe](tools/training/transfer-training.md) |
| Unfamiliar and neighboring projects | 4,600 further training windows for recognizing specific tasks and missing references. A later webpage scorer used 28 additional tasks with three authored pages each, reserving six tasks for calibration. | [Unfamiliar-project data and fit](tools/training/open-purpose-training.md) · [Multilingual scoring](tools/training/e5/model-and-evaluation.md) · [Webpage training and calibration](tools/training/web-boundaries/method.md) |

The local verifier weighs a pair against its other possible companions. Its calibration set contains 240 windows built from 20 separately authored activities. A second model learns whether a Gmail thread belongs with an entire group of reference pages. It trained on 181,123 candidate thread–group matches, including windows from which the matching references had been removed. [Fitting, source data and calibration](tools/training/concrete-projects/method.md)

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

For **3.4.7**, all **9,550 Node tests** and **20 headless Chromium test entries** passed. The browser checks exercised the actual Sort button with fictional pages in disposable profiles, including hobby and classroom chess in the same window, project-specific purchases and sleeping Gmail conversations. The mutation checker caught **10 of 10 deliberate faults**. [Test case index](tests/README.md)

Run these from the repository root with Node.js 20 or newer. The last two commands download the test browser if needed and run the integration suite. To test an installed Comet instead, set `TAB_ARCHIVE_BROWSER_EXECUTABLE` to its executable path and run `npm run test:browser`.

```sh
npm ci
npm test
npm run test:mutations
npx playwright install chromium
npm run test:browser
```

To independently recount the main first-click results and the Gmail project regressions without opening a browser, run the commands below. The [release method](tools/training/release-345/method.md) also includes complete offline model replay instructions.

```sh
node tools/training/e5/audit_native.cjs tools/training/release-345/canonical.json tools/training/release-345/canonical.placements.json.gz
node tools/training/evaluate_project_cases.cjs previous108 --audit tools/training/release-345/previous108.json
node tools/training/evaluate_project_cases.cjs new48 --audit tools/training/release-345/new48.json
node tools/training/evaluate_project_cases.cjs blind48 --audit tools/training/release-345/blind48.json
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

The extension uses `tabs` and `tabGroups` to inspect and place open tabs and to save and restore groups. It uses `scripting` and HTTP(S) site access to read excerpts from permitted open pages, `sidePanel` for the interface, `storage` for the archive and session records, `alarms` for archive recovery, and `offscreen` to host the local GPU worker. Grouping runs when you click **Sort tabs**. [Extension manifest](manifest.json)
