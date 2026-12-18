(() => {
  const button = document.getElementById('sort-now');
  const feedback = document.getElementById('sort-feedback');
  const progressBar = document.getElementById('sort-progress');
  const stage = document.getElementById('sort-stage');
  const step = document.getElementById('sort-step');
  const elapsed = document.getElementById('sort-elapsed');
  const recent = document.getElementById('sort-recent');
  const list = document.getElementById('sort-results');
  const prompt = document.getElementById('sort-prompt');
  let promptLoaded = false;
  let state = null;
  let sortingOnce = false;
  let updating = false;
  let revision = 0;
  let windowId;
  let clock;

  async function request(action, data = {}) {
    const current = await chrome.windows.getCurrent();
    if (!Number.isInteger(current?.id) || current.id < 0 || current.incognito) {
      throw new Error('Open the sidebar in a regular browser window.');
    }
    windowId = current.id;
    const response = await chrome.runtime.sendMessage({ type: 'project-sort', action, windowId, ...data });
    if (!response?.ok) throw new Error(response?.error || 'Reopen the sidebar to reconnect to the organizer.');
    // An unpacked update can open the new sidebar while the old background
    // worker is still running. Replace it before enabling on-demand sorting.
    if (action === 'status' && response.result?.scope !== 'window') {
      if (!updating) {
        updating = true;
        chrome.runtime.reload();
      }
      throw new Error('Updating the tab organizer…');
    }
    return response.result;
  }

  function showProgress(update) {
    if (clock) clearInterval(clock);
    clock = undefined;
    const label = update?.label || 'Starting sort';
    step.textContent = label;
    elapsed.textContent = '';
    progressBar.value = update?.percent || 0;
    feedback.textContent = update?.message || 'Finding tabs in this window…';
    progressBar.setAttribute('aria-valuetext', `${label}. ${feedback.textContent}`);
    if (!update?.startedAt || update.percent === 100) return;
    // A native model request has no intermediate completion count. Show
    // measured time on the current operation while waiting for its response.
    function tick() {
      const seconds = Math.floor((Date.now() - update.startedAt) / 1000);
      elapsed.textContent = seconds > 0 ? `${seconds}s elapsed` : '';
    }
    tick();
    clock = setInterval(tick, 1000);
  }

  function renderControls() {
    button.disabled = !state || sortingOnce || Boolean(state.running);
    prompt.disabled = button.disabled;
    const sorting = sortingOnce || Boolean(state?.running && !state.otherWindow);
    button.textContent = sorting ? 'Sorting…' : 'Sort tabs';
    stage.hidden = !sorting;
    progressBar.hidden = !sorting;
    if (!sorting && clock) {
      clearInterval(clock);
      clock = undefined;
    }
  }

  function render(result) {
    state = result;
    if (!promptLoaded) {
      prompt.value = state.prompt || '';
      promptLoaded = true;
    }
    renderControls();
    if (state.otherWindow) feedback.textContent = 'Sorting another window. You can sort here when it finishes.';
    else if (state.running) showProgress(state.stage);
    else if (!sortingOnce) feedback.textContent = state.summary || '';
    if (state.running || sortingOnce) {
      recent.hidden = true;
      return;
    }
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
    ++revision;
    sortingOnce = true;
    recent.hidden = true;
    renderControls();
    showProgress();
    try {
      const result = await request('sortNow', {prompt: prompt.value});
      ++revision;
      sortingOnce = false;
      render(result);
    } catch (error) {
      ++revision;
      state.running = false;
      feedback.textContent = error.message;
    } finally {
      sortingOnce = false;
      renderControls();
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'session') return;
    const update = changes.projectSortProgress?.newValue;
    if (update && update.windowId === windowId && state) {
      ++revision;
      render({...state, running:true, otherWindow:false, stage:update});
    } else if (changes.projectSortBusy) refresh();
  });
  document.getElementById('refresh').addEventListener('click', refresh);
  renderControls();
  refresh();
})();
