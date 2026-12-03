# Independent 48-window confirmation

This bank contains 48 fictional browsing windows and 447 tab appearances. It was written after the earlier 48-window check had provided development feedback. Its archive was sealed before the model was scored on it. The source passages were written for this check using no personal tab contents, email, or browsing history.

Each window contains two closely related activities with separate goals, at least one unrelated page, and between six and thirteen tabs. The twelve pairs of activities each occur in four different windows. There are twelve windows apiece with ordinary pages alone, matching Gmail threads, missing-reference threads, and a mixture of matching and missing-reference threads. Some missing-reference messages describe a neighboring activity that has open pages. Threads have ordinary follow-up subjects and carry the identifying evidence in the message body.

Half the windows contain pages or threads in Spanish, French, or Portuguese alongside English. Sixteen have no history, sixteen contain observed use, and sixteen add switches to interruptions and between sibling activities. A seeded generator varies the tab order, neutral titles, shared fictional web hosts, and group sizes. The finished windows contain 116 distinct visible page and message bodies. No complete body matched those searched across 26 earlier training and evaluation source files. The windows reuse some authored passages in different combinations.

The evaluator receives only each window's tabs, native group list, and usage. The separate truth and role fields support scoring after the placements are recorded. The uncompressed JSON has SHA-256 `243e6c38abdf4fad5495d20148efb5bf9b946d516a0130eefca71c3858906c6a`. Run the verifier from the repository root to rebuild the cases in memory and compare them to their frozen bytes.

```sh
python3 tools/training/data/confirmation-blind-345/generate.py
```
