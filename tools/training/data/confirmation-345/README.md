# Independent first-click check for 3.4.5

This set was written separately from the grouping model and reserved before the release candidate was selected. It contains 48 fictional browsing windows. Eight pairs of neighboring activities include choir rehearsal and organ tuning, scanning microfilm and making darkroom prints, soil sampling and pond monitoring, and two different bicycle repairs.

Each of the 16 activities has two English references, a reference written in French, Portuguese or Spanish, and one email. Six additional excerpts represent unrelated or ambiguous tabs. These 70 source texts recur in different combinations. Each window presents three activities on shared, randomly assigned hosts. The four families each contain 12 windows: ordinary pages, email with open references, email whose own references are absent, and a mix of matched and unmatched email. Activity records vary between no switches, relevant switches and an interrupted session. A portion of the email appearances have a generic subject.

The generator writes the browser-visible inputs, expected groups and intended singletons. The evaluator gives the planner only the visible tabs and usage records. It scores every pair after the first sort and reports Gmail-to-page matches separately. The frozen uncompressed case file has SHA-256 `93f5bb2e22e5c9c2a6a1779b8e6940e20c75b65bba4b202ed216d56de4afd50c`.

From the extension root, run the following to regenerate the cases and evaluate the packaged build using a separate headless Chromium profile.

```sh
python3 tools/training/data/confirmation-345/generate.py
node tools/training/evaluate_project_cases.cjs new48 . /tmp/comet-48.json
```

[Authored excerpts](passages.txt) · [Window generator](generate.py) · [Generated cases](cases.json.gz) · [Evaluation code](../../evaluate_project_cases.cjs)

This bank first served as an independent check and later informed work on overly broad group assignments. The [development history](../../release-345/development-history.json) preserves the initial results. A [separately authored bank](../confirmation-blind-345/README.md) was subsequently frozen for final confirmation.
