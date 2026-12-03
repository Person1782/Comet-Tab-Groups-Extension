# Separating neighboring webpage projects

The local webpage scorer examines a proposed group of two to eight pages. It asks whether the pages form two internally coherent activities. It compares their on-device E5 vectors, terms in the titles and excerpts, opener relationships and switches. A group with an email or a protected existing project retains its established membership. When every proposed subgroup agrees on a familiar category and at least half the pages identify it, one strong matching page keeps the broader category together.

Training starts from simulated windows containing multiple tasks and from independently written pairs of related activities. The 28 additional tasks have three independently worded pages each. Twenty-two tasks contribute training passages and six remain reserved for calibration. Examples include espresso pump repair and coffee recipes, antenna matching and radio direction finding, and track starts and relay handoffs. Each training proposal has a known number of genuine and incorrect links across its candidate split.

Training fit 70 small decision trees. It used 18,753 proposals from the broader training sessions, 4,614 from the fine-topic sessions, 3,062 from the newly authored passages and 2,550 additional nearby-task proposals. Training weights the fine-topic and nearby-task samples more heavily. Calibration used 4,910 other proposals to choose how readily to split familiar and unfamiliar projects. None of the final scored browsing windows supplies training labels.

To refit the scorer, install the pinned dependencies in [train-requirements.txt](../train-requirements.txt) and run this from the repository root. It reads the bundled E5 encoder and fictional training files and runs entirely offline.

```sh
python tools/training/web-boundaries/train.py --work /tmp/comet-web-boundary-refit
```

The output is `parameters.json`. The verified refit reproduced all tree parameters and both thresholds exactly. [Authored training and calibration passages](sibling-projects.txt) · [Fitted parameters](parameters.json).
