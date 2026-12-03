// A dedicated worker can be terminated even if the GPU stops responding.
(() => {
  let engine;
  let flight;
  let idleTimer;
  function stop() {
    clearTimeout(idleTimer);
    engine?.terminate();
    engine = undefined;
  }
  function finish(answer) {
    if (!flight) return;
    const request = flight;
    flight = undefined;
    clearTimeout(request.timeout);
    request.respond(answer);
  }
  function worker() {
    if (engine) return engine;
    engine = new Worker(chrome.runtime.getURL('qwen-engine.mjs'), { type: 'module' });
    engine.onmessage = ({ data }) => {
      if (!flight || data?.id !== flight.id) return;
      finish(data.answer);
      idleTimer = setTimeout(stop, 45000);
    };
    engine.onerror = () => {
      stop();
      finish({ failure: 'worker-failed' });
    };
    return engine;
  }
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (
      message?.to !== 'qwen-host' ||
      sender.id !== chrome.runtime.id ||
      sender.tab ||
      (sender.url && sender.url !== chrome.runtime.getURL('worker.js'))
    )
      return;
    if (flight || !Number.isFinite(message.budget)) {
      respond({ failure: 'unavailable' });
      return;
    }
    clearTimeout(idleTimer);
    try {
      const timeout = setTimeout(
        () => {
          stop();
          finish({ failure: 'time-budget' });
        },
        Math.min(75000, Math.max(100, message.budget))
      );
      flight = { id: message.id, respond, timeout };
      worker().postMessage({ id: message.id, query: message.query, refs: message.refs });
    } catch {
      stop();
      finish({ failure: 'worker-unavailable' });
    }
    return true;
  });
})();
