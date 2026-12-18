importScripts('background.js', 'vendor/minilm/purpose-head.js', 'vendor/minilm/purpose-broad.js', 'vendor/minilm/purpose-metric.js', 'vendor/minilm/purpose-decoder.js',
  'vendor/minilm/purpose-semantic-check.js', 'vendor/minilm/purpose-open.js', 'vendor/minilm/purpose-boundary.js', 'vendor/minilm/purpose-concrete.js', 'vendor/minilm/purpose-mail-groups.js', 'vendor/minilm/purpose-contrast.js', 'vendor/minilm/public-tab-affinity.js', 'vendor/minilm/topic-affinity.js', 'vendor/minilm/reviewed-tab-examples.js', 'public-tab-affinity.js', 'vendor/minilm/window-review.js', 'tabcrew-client.js', 'concrete-projects.js', 'project-model.js', 'vendor/ort/ort.wasm.min.js', 'local-semantic.js', 'vendor/e5/tokenizer.js', 'vendor/e5/secondary.js', 'vendor/bergamot/runtime.js', 'local-translation.js', 'page-content.js', 'group-titles.js', 'interest-groups.js', 'qwen-client.js', 'sorting-instructions.js', 'project-sorter.js');

// Share the archive's write queue only while changing native groups. The model
// can score tabs while the archive handles unrelated reads and snapshots.
ProjectSorter.install({
  applySafely: (operation) => enqueue(operation),
  language: LocalTabLanguage,
  pageContent: LocalPageContent.create({api: chrome})
});
