# Test cases

Each suite links to its executable cases and assertions. Generated cases include their seed or schedule number in the test name. The first-click benchmarks compare predicted groups with labeled windows and count incorrectly joined and missed pairs separately. [Accuracy overview](../README.md#first-click-accuracy) · [3.4.7 interest replay](../tools/training/replay_interests.cjs) · [3.4.5 model evaluation](../tools/training/release-345/method.md) · [Independent project cases](../tools/training/data/confirmation-345/README.md)

## Running the tests

Run these commands from the repository root with Node.js 20 or newer.

| What to run | Command |
| --- | --- |
| All Node regressions | `npm test` |
| One suite | `node --test tests/project-model.test.js` |
| Cases matching a name | `node --test --test-name-pattern="hackathon" tests/project-model.test.js` |
| Ten deliberate faults in temporary source copies | `npm run test:mutations` |
| Both real-browser suites | `npm ci`, then `npx playwright install chromium`, then `npm run test:browser` |

For an installed Comet browser, set `TAB_ARCHIVE_BROWSER_EXECUTABLE` to its executable path before running the browser suites. Each launch uses a disposable profile. The discarded-tab fixture uses OpenSSL on the test machine to create a temporary certificate for its loopback server. The archive tests serve local pages and the sorting tests run offline with supplied page content.

## Tab sorting

| Suite | What it checks |
| --- | --- |
| [Project classification](project-model.test.js) | Shared and distinct shopping purposes, hackathon registrations, school subjects, outside reading, sports, project names, Gmail threads, paraphrases, switching signals, conflicting evidence and protected groups. |
| [One-click sorting](project-sorter.test.js) | Multi-window targeting, retiring automatic sorting, recent visits and return switches, concurrent clicks, pages changing mid-sort, native group reuse, manual changes and rollback. |
| [Group names](group-titles.test.js) | One-word topics, proper names, short course labels, capitalization and conflicts with existing names. |
| [Shared interests](interest-groups.test.js) | Related activities across websites, school and personal uses of the same topic, ambiguous references and protected groups. The one-click suite also checks repairs of existing mixed groups. |
| [Page excerpts](page-content.test.js) | Navigation and permission changes, slow-loading or inaccessible pages, repeated reads and fresh Gmail replies at the same URL. |
| [Local translation](local-translation.test.js) | Excerpt translation, protected pages, missing resources, preserving original tab titles and URLs, and selecting Portuguese for local translation. |
| [Offline pair comparisons](qwen-client.test.js) · [headless Chromium model check](../tools/training/qwen/verify_browser.cjs) | On-demand GPU inference, score ordering, duplicate comparisons, bounded batches, cache reuse and recovery when the GPU cannot finish. |
| [Group decisions](purpose-decoder.test.js) | Dense and sparse evidence, a matching pair near the end of a 1,000-tab window, isolated tabs, unmatched threads, incomplete evidence and existing groups. |
| [Unfamiliar projects](open-purpose.test.js) | Research mail with two matching references, protected native groups, missing model output and large windows. |
| [Splitting web-page groups](web-boundary.test.js) | Two distinct activities proposed as one group, reversed input order, duplicate or invalid evidence and group names already in use. |
| [Local verifier decisions](concrete-projects.test.js) | Reads a message body, weighs candidate reference groups, handles a missing or partial score set, protects broad subjects, and fairly selects reference candidates in large windows. |
| [Offline GPU client](qwen-client.test.js) | Checks content-keyed score caching, input validation, partial results and failure handling. |

## Archiving, restoring and sidebar behavior

| Suite | What it checks |
| --- | --- |
| [Background worker](background.test.js) | Save, restore, close, reorder, transfer between windows, reuse a live collection, recover after restart and retain sources after failures. |
| [Startup](startup.test.js) | Missing browser capabilities, side-panel failures, retry after startup errors and foreign messages. |
| [Storage validation](storage-validation.test.js) | Explicit null values in saved groups, collections, snapshots and group associations. |
| [Reliability](reliability.test.js) | Transient writes and API failures, replacement tabs, slow window closures, cross-window moves and restore cleanup. |
| [Restart and recovery](restart-audit.test.js) | Final edits before closure, missed events, changed or ambiguous group identities, incomplete restores, merged collections and periodic autosave recovery. |
| [Archive identity and edits](review.test.js) | Ungrouping linked tabs, ambiguous saved entries and recovery after a failed attempt to keep a window open. |
| [Duplicate detection](group-dedup.test.js) | Exact and near matches, overlap thresholds, URL identity, repeated URLs, tab order, immutable inputs and repeated saves. |
| [Merge integration](merge-integration.test.js) | How editing, restoring, moving or reopening a merged group changes its saved contents and matching history. |
| [Sidebar](sidebar.test.js) | Sort button, extension upgrades, loading and refresh, delayed or failed replies, double clicks, storage updates and collection dialogs. |
| [Archive workflow matrix](phase1-matrix.test.js) | Seeded end-to-end archive workflows through simulated browser events, including closure, restart, rollback and duplicate recovery. |
| [Adversarial merges](adversarial-merge.test.js) · [focused cases](merge-discovered.test.js) | Exact overlap boundaries, ambiguous identifiers, unusual URL forms, corrupted merge history and transitive matches. |
| [Adversarial lifecycle](adversarial-lifecycle.test.js) · [focused cases](lifecycle-discovered.test.js) | Interleaved edits, transfers, closure and restart across browser windows, including failures during snapshot writes. |
| [Adversarial transactions](adversarial-transactions.test.js) · [focused restore case](transaction-discovered.test.js) | Competing commands and failures around saving and restoring, including user navigation while a restored group is being created. |
| [Adversarial sidebar](adversarial-sidebar.test.js) | Delayed, missing, malformed and out-of-order replies, repeated clicks, dialog changes, invalid window IDs and uncertain command outcomes. |

## Real-browser fixtures and test tools

| File | What it exercises or supplies |
| --- | --- |
| [Archive browser suite](browser-smoke.cjs) | The shipped service worker and sidebar in Chromium. Cases cover saving and restoring near-duplicates, autosaving edits, browser restart, abrupt browser-process termination, exchanged tabs and navigation during a restore. |
| [Sorting browser suite](project-browser.cjs) | One click through the sidebar with actual model files and native tab groups. Cases cover project-specific purchases across windows, reuniting History groups, identical titles in different subjects, hackathons, Gmail and medical physics, reading discarded and frozen Gmail threads, correcting an earlier Shopping placement after a dosimetry message loads, the refresh animation and footer, Spanish-to-English matching, and separating art inventory from a yearbook. |
| [Shopping and hackathon fixtures](purpose-scenarios.cjs) | The event, retailer and unrelated pages used by the sorting browser suite, including multiple registration platforms and product types. |
| [Chrome API harness](chrome-harness.js) | Simulated tabs, windows, tab groups, storage and worker events with controllable timing and fault injection. |
| [Sidebar harness](sidebar-harness.js) | Loads the shipped sidebar markup and script with a simulated DOM, browser replies and timers. |
| [Mutation checker](mutation-check.cjs) | Verifies that passing controls detect deliberate faults involving lost tabs, over-merging, URL identity, premature closure, restore races, repeated clicks, stalled lookups and ambiguous group adoption. |
