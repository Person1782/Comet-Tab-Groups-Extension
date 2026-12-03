(() => {
  const button = document.getElementById('sort-now');
  const feedback = document.getElementById('sort-feedback');
  const recent = document.getElementById('sort-recent');
  const list = document.getElementById('sort-results');
  let state = null;
  let sortingOnce = false;
  let updating = false;
  let revision = 0;

  async function request(action) {
    const response = await chrome.runtime.sendMessage({ type: 'project-sort', action });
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
    button.textContent = sortingOnce || state?.running ? 'Sorting…' : 'Sort all tabs';
  }

  function render(result) {
    state = result;
    renderControls();
    if (sortingOnce || state.running) feedback.textContent = 'Checking for project matches…';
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
    renderControls();
    feedback.textContent = 'Checking for project matches…';
    try {
      const result = await request('sortNow');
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
    if (area === 'session' && (changes.projectSortReport || changes.projectSortBusy)) refresh();
  });
  document.getElementById('refresh').addEventListener('click', refresh);
  renderControls();
  refresh();
})();
