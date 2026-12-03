# Version 3.4.4 native first-click benchmark

The 3.4.4 measurement uses the same 1,302 ordered synthetic windows, three fresh offline profiles and full vector checks as the [3.4.3 measurement](../release-343-canonical/method.md). Each profile processes 434 windows sequentially. The benchmark starts up to two profiles at once. This retains the same per-window model inputs, quantized batch composition and independent caches as starting all three together.

## Results

| Set | Windows | Correct pairs | Unrelated pairs formed | Related pairs missed | Strict precision | Strict recall |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| General | 1,000 | 16,193 | 510 | 815 | 96.95% | 95.21% |
| Gmail-rich | 200 | 2,668 | 144 | 198 | 94.88% | 93.09% |
| Gmail thread to reference page only | 200 | 1,881 | 68 | 142 | 96.51% | 92.98% |
| Historical | 96 | 2,124 | 73 | 234 | 96.68% | 90.08% |
| Examples | 6 | 21 | 0 | 0 | 100.00% | 100.00% |

In the general windows, 14,930 of 15,281 tabs with an intended companion found one, and 703 of 15,195 grouped tabs acquired an unrelated companion. In the Gmail-rich windows, 1,257 of 1,334 threads found a related reference. Of 1,267 threads grouped with any reference, 61 acquired an unrelated reference. All 200 mailbox folders stayed separate. The entire first-click partition was exact in 622 general, 115 Gmail-rich, 38 historical and six example windows. General pair precision rose by 0.20 percentage points from 3.4.3 and recall fell by 0.61. [Full results](results.json) · [Per-window placements](placements.json.gz) · [Independently verified counts and coverage](audit.json)

Comet 157.0.8103.51 used 120,335 primary and foundation text views and 21,825 E5 views. The 3.4.4 language code translated 30 page excerpts on these mostly English inputs. The combined inference asset SHA-256 is `41bea2f93e8ba2583b7f0954a5dc8c073bd50fc750ed60507de8881223e8d7f3`. The ordered input SHA-256 is `6bb783c65aed8014cd3c113b1d45afb94ec2d60d1c943508c5efbb6a53e66759`. The benchmark supplies the extracted text and usage that the scorer receives. Browser interaction, DOM extraction and native placement are covered separately by integration tests.

## Reproduce

To replay the packaged 3.4.4 worker from the extension checkout, use Node with the project dependencies and a local Comet or Playwright Chromium installation. Replace the extension path below with an unpacked 3.4.4 build.

```sh
COMET_BENCHMARK_WORKERS=2 \
  TAB_ARCHIVE_BROWSER_EXECUTABLE=/Applications/Comet.app/Contents/MacOS/Comet \
  node tools/training/evaluate_first_click.cjs test /tmp/344-canonical.json /path/to/unpacked-3.4.4
node tools/training/archive_native.cjs /tmp/344-canonical.json /tmp/344-audit
```

The archive command checks each shard's input, runtime and placement hashes. It also recounts same-group pairs from the observed and intended group memberships for every window.

To independently audit all archived first-click pair counts directly without launching a browser, run:

```sh
node tools/training/e5/audit_native.cjs \
  tools/training/release-344-canonical/results.json \
  tools/training/release-344-canonical/placements.json.gz
```
