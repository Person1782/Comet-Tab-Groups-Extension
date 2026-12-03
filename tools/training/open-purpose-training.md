# Training the open-purpose grouping model

Version 3.4.2 uses the existing local MiniLM encoder to compare a tab with the other pages actually open. It compares focused page text, complete titles and excerpts, and usage. A pair of uncommon projects can be distinct even when the broad classifier gives them the same name. When a proposed group crosses that boundary, the model considers supporting pages on both sides and the strength of alternative matches. The final email check also estimates the possibility that the relevant references have been closed.

## Data and model fitting

The new synthetic corpus has 1,670 pages. It combines 1,480 previously authored activity descriptions with 190 newly authored passages for 38 specific projects. Each fine-grained project has three independently worded references and two fictional messages. The task pairs include neighboring activities such as rehairing a violin bow and tuning a piano, and two different conservation projects in a museum. The fictional account and website names carry no project identity.

| Split | Purpose sources | Windows | Role |
| --- | ---: | ---: | --- |
| Author catalog training | 43 | 2,800 | Fit |
| Fine-project training | 16 | 1,800 | Fit |
| Author catalog development | 15 | 320 | Validation |
| Fine-project development | 22 | 420 | Validation |

Every window in a partition has a distinct collection of open pages. The generator reserves entire topics for development, varies the availability of references and includes windows with no activity history. All 22 fine-project development topics were written independently of the new training topics. The 15 reserved catalog topics were held out from this grouping-stage fit. An earlier broad classifier used that catalog.

The first ensemble fits 70 depth-four trees on 175,000 sampled tab pairs. Its sample covers all 4,600 new training windows plus 417 prior general-use training windows and 125 prior email training windows. Inputs include the two MiniLM representations, the similarity suggested by the previous model, the first-pass groups, local catalog confidence and shared neighbors. The training code gives related pairs and difficult examples a higher sampling probability and accounts for that probability in the loss.

The availability ensemble fits 60 depth-four trees on 208,438 possible thread-to-reference assignments. Its training set includes the first model's actual proposals and alternatives. A second pass through all 2,000 prior email training windows creates 4,000 counterfactuals. One removes the references for a single project. The other presents email and references from disjoint projects. Opener and switch evidence is limited to surviving tabs. The target reflects how many reference pages in the proposed cluster actually belong to the thread's project. The runtime weighs this evidence alongside support elsewhere in the window and the novelty of the topic. Its optional review preserves existing native project memberships and applies to windows of up to 72 eligible tabs.

## Reproducing the release

The repository stores the source descriptions, deterministic synthetic windows, and the compact sufficient training observations. Those observations contain the exact quantile bins, thresholds, target fractions, example weights and sampler state used in the fit. All observations come from fictional browsing windows. Fitting these models locally requires the pinned NumPy version in the training requirements. Run from the repository root.

```sh
work=$(mktemp -d)
python tools/training/generate_open_windows.py --output "$work/generated"
cmp "$work/generated/documents.jsonl.gz" tools/training/data/open/documents.jsonl.gz
python tools/training/train_open_purpose.py --audit-only
python tools/training/train_open_purpose.py --output "$work/purpose-open.js"
cmp "$work/purpose-open.js" vendor/minilm/purpose-open.js
```

The audit verifies input hashes, source-window coverage, whole-topic separation and the absence of repeated window contents within each split. The regenerated browser module has SHA-256 `5752d8ade7c832364cecb205fa190a3f55a54423d079351bb95ee09048f2c198`. [Training-data checksums and validation results](open-purpose-results.json).

On the 200 matched email validation windows, 1,980 email-to-reference links were correct, 58 were wrong and 98 were missed. In the unrelated-reference control, the model made 13 false links versus 15 with 3.4.1. The difficult 420-window fine-project development set had 82.85% precision and 58.06% recall for email-to-reference links. The different results across panels illustrate how much performance depends on project specificity and the available evidence.
