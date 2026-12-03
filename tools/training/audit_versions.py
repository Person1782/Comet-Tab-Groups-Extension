"""Independently verify the effective windows, labels, split isolation and training coverage."""
import argparse
import collections
import gzip
import hashlib
import itertools
import json
from pathlib import Path
import unicodedata


def rows(path):
    with gzip.open(path, 'rt', encoding='utf-8') as stream:
        yield from map(json.loads, stream)


def digest(parts):
    return hashlib.sha256(json.dumps(parts, ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()


def normalize(text):
    return ' '.join(unicodedata.normalize('NFKC', text).casefold().split())


def require(condition, message):
    if not condition:
        raise ValueError(message)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--data', type=Path, default=Path(__file__).with_name('data'))
    parser.add_argument('--metrics', type=Path, help='Also verify optimizer/epoch coverage from this completed training run')
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    documents = {d['id']: d for d in rows(args.data / 'documents.jsonl.gz')}
    texts = {k: digest([normalize(d['title']), normalize(d['body'])]) for k, d in documents.items()}
    windows = {}
    expected_sizes = {'train': 10000, 'validation': 1000, 'test': 1000}
    by_split = {s: {'docs': set(), 'texts': set(), 'windows': set(), 'partitions': set(), 'purpose_combinations': set(),
                    'ids': set(), 'purposes': collections.Counter()} for s in expected_sizes}
    label_maps = {}
    rare = collections.Counter()
    for row in rows(args.data / 'versions.jsonl.gz'):
        version, split, tabs = row['versionId'], row['split'], row['tabs']
        require(version not in windows and split in by_split, f'{version}: invalid ID or split')
        require(len(tabs) == len(set(tabs)) and all(documents[k]['split'] == split for k in tabs),
                f'{version}: duplicate or cross-split tab')
        assigned = {}
        clusters = []
        for group in row['groups']:
            purpose, members = group['purpose'], group['tabs']
            require(purpose and len(members) >= 2, f'{version}: underspecified group')
            by_split[split]['purposes'][purpose] += 1
            for k in members:
                require(k in tabs and k not in assigned, f'{version}: overlapping or missing membership')
                source = documents[k]['projectId']
                normalized = 'math' if source in ('calculus', 'algebra', 'statistics') else source
                require(not source or normalized == purpose, f'{version}: label contradicts document {k}')
                rare['context-dependent memberships'] += int(source is None)
                assigned[k] = purpose
            clusters.append(sorted(texts[k] for k in members))
        require(len(set(assigned.values())) == len(clusters), f'{version}: duplicate purpose groups')
        missing = set(tabs) - set(assigned)
        require(missing == set(row['distractors']) and len(missing) == len(row['distractors']), f'{version}: invalid distractors')
        require(set(row['contextual']) == {k for k in assigned if documents[k]['projectId'] is None},
                f'{version}: wrong context-dependent membership metadata')
        clusters.extend([texts[k]] for k in missing)
        activity = row['activity']
        require(set(activity['visits']) <= set(tabs) and set(activity['lastAccessMinutes']) == set(tabs) and
                all(v >= 0 for v in [*activity['visits'].values(), *activity['lastAccessMinutes'].values()]),
                f'{version}: activity references a foreign tab')
        parents = set()
        switches_to_purpose = collections.defaultdict(collections.Counter)
        for edge in activity['edges']:
            a, b = edge['a'], edge['b']
            require(a in tabs and b in tabs and a != b and edge['switches'] >= 0,
                    f'{version}: inconsistent activity edge')
            if edge['opener']:
                require(b not in parents, f'{version}: duplicate opener')
                parents.add(b)
            switches_to_purpose[a][assigned.get(b)] += edge['switches']
            switches_to_purpose[b][assigned.get(a)] += edge['switches']
        for k in row['contextual']:
            require(switches_to_purpose[k][assigned[k]] >= 4, f'{version}: weak behavioral anchor for opaque document')
        # Deliberately omit even the host. To count as different, windows must
        # differ in actual title/body contents before considering order, labels
        # and all behavioral data. Hash multisets to preserve tab multiplicity.
        record = by_split[split]
        record['docs'].update(tabs)
        record['texts'].update(texts[k] for k in tabs)
        record['ids'].add(version)
        record['windows'].add(digest(sorted(texts[k] for k in tabs)))
        record['partitions'].add(digest(sorted(clusters)))
        record['purpose_combinations'].add(tuple(sorted(set(assigned.values()))))
        windows[version] = split
        label_maps[version] = {k: assigned.get(k) for k in tabs}

    pairs_per_version = collections.defaultdict(collections.Counter)
    prior_pairs = {tuple(sorted((row['a'], row['b']))) for row in rows(args.data / 'pairs.jsonl.gz')}
    generated_pairs = set()
    for row in rows(args.data / 'versions-pairs.jsonl.gz'):
        v, a, b = row['versionId'], row['a'], row['b']
        assigned = label_maps[v]
        require(windows[v] == row['split'] and a != b and a in assigned and b in assigned, f'{v}: bad pair endpoints')
        answer = int(assigned[a] is not None and assigned[a] == assigned[b])
        require(row['label'] == answer, f'{v}: wrong pair label for {a}/{b}')
        require(documents[a]['projectId'] is not None and documents[b]['projectId'] is not None,
                f'{v}: purely behavioral label used for text training')
        pair = tuple(sorted((a, b)))
        require(pair not in prior_pairs and pair not in generated_pairs, f'{v}: repeated or previously used sampled pair')
        generated_pairs.add(pair)
        pairs_per_version[v][answer] += 1
    for v in windows:
        require(pairs_per_version[v] == {0: 6, 1: 6}, f'{v}: expected six distinct positive and negative samples')

    overlap = {}
    for a, b in itertools.combinations(by_split, 2):
        counts = {key: len(by_split[a][key] & by_split[b][key]) for key in ('docs', 'texts', 'windows', 'partitions', 'purpose_combinations')}
        require(not any(counts.values()), f'{a}/{b}: split leakage {counts}')
        overlap[f'{a}/{b}'] = counts
    result = {'fingerprint': 'SHA-256 of sorted NFKC casefolded title/body digests; excludes order, IDs, host and usage',
              'splits': {}, 'overlap_between_splits': overlap, 'previous_corpus_sampled_pair_overlap': 0,
              'context_dependent_memberships': rare['context-dependent memberships']}
    for split, r in by_split.items():
        n = expected_sizes[split]
        require(len(r['ids']) == len(r['windows']) == len(r['partitions']) == len(r['purpose_combinations']) == n,
                f'{split}: effective duplicate or wrong window count')
        result['splits'][split] = {'effective_windows': n, 'distinct_labeled_partitions': len(r['partitions']),
            'distinct_unordered_purpose_combinations':len(r['purpose_combinations']),
            'tab_ids': len(r['docs']), 'unique_title_body_combinations': len(r['texts']),
            'training_or_evaluation_pairs': 12*n, 'purposes': len(r['purposes']),
            'min_windows_per_purpose': min(r['purposes'].values()), 'max_windows_per_purpose': max(r['purposes'].values()),
            'sorted_version_ids_sha256': hashlib.sha256(('\n'.join(sorted(r['ids'])) + '\n').encode()).hexdigest()}
    if args.metrics:
        metrics = json.loads(args.metrics.read_text())
        for name in ('documents.jsonl.gz', 'pairs.jsonl.gz', 'challenge.jsonl.gz', 'versions.jsonl.gz', 'versions-pairs.jsonl.gz'):
            require(metrics['corpus_file_sha256'][name] == hashlib.sha256((args.data / name).read_bytes()).hexdigest(),
                    f'Training input hash differs for {name}')
        for split, report in result['splits'].items():
            coverage = metrics['scenario_coverage'][split]
            require(coverage['version_count'] == report['effective_windows'] and
                    coverage['sorted_version_ids_sha256'] == report['sorted_version_ids_sha256'] and
                    coverage['pairs'] == coverage['unique_unordered_pairs'] == report['training_or_evaluation_pairs'] and
                    coverage['unique_window_documents'] == report['tab_ids'], f'{split}: trainer coverage mismatch')
        train = result['splits']['train']
        epochs = metrics['training_epochs']
        require(1 <= metrics['selected_epoch'] <= len(epochs), 'Selected epoch is missing')
        for index, epoch in enumerate(epochs, 1):
            require(epoch['epoch'] == index and epoch['versions_consumed'] == train['effective_windows'] and
                    epoch['sorted_version_ids_sha256'] == train['sorted_version_ids_sha256'] and
                    epoch['pair_observations'] == train['training_or_evaluation_pairs'], 'Incomplete training epoch')
        result['training_verified'] = {'epochs': len(epochs), 'versions_each_epoch': train['effective_windows'],
                                       'scenario_pairs_each_epoch': train['training_or_evaluation_pairs'],
                                       'scenario_pair_observations': sum(epoch['pair_observations'] for epoch in epochs)}
    rendered = json.dumps(result, indent=2, sort_keys=True) + '\n'
    if args.output:
        args.output.write_text(rendered)
    else:
        print(rendered, end='')


if __name__ == '__main__':
    main()
