// Comet starts the per-user helper over stdio. Page data stays on this device.
(() => {
  const host = 'com.comettabarchive.tabcrew';
  let retryAfter = 0;
  const stats = {completed:0, unavailable:0};
  async function partition(rows, intent, onStart) {
    if (Date.now() < retryAfter || !globalThis.chrome?.runtime?.sendNativeMessage) return null;
    try {
      const tabs = rows.map(({tab, readableExcerpt}) => {
        const url = new URL(tab.url);
        const title = tab.title.slice(0,280);
        const excerpt = readableExcerpt?.replace(/\s+/g, ' ').trim().slice(0,180);
        return {title:excerpt ? title + ' — ' + excerpt : title, url:(url.origin + url.pathname).slice(0,180)};
      });
      await onStart?.(tabs.length);
      let locale = chrome.i18n.getUILanguage().split('-')[0];
      if (chrome.i18n.detectLanguage) {
        const detected = await chrome.i18n.detectLanguage(tabs.map(tab => tab.title).join(' ')).catch(() => null);
        const languages = (detected?.languages || []).filter(row => row.percentage >= 18 && ['en','es'].includes(row.language));
        if (languages.length) locale = languages.length > 1 ? 'mixed' : languages[0].language;
      }
      const answer = await chrome.runtime.sendNativeMessage(host, {
        tabs, locale, intent:(intent || '').slice(0,480)
      });
      if (!Array.isArray(answer?.labels) || answer.labels.length !== rows.length ||
          !answer.labels.every(id => Number.isInteger(id) && id >= 0 && id <= 9)) {
        stats.unavailable++;
        return null;
      }
      stats.completed++;
      return answer.labels;
    } catch (error) {
      if (/not found|not allowed|not registered|not supported/i.test(error.message)) retryAfter = Date.now() + 60000;
      stats.unavailable++;
      return null;
    }
  }
  globalThis.LocalTabCrew = {partition, stats};
})();
