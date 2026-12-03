# Version 3.4.3 native first-click benchmark

This benchmark starts with the same 1,000 general windows, 200 Gmail-rich windows, 96 historical windows and six examples as the [earlier E5 comparison](../e5/model-and-evaluation.md). All input pages, mail and browsing activity are fictional. Each window starts without native groups. The browser receives the titles, excerpts, URLs and usage observations. Intended memberships stay outside the browser.

The runner starts three fresh, offline browser profiles. Each profile processes one contiguous block of 434 windows in order using the unpacked 3.4.3 service worker. The worker prepares the tabs through its local translation code, encodes all requested text and proposes native group assignments using the same planner as a sidebar click. Each requested primary and foundation vector and each selected E5 vector must have 384 finite values and unit length. The report records the number of requests, page excerpts changed by translation, per-window pair counts and inference asset hashes. UI extraction and applying proposals to a real tab strip are covered by the separate browser integration suite.

## First-click results

| Set | Windows | Correct pairs | Unrelated pairs formed | Related pairs missed | Strict precision | Strict recall |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| General | 1,000 | 16,296 | 548 | 712 | 96.75% | 95.81% |
| Gmail-rich | 200 | 2,668 | 144 | 198 | 94.88% | 93.09% |
| Gmail thread to reference page only | 200 | 1,881 | 68 | 142 | 96.51% | 92.98% |
| Historical | 96 | 2,134 | 75 | 224 | 96.60% | 90.50% |
| Examples | 6 | 21 | 0 | 0 | 100.00% | 100.00% |

General tab coverage was 14,951 of 15,281 tabs with a related peer. In the 200 Gmail-rich windows, 1,257 of 1,334 eligible threads found a related reference. Of 1,267 threads grouped with a reference, 61 acquired an unrelated reference. All 200 mailbox folders remained separate. The entire first-click partition was exact for 640 general, 115 Gmail-rich, 38 historical and six example windows.

Comet 157.0.8103.51 processed 120,335 MiniLM text views and 21,825 E5 views. Local translation changed 30 page excerpts on this mostly English bank. The runtime signature is `302b0cefbd08d04e05f955b2786a1ee376a5300bdb8cbf2ba0aea7fe79596abe`. The independent pair recount matched the native report for all 1,302 windows.

## Reproduce

With Node dependencies and Comet or Playwright Chromium installed, run from a 3.4.3 checkout. Replace the release path with an unpacked 3.4.3 extension. The recorded run used Comet on macOS.

```sh
TAB_ARCHIVE_BROWSER_EXECUTABLE=/Applications/Comet.app/Contents/MacOS/Comet \
  node tools/training/evaluate_first_click.cjs test /tmp/343-canonical.json /path/to/unpacked-3.4.3
node tools/training/archive_native.cjs /tmp/343-canonical.json /tmp/343-audit
```

The three native shard files appear next to the requested output. Use a fresh output filename for a new browser run. After interruption, the runner can reuse completed shards after checking the hashes of their ordered inputs, runtime and placements. To check the archived pair counts directly without opening a browser or loading models, run:

```sh
node tools/training/e5/audit_native.cjs \
  tools/training/release-343-canonical/results.json \
  tools/training/release-343-canonical/placements.json.gz
```

Precision is the fraction of proposed pairs that belong together. Recall is the fraction of intended pairs recovered. Exact windows have precisely the intended partition, including singletons. Tab coverage counts a tab once when it gets any intended companion. A tab can also have an unrelated attachment. The [results](results.json), [recorded first-click placements](placements.json.gz) and [audit with per-family coverage](audit.json) retain these distinctions.
