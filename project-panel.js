(() => {
  const button = document.getElementById('sort-now');
  const feedback = document.getElementById('sort-feedback');
  const progressBar = document.getElementById('sort-progress');
  const recent = document.getElementById('sort-recent');
  const list = document.getElementById('sort-results');
  const prompt = document.getElementById('sort-prompt');
  let promptLoaded = false;
  let state = null;
  let sortingOnce = false;
  let updating = false;
  let revision = 0;

  async function request(action, data = {}) {
    const response = await chrome.runtime.sendMessage({ type: 'project-sort', action, ...data });
    if (!response?.ok) throw new Error(response?.error || 'Reopen the sidebar to reconnect to the organizer.');
    // An unpacked update can open the new sidebar while the old background
    // worker is still running. Replace it before enabling on-demand sorting.
    if (action === 'status' && typeof response.result?.enabled === 'boolean') {
      if (!updating) {
        updating = true;
        chrome.runtime.reload();
      }
      throw new Error('Updating the tab organizer…');
    }
    return response.result;
  }

  function renderControls() {
    button.disabled = !state || sortingOnce || Boolean(state.running);
    prompt.disabled = button.disabled;
    const sorting = sortingOnce || Boolean(state?.running);
    button.textContent = sorting ? 'Sorting…' : 'Sort all tabs';
    progressBar.hidden = !sorting;
    if (state?.running) progressBar.value = state.progressPercent || 0;
  }

  function render(result) {
    state = result;
    if (!promptLoaded) {
      prompt.value = state.prompt || '';
      promptLoaded = true;
    }
    renderControls();
    if (sortingOnce || state.running) feedback.textContent = state.progress || 'Checking open windows…';
    else feedback.textContent = state.summary || '';
    const matches = state.assignments || [];
    list.replaceChildren();
    for (const match of matches) {
      const item = document.createElement('li');
      const project = document.createElement('strong');
      project.textContent = match.project;
      item.append(project, document.createTextNode([match.tabTitle, match.reason].filter(Boolean).join(' · ')));
      list.append(item);
    }
    recent.hidden = !matches.length;
  }

  async function refresh() {
    const read = ++revision;
    try {
      const result = await request('status');
      if (read === revision) render(result);
    } catch (error) {
      if (read === revision) feedback.textContent = error.message;
    }
  }

  button.addEventListener('click', async () => {
    if (!state || state.running || sortingOnce) return;
    sortingOnce = true;
    progressBar.value = 0;
    renderControls();
    feedback.textContent = state.progress || 'Checking open windows…';
    try {
      const result = await request('sortNow', {prompt: prompt.value});
      ++revision;
      sortingOnce = false;
      render(result);
    } catch (error) {
      feedback.textContent = error.message;
    } finally {
      sortingOnce = false;
      renderControls();
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && (changes.projectSortReport || changes.projectSortBusy || changes.projectSortProgress)) refresh();
  });
  document.getElementById('refresh').addEventListener('click', refresh);
  renderControls();
  refresh();
})();
