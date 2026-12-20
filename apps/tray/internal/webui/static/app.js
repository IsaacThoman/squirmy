(() => {
  const $ = (id) => document.getElementById(id);
  const MAX_LOGS = 200;
  let logs = [];
  let logsLoaded = false;
  let logsFetching = false;
  let logsFetchSeq = 0;
  let recoveryVisible = false;
  let redirected = false;

  function safeNextPath() {
    const raw = (new URLSearchParams(location.search).get('next') || '').trim();
    if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) return '';
    return raw;
  }

  const nextPath = safeNextPath();

  const STATE_META = {
    starting_pg: ['Starting database…', 'badge-boot', 'Initializing local database…'],
    starting_server: ['Starting Squirmy server…', 'badge-boot', 'Launching server and waiting for readiness…'],
    stopping: ['Stopping…', 'badge-stop', 'Shutting down Squirmy cleanly…'],
    running: ['Running', 'badge-ok', 'Squirmy is ready. Opening now…'],
    stopped: ['Stopped', 'badge-stop', 'Squirmy is stopped. Start the server or inspect logs below.'],
    error: ['Error', 'badge-err', 'Squirmy failed to start. Review the error and logs below.'],
  };

  function targetURL(snap) {
    const base = (snap.localUrl || '').replace(/\/+$/, '');
    return base ? base + nextPath : '';
  }

  function mergeLogs(existing, incoming) {
    const bySeq = new Map();
    const unkeyed = [];
    for (const list of [existing, incoming]) {
      for (const entry of list) {
        if (!entry) continue;
        if (typeof entry.seq === 'number') {
          bySeq.set(entry.seq, entry);
        } else {
          unkeyed.push(entry);
        }
      }
    }
    const ordered = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
    return ordered.concat(unkeyed).slice(-MAX_LOGS);
  }

  function appendLog(entry) {
    if (!entry) return;
    if (typeof entry.seq === 'number') {
      const idx = logs.findIndex((e) => e && e.seq === entry.seq);
      if (idx >= 0) {
        logs[idx] = entry;
        return;
      }
    }
    logs.push(entry);
    if (logs.length > MAX_LOGS) logs.shift();
  }

  function renderLogs() {
    const filter = $('log-filter').value;
    const view = $('log-view');
    const lines = logs
      .filter((e) => filter === 'all' || e.source === filter)
      .slice(-MAX_LOGS)
      .map((e) => `${(e.timestamp || '').replace('T', ' ').replace('Z', '')} [${e.source}] ${e.message}`);
    view.textContent = lines.length ? lines.join('\n') : 'No log entries yet.';
    view.scrollTop = view.scrollHeight;
  }

  async function loadRecentLogs() {
    if (logsFetching) return;
    const seq = ++logsFetchSeq;
    logsFetching = true;
    renderLogs();
    try {
      const res = await fetch('/api/logs?source=all&limit=200', { credentials: 'same-origin' });
      if (!res.ok || seq !== logsFetchSeq) return;
      const data = await res.json();
      if (seq !== logsFetchSeq) return;
      logsLoaded = true;
      const fetched = Array.isArray(data.items) ? data.items : [];
      logs = mergeLogs(fetched, logs);
      renderLogs();
    } catch {
      // Keep any logs already received via SSE visible.
    } finally {
      if (seq === logsFetchSeq) logsFetching = false;
    }
  }

  function applySnapshot(snap) {
    const [label, cls, subtitle] = STATE_META[snap.state] || STATE_META.stopped;
    const badge = $('badge');
    badge.className = 'badge ' + cls;
    $('badge-text').textContent = label;
    $('subtitle').textContent = subtitle;

    const errBox = $('error-box');
    if (snap.lastError) {
      errBox.textContent = snap.lastError;
      errBox.classList.remove('hidden');
    } else {
      errBox.textContent = '';
      errBox.classList.add('hidden');
    }

    const url = targetURL(snap);
    const openBtn = $('open-now');
    if (snap.state === 'running' && url) {
      openBtn.href = url;
      openBtn.classList.remove('hidden');
      recoveryVisible = false;
      logsFetchSeq++;
      logsFetching = false;
      $('recovery').classList.add('hidden');
      if (!redirected) {
        redirected = true;
        window.location.replace(url);
      }
      return;
    }

    openBtn.classList.add('hidden');
    const showRecovery = snap.state === 'error' || snap.state === 'stopped';
    const wasVisible = recoveryVisible;
    recoveryVisible = showRecovery;
    $('recovery').classList.toggle('hidden', !showRecovery);
    if (!showRecovery) {
      // Invalidate any in-flight recovery fetch so it cannot overwrite newer SSE logs.
      logsFetchSeq++;
      logsFetching = false;
      return;
    }
    if (!wasVisible || !logsLoaded) {
      loadRecentLogs();
    } else {
      renderLogs();
    }
  }

  async function postAction(path) {
    const res = await fetch(path, { method: 'POST', credentials: 'same-origin' });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      const msg = (data.error && data.error.message) || `Request failed (${res.status})`;
      $('error-box').textContent = msg;
      $('error-box').classList.remove('hidden');
    }
  }

  $('btn-start').addEventListener('click', () => postAction('/api/server/start'));
  $('btn-logs').addEventListener('click', () => postAction('/api/open/logs'));
  $('btn-data').addEventListener('click', () => postAction('/api/open/data'));
  $('log-filter').addEventListener('change', renderLogs);

  async function init() {
    try {
      const res = await fetch('/api/status', { credentials: 'same-origin' });
      if (res.status === 401) {
        $('badge').className = 'badge badge-err';
        $('badge-text').textContent = 'Session expired';
        $('subtitle').textContent = 'Open Squirmy from the system tray icon to authenticate.';
        return;
      }
      if (res.ok) applySnapshot(await res.json());
    } catch {
      $('badge').className = 'badge badge-err';
      $('badge-text').textContent = 'Disconnected';
      $('subtitle').textContent = 'Could not reach the local Squirmy supervisor.';
      return;
    }

    const es = new EventSource('/api/events');
    es.addEventListener('status', (ev) => {
      try { applySnapshot(JSON.parse(ev.data)); } catch {}
    });
    es.addEventListener('log', (ev) => {
      try {
        appendLog(JSON.parse(ev.data));
        if (!$('recovery').classList.contains('hidden')) renderLogs();
      } catch {}
    });
  }

  init();
})();
