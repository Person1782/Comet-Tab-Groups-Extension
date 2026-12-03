# Local tab grouping training data

This is an authored, synthetic benchmark for deciding whether two open tabs support the same activity. A document represents a tab with a visible title and short body excerpt. The corpus contains no browsing history, captured webpages, user records or content from anyone's open tabs. Product and website names are illustrative. Generation and model training run separately from the extension.

| Partition | Tab records | Labeled pairs |
| --- | ---: | ---: |
| Training | 14,728 | 147,520 |
| Validation | 2,948 | 29,594 |
| Test | 2,948 | 29,596 |
| Independently written challenge | 54 | 100 |

The first three partitions have 206,395 distinct unordered pairs of tab IDs. The 206,710 labeled examples include 315 pairs evaluated twice with different simulated usage. There are 103,355 positive and 103,355 negative examples. An audit found 100,620 positive examples across different hosts and 29,299 negatives on the same host. The independent challenge contains 30 positive and 70 negative pairs across 12 mixed browsing scenarios.

## What “together” means

The 46 generated purposes cover school subjects, assigned and recreational reading, a book club, three team sports and swimming, extracurricular projects, hackathons and other events, shopping, cooking, gardening, travel, outdoor activities, games, films, software development, job hunting, research and personal budgeting. Distinct shopping purposes include groceries, clothing, home furnishings, electronics and gifts. Parts and gear purchased for an extracurricular activity belong with that activity when the available evidence supports it.

A single website can support many purposes. A Luma page may be a hackathon, a club meeting or a concert. Two Amazon camera listings can serve different projects. A purchase with clear evidence of its purpose can match a project notebook even when the two pages share few words. The independent challenge tests these distinctions with separately authored prose, including school English vs holiday reading, a robot lift vs sailing rigging, athletic spikes vs everyday sneakers, and historical research vs browser history.

## Records

All files in `data/` use UTF-8 JSON Lines compressed with gzip.

- `documents.jsonl.gz` indexes tabs by `id`. Records have `split`, `title`, `body`, `text`, `host`, `category`, `projectId` and `pageType`. The encoder input is `text`, which joins naturally visible title and body. The labels and record identifiers are kept out of this input.
- `pairs.jsonl.gz` indexes two documents with `a` and `b`. Each row gives its split, binary label, example kind and simulated usage (`switches` and `opener`). The pairs remain within one split.
- `challenge.jsonl.gz` contains the independent hand-written pair labels. Its documents are indexed with `split: "challenge"` in the documents file.
- `counts.json` contains exact counts and SHA-256 digests of the uncompressed JSONL streams.

For `behavior_ambiguous`, the same supply page and anchor appear twice with different usage evidence and opposite grouping labels. A generic cord or roll of tape has several plausible uses. These scenarios belong in activity-aware evaluation. Exclude them when scoring or optimizing an encoder on text alone.

## Generation and evaluation limits

Run `python3 tools/training/generate_corpus.py` from the repository root with a standard Python 3 installation. The generator uses a fixed random seed and writes gzip headers without timestamps. The topic and product inventories are in `corpus_catalog.py`. Each purpose has distinct train, validation and test vocabulary. Each partition also has its own entities and headline and sentence frames. Hosts overlap deliberately. Entire destinations such as Amazon, Google Docs or Luma should remain uninformative without more context.

The generator mixes document types, hosts, generic vs descriptive headlines, two subject details and phrasings. It chooses negatives from the same host, wider domain, page style and random other purposes. All four partitions contain different full texts across split boundaries. In the test partition, two short generic titles with an event-registration fragment each appear in two different activities. These four records have insufficient text to recover their purpose and remain in the held-out benchmark.

The texts are shorter and much more regular than real webpages. The usages are simulated and the 46 purposes have balanced representation by construction. Passing this benchmark measures generalization within the represented vocabulary, not grouping accuracy for an individual person's browsing. The evaluation challenge is small and English-language. It is useful for spotting mistakes on deliberately confusing cases, alongside native browser tests that exercise the complete sorter.

## Browsing windows for the second training run

A *version* is one synthetic browsing window with an explicit set of open documents, expected tab groups, distractors and simulated usage. The 10,000 training versions are separate from the 2,000 held-out versions.

| Window split | Distinct versions | Document IDs used | Tabs per window | Positive pairs | Negative pairs |
| --- | ---: | ---: | ---: | ---: | ---: |
| Training | 10,000 | 14,713 | 9–31 | 60,000 | 60,000 |
| Validation | 1,000 | 2,920 | 10–31 | 6,000 | 6,000 |
| Test | 1,000 | 2,922 | 9–32 | 6,000 | 6,000 |

Every window has three to six intended groups and one to three single-purpose distractors. A freshly opened window may also contain an ambiguous supply page with insufficient browsing evidence. Course topics in algebra, calculus and statistics map to the broader Math group. School English, assigned reading and outside reading retain distinct purposes.

Even after ignoring tab order, activity and version IDs, all 12,000 tab sets are different. The combinations of intended group purposes are also unique across the 12,000 windows. The generator builds each window around plausible neighboring tasks, such as a hackathon and a developer meetup, a team uniform and everyday clothing, or grocery shopping and planning dinner. It adds concurrent tasks and draws documents from that partition's original inventory. This reuses the already-authored synthetic documents and introduces new windows, grouping decisions and activity traces. The new data does not represent 12,000 users or recordings of real sessions.

Each version supplies six positive and six negative text-resolvable pairs. Every intended group contributes at least one positive example. One negative in every window comes from two tabs on the same host selected for different, plausibly confusable purposes. Other negatives include distractors, adjacent subjects and pages in the same format. Each positive or negative document pair occurs once across the version files, and these pairs are distinct from all pairs in the original corpus. Document identities do not cross partitions.

The usage trace simulates a fresh window, an active focused session, task switching, or a return after a break. Trace data includes visit counts, minutes since the page was seen, counted switches and simulated opener links. An opener edge runs from the opening tab `a` to the child tab `b`. A child has at most one opener. Generic materials can join an activity if the simulated user repeatedly switches to a relevant reference. These placements are marked `contextual` and kept out of the text-only pair rows. Comparisons of full windows can use their activity evidence.

The compressed files under `data/` contain the following records.

- `versions.jsonl.gz` stores `versionId`, `split`, tab IDs in display order, groups with both a readable label and a canonical purpose, ungrouped distractors, context-dependent tabs and the activity trace. Each window's signature is the SHA-256 of its sorted tab IDs encoded as a compact JSON list followed by a newline.
- `versions-pairs.jsonl.gz` stores the twelve pairs contributed by each version, each labeled with the source `versionId`, the two document IDs, binary label, sample kind and observed activity between these tabs.
- `versions-counts.json` records the generation seed, source-document checksum, per-split distributions and uncompressed SHA-256 digests for both new streams.

Run `python3 tools/training/generate_versions.py` to reproduce the files. Use `--output /path/to/empty-folder` for an independent reproduction. Validation and test reuse familiar categories, so their scores measure composition and language generalization within this scenario inventory. New subjects, realistic private profiles and long-term browsing patterns require separate evaluation.
