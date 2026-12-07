(() => {
  const $ = (id) => document.getElementById(id);

  let currentStatus = null;
  let currentConfig = null;
  let onboardFolders = [];
  let advFolders = [];
  let logEntries = [];
  let activeLogFilter = 'all';
  let eventSource = null;
  let onboardingBooting = false;

  const toast = (msg) => {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove('show'), 3200);
  };

  async function api(path, opts = {}) {
    const headers = Object.assign({}, opts.headers || {});
    if (opts.body && !(opts.body instanceof FormData) && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    const resp = await fetch(path, {
      credentials: 'same-origin',
      ...opts,
      headers,
    });
    const ct = resp.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await resp.json() : await resp.text();
    if (!resp.ok) {
      const msg = data?.error?.message || (typeof data === 'string' ? data : `Request failed (${resp.status})`);
      throw new Error(msg);
    }
    return data;
  }

  function formatBytes(n) {
    if (!n || n <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let idx = 0;
    let v = n;
    while (v >= 1024 && idx < units.length - 1) {
      v /= 1024;
      idx++;
    }
    return `${v < 10 && idx > 0 ? v.toFixed(1) : Math.round(v)} ${units[idx]}`;
  }

  function stateLabel(state) {
    switch (state) {
      case 'running': return ['Running', 'pill-ok'];
      case 'starting_pg': return ['Starting DB…', 'pill-warn'];
      case 'starting_server': return ['Starting…', 'pill-warn'];
      case 'stopping': return ['Stopping…', 'pill-warn'];
      case 'error': return ['Error', 'pill-err'];
      default: return ['Stopped', 'pill-neutral'];
    }
  }

  function relayPillInfo(st) {
    if (!st) return ['Disconnected', 'pill-neutral'];
    switch (st.state) {
      case 'connected': return ['Connected', 'pill-ok'];
      case 'connecting': return ['Connecting…', 'pill-warn'];
      case 'error': return ['Error', 'pill-err'];
      default: return ['Disconnected', 'pill-neutral'];
    }
  }

  function renderFolderList(containerId, list, onChange) {
    const el = $(containerId);
    el.innerHTML = '';
    if (!list.length) {
      el.innerHTML = '<div class="muted small">No folders added yet. You can also add library folders later inside Squirmy.</div>';
      return;
    }
    list.forEach((item, idx) => {
      const row = document.createElement('div');
      row.className = 'folder-item';

      const pathSpan = document.createElement('span');
      pathSpan.className = 'folder-path';
      pathSpan.textContent = item.path;

      const right = document.createElement('div');
      right.className = 'row gap-sm';

      const sel = document.createElement('select');
      sel.className = 'select';
      sel.innerHTML = '<option value="readonly">Read-only</option><option value="managed">Managed</option>';
      sel.value = item.managed ? 'managed' : 'readonly';
      sel.addEventListener('change', () => {
        item.managed = sel.value === 'managed';
        onChange();
      });

      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'btn btn-ghost btn-sm';
      rm.textContent = 'Remove';
      rm.addEventListener('click', () => {
        list.splice(idx, 1);
        renderFolderList(containerId, list, onChange);
        onChange();
      });

      right.append(sel, rm);
      row.append(pathSpan, right);
      el.append(row);
    });
  }

  function applyStatus(snap) {
    currentStatus = snap;

    const showOnboarding = !snap.onboarded || onboardingBooting;
    $('onboarding-root').classList.toggle('hidden', !showOnboarding);
    $('dashboard-root').classList.toggle('hidden', showOnboarding);

    // Update onboarding boot steps if active.
    if (onboardingBooting) {
      const pgEl = $('step-pg');
      const srvEl = $('step-server');
      const rdyEl = $('step-ready');
      pgEl.className = 'boot-step';
      srvEl.className = 'boot-step';
      rdyEl.className = 'boot-step';

      if (snap.state === 'starting_pg') {
        pgEl.classList.add('active');
      } else if (snap.state === 'starting_server') {
        pgEl.classList.add('done');
        srvEl.classList.add('active');
      } else if (snap.state === 'running') {
        pgEl.classList.add('done');
        srvEl.classList.add('done');
        rdyEl.classList.add('done');
        $('ob-open-app').disabled = false;
      }
      const errBox = $('ob-boot-error');
      if (snap.state === 'error' && snap.lastError) {
        errBox.textContent = snap.lastError;
        errBox.classList.remove('hidden');
      } else {
        errBox.classList.add('hidden');
      }
    }

    // Sidebar & global status
    $('sb-version').textContent = snap.appVersion ? `v${snap.appVersion}` : 'dev';
    const [label, cls] = stateLabel(snap.state);
    const pill = $('global-status-pill');
    pill.textContent = label;
    pill.className = `pill ${cls}`;

    // Overview cards
    $('ov-server-state').textContent = label;
    $('ov-server-meta').textContent = snap.state === 'running' ? snap.localUrl : `Port ${snap.serverPort}`;
    $('ov-db-state').textContent = snap.externalDb ? 'External' : (snap.postgresRunning ? 'Running' : 'Stopped');
    $('ov-db-meta').textContent = snap.externalDb
      ? 'Using configured DATABASE_URL'
      : (snap.postgresPort ? `Embedded PG17 on 127.0.0.1:${snap.postgresPort}` : 'Embedded PostgreSQL 17');

    const [rLabel, rCls] = relayPillInfo(snap.relayStatus);
    $('ov-relay-state').textContent = snap.relayEnabled ? rLabel : 'Off';
    $('ov-relay-meta').textContent = snap.publicUrl || (snap.relayEnabled ? 'Waiting for tunnel…' : 'Local network only');

    $('btn-start').disabled = snap.state === 'running' || snap.state === 'starting_pg' || snap.state === 'starting_server';
    $('btn-stop').disabled = snap.state === 'stopped' || snap.state === 'stopping';
    $('btn-open-squirmy').disabled = snap.state !== 'running';

    const ovErr = $('overview-error');
    if (snap.lastError) {
      ovErr.textContent = snap.lastError;
      ovErr.classList.remove('hidden');
    } else {
      ovErr.classList.add('hidden');
    }

    $('overview-setup-banner').classList.toggle('hidden', !(snap.state === 'running' && snap.setupRequired));

    // Disk usage
    if (snap.diskUsage) {
      $('du-db').textContent = formatBytes(snap.diskUsage.databaseBytes);
      $('du-art').textContent = formatBytes(snap.diskUsage.artworkBytes);
      $('du-transcodes').textContent = formatBytes(snap.diskUsage.transcodesBytes);
      $('du-backups').textContent = formatBytes(snap.diskUsage.backupsBytes);
    }

    // Connect Devices
    renderConnectCards(snap);

    // Relay tab
    $('relay-toggle').checked = !!snap.relayEnabled;
    $('relay-toggle-label').textContent = snap.relayEnabled ? 'Enabled' : 'Disabled';
    const rPill = $('relay-state-pill');
    rPill.textContent = rLabel;
    rPill.className = `pill ${rCls}`;
    $('rl-public-url').textContent = snap.publicUrl || '—';
    $('rl-conns').textContent = String(snap.relayStatus?.activeConns ?? 0);
    $('rl-bytes-in').textContent = formatBytes(snap.relayStatus?.bytesIn ?? 0);
    $('rl-bytes-out').textContent = formatBytes(snap.relayStatus?.bytesOut ?? 0);
    $('rl-fingerprint').textContent = snap.relayFingerprint || 'Not generated yet';
    const rlErr = $('rl-last-error');
    if (snap.relayStatus?.lastError) {
      rlErr.textContent = snap.relayStatus.lastError;
      rlErr.classList.remove('hidden');
    } else {
      rlErr.classList.add('hidden');
    }

    // Updates tab
    $('upd-app-ver').textContent = snap.appVersion || 'dev';
    $('upd-rt-ver').textContent = snap.activeRuntimeVersion || 'Bundled';
  }

  function renderConnectCards(snap) {
    const badge = $('bonjour-badge');
    badge.textContent = snap.lanDiscovery && snap.bindLan ? 'Bonjour: Advertising on LAN' : 'Bonjour: Disabled';
    badge.className = `pill ${snap.lanDiscovery && snap.bindLan ? 'pill-ok' : 'pill-neutral'}`;

    const container = $('connect-cards');
    const items = [];
    if (snap.localUrl) {
      items.push({ title: 'This Computer (Local)', url: snap.localUrl, desc: 'Fastest connection on this machine.' });
    }
    if (snap.lanUrl) {
      items.push({ title: 'Home Wi-Fi / LAN', url: snap.lanUrl, desc: 'Use on phones, tablets, and Apple TV on the same network.' });
    }
    if (snap.publicUrl) {
      items.push({ title: 'Remote Access (Public)', url: snap.publicUrl, desc: 'Works from anywhere over HTTPS.' });
    }

    const key = items.map((i) => i.url).join('|');
    if (container.dataset.key === key) return;
    container.dataset.key = key;
    container.innerHTML = '';

    items.forEach((item) => {
      const card = document.createElement('div');
      card.className = 'qr-card';
      card.innerHTML = `
        <strong>${item.title}</strong>
        <div class="qr-box"><img alt="QR code for ${item.url}" src="/api/qr?url=${encodeURIComponent(item.url)}"></div>
        <div class="qr-url">${item.url}</div>
        <div class="muted small">${item.desc}</div>
      `;
      const actions = document.createElement('div');
      actions.className = 'row gap-sm';
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'btn btn-secondary btn-sm';
      copyBtn.textContent = 'Copy URL';
      copyBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(item.url);
          toast('Copied URL to clipboard');
        } catch {
          toast(item.url);
        }
      });
      actions.append(copyBtn);
      card.append(actions);
      container.append(card);
    });
  }

  function applyConfig(cfg) {
    currentConfig = cfg;
    advFolders = (cfg.musicFolders || []).map((f) => ({ ...f }));
    renderFolderList('adv-folders', advFolders, () => {});

    $('adv-port').value = cfg.serverPort || 4747;
    $('adv-log-level').value = cfg.logLevel || 'info';
    $('adv-bind-lan').checked = !!cfg.bindLan;
    $('adv-lan-discovery').checked = !!cfg.lanDiscovery;
    $('adv-autostart').checked = !!cfg.startAtLogin;
    $('adv-prevent-sleep').checked = !!cfg.preventSleep;
    $('adv-db-url').value = cfg.databaseUrl || '';
    $('adv-public-url').value = cfg.publicUrl || '';
    $('adv-inbox-path').value = cfg.inboxPath || '';
    $('adv-update-url').value = cfg.updateManifest || '';

    if (cfg.relay) {
      $('rl-url').value = cfg.relay.url || 'https://relay.squirmy.app';
      $('rl-slug').value = cfg.relay.slug || '';
    }
  }

  function renderLogs() {
    const viewer = $('log-viewer');
    const filtered = activeLogFilter === 'all'
      ? logEntries
      : logEntries.filter((e) => e.source === activeLogFilter);
    viewer.textContent = filtered.map((e) => {
      const ts = (e.timestamp || '').replace('T', ' ').replace('Z', '');
      return `${ts} [${e.source}] ${e.message}`;
    }).join('\n');
    if ($('log-autoscroll').checked) {
      viewer.scrollTop = viewer.scrollHeight;
    }

    if (onboardingBooting) {
      const mini = $('ob-boot-log');
      mini.textContent = logEntries.slice(-25).map((e) => `[${e.source}] ${e.message}`).join('\n');
      mini.scrollTop = mini.scrollHeight;
    }
  }

  function selectTab(name) {
    const valid = ['overview', 'connect', 'relay', 'backup', 'updates', 'logs', 'advanced'];
    const tab = valid.includes(name) ? name : 'overview';
    valid.forEach((t) => {
      $(`tab-${t}`).classList.toggle('hidden', t !== tab);
    });
    document.querySelectorAll('.nav-link').forEach((link) => {
      link.classList.toggle('active', link.dataset.tab === tab);
    });
    if (tab === 'backup') loadBackups();
  }

  async function loadBackups() {
    try {
      const data = await api('/api/backups');
      const list = $('backups-list');
      list.innerHTML = '';
      if (!data.items || !data.items.length) {
        list.innerHTML = '<div class="muted small">No local backups saved yet.</div>';
        return;
      }
      data.items.forEach((b) => {
        const row = document.createElement('div');
        row.className = 'list-row';
        row.innerHTML = `
          <div>
            <strong>${b.name}</strong>
            <div class="muted small">${new Date(b.createdAt).toLocaleString()} · ${formatBytes(b.size)}</div>
          </div>
          <a class="btn btn-secondary btn-sm" href="/api/backups/${encodeURIComponent(b.name)}">Download</a>
        `;
        list.append(row);
      });
    } catch (err) {
      toast(`Failed to list backups: ${err.message}`);
    }
  }

  function connectSSE() {
    if (eventSource) eventSource.close();
    eventSource = new EventSource('/api/events');
    eventSource.addEventListener('status', (ev) => {
      try {
        applyStatus(JSON.parse(ev.data));
      } catch {}
    });
    eventSource.addEventListener('log', (ev) => {
      try {
        logEntries.push(JSON.parse(ev.data));
        if (logEntries.length > 2000) logEntries.shift();
        renderLogs();
      } catch {}
    });
    eventSource.onerror = () => {
      // Browser EventSource reconnects automatically.
    };
  }

  async function pickFolderInto(list, containerId) {
    try {
      const res = await api('/api/dialog/folder', { method: 'POST', body: JSON.stringify({ title: 'Choose a music folder' }) });
      if (!res.cancelled && res.path) {
        if (!list.some((f) => f.path === res.path)) {
          list.push({ path: res.path, managed: false });
          renderFolderList(containerId, list, () => {});
        }
      }
    } catch (err) {
      toast(err.message);
    }
  }

  function bindEvents() {
    window.addEventListener('hashchange', () => {
      selectTab(location.hash.replace('#', ''));
    });

    // Theme toggle
    const savedTheme = localStorage.getItem('squirmy-tray-theme');
    if (savedTheme) document.documentElement.dataset.theme = savedTheme;
    $('btn-theme').addEventListener('click', () => {
      const cur = document.documentElement.dataset.theme;
      const next = cur === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = next;
      localStorage.setItem('squirmy-tray-theme', next);
    });

    // Onboarding
    $('ob-relay-enabled').addEventListener('change', (e) => {
      $('ob-relay-fields').classList.toggle('hidden', !e.target.checked);
    });
    $('ob-pick-folder').addEventListener('click', () => pickFolderInto(onboardFolders, 'onboard-folders'));
    $('ob-add-manual').addEventListener('click', () => {
      const p = $('ob-manual-path').value.trim();
      if (!p) return;
      onboardFolders.push({ path: p, managed: $('ob-manual-mode').value === 'managed' });
      $('ob-manual-path').value = '';
      renderFolderList('onboard-folders', onboardFolders, () => {});
    });
    $('ob-skip').addEventListener('click', async () => {
      try {
        const cfg = Object.assign({}, currentConfig || {}, { onboarded: true });
        await api('/api/config', { method: 'PUT', body: JSON.stringify(cfg) });
        onboardingBooting = false;
        const st = await api('/api/status');
        applyStatus(st);
      } catch (err) {
        toast(err.message);
      }
    });
    $('ob-start').addEventListener('click', async () => {
      try {
        $('ob-start').disabled = true;
        onboardingBooting = true;
        $('onboard-form').classList.add('hidden');
        $('onboard-boot').classList.remove('hidden');
        await api('/api/onboard', {
          method: 'POST',
          body: JSON.stringify({
            musicFolders: onboardFolders,
            bindLan: $('ob-bind-lan').checked,
            lanDiscovery: $('ob-lan-discovery').checked,
            startAtLogin: $('ob-autostart').checked,
            relayEnabled: $('ob-relay-enabled').checked,
            relayUrl: $('ob-relay-url').value.trim(),
            relaySlug: $('ob-relay-slug').value.trim(),
            relayToken: $('ob-relay-token').value,
          }),
        });
      } catch (err) {
        $('ob-boot-error').textContent = err.message;
        $('ob-boot-error').classList.remove('hidden');
        $('ob-start').disabled = false;
      }
    });
    $('ob-goto-dash').addEventListener('click', () => {
      onboardingBooting = false;
      if (currentStatus) applyStatus(currentStatus);
    });
    $('ob-open-app').addEventListener('click', async () => {
      await api('/api/open/app', { method: 'POST' });
    });

    // Overview controls
    $('btn-open-squirmy').addEventListener('click', () => api('/api/open/app', { method: 'POST' }).catch((e) => toast(e.message)));
    $('btn-banner-setup').addEventListener('click', () => api('/api/open/app', { method: 'POST' }).catch((e) => toast(e.message)));
    $('btn-start').addEventListener('click', () => api('/api/server/start', { method: 'POST' }).then(() => toast('Starting Squirmy…')).catch((e) => toast(e.message)));
    $('btn-stop').addEventListener('click', () => api('/api/server/stop', { method: 'POST' }).then(() => toast('Squirmy stopped')).catch((e) => toast(e.message)));
    $('btn-restart').addEventListener('click', () => api('/api/server/restart', { method: 'POST' }).then(() => toast('Restarting Squirmy…')).catch((e) => toast(e.message)));
    $('btn-open-data').addEventListener('click', () => api('/api/open/data', { method: 'POST' }).catch((e) => toast(e.message)));
    $('btn-open-logs-ov').addEventListener('click', () => api('/api/open/logs', { method: 'POST' }).catch((e) => toast(e.message)));
    $('btn-open-logs').addEventListener('click', () => api('/api/open/logs', { method: 'POST' }).catch((e) => toast(e.message)));

    // Relay
    $('relay-toggle').addEventListener('change', async (e) => {
      try {
        await api('/api/relay/toggle', { method: 'POST', body: JSON.stringify({ enabled: e.target.checked }) });
        toast(e.target.checked ? 'Remote access enabled' : 'Remote access disabled');
      } catch (err) {
        e.target.checked = !e.target.checked;
        toast(err.message);
      }
    });
    $('btn-relay-register').addEventListener('click', async () => {
      const btn = $('btn-relay-register');
      btn.disabled = true;
      try {
        const res = await api('/api/relay/register', {
          method: 'POST',
          body: JSON.stringify({
            relayUrl: $('rl-url').value.trim(),
            slug: $('rl-slug').value.trim(),
            token: $('rl-token').value,
          }),
        });
        toast(`Claimed ${res.registration.publicUrl}`);
        const cfg = await api('/api/config');
        applyConfig(cfg);
      } catch (err) {
        toast(err.message);
      } finally {
        btn.disabled = false;
      }
    });
    $('btn-relay-reconnect').addEventListener('click', () => {
      api('/api/relay/reconnect', { method: 'POST' }).then(() => toast('Reconnecting tunnel…')).catch((e) => toast(e.message));
    });
    $('btn-relay-rotate').addEventListener('click', async () => {
      if (!confirm('Rotate your relay identity key? You will need to claim a remote address again.')) return;
      try {
        await api('/api/relay/rotate-key', { method: 'POST' });
        toast('Identity key rotated');
      } catch (err) {
        toast(err.message);
      }
    });

    // Backup & Restore
    $('btn-create-backup').addEventListener('click', async () => {
      const btn = $('btn-create-backup');
      btn.disabled = true;
      try {
        const res = await api('/api/backup', { method: 'POST' });
        toast(`Saved ${res.entry.name}`);
        loadBackups();
      } catch (err) {
        toast(err.message);
      } finally {
        btn.disabled = false;
      }
    });
    $('btn-download-backup').addEventListener('click', async () => {
      const btn = $('btn-download-backup');
      btn.disabled = true;
      try {
        const res = await api('/api/backup', { method: 'POST' });
        window.location.href = res.downloadUrl;
        loadBackups();
      } catch (err) {
        toast(err.message);
      } finally {
        btn.disabled = false;
      }
    });
    $('btn-refresh-backups').addEventListener('click', loadBackups);
    $('btn-restore').addEventListener('click', async () => {
      const fileInput = $('restore-file');
      if (!fileInput.files || !fileInput.files.length) {
        toast('Select a .tar.gz backup archive first');
        return;
      }
      if (!confirm('Restore this backup? Squirmy will stop, overwrite the current database and secret key, and restart.')) return;
      const btn = $('btn-restore');
      btn.disabled = true;
      try {
        const fd = new FormData();
        fd.append('file', fileInput.files[0]);
        await api('/api/restore', { method: 'POST', body: fd });
        toast('Backup restored and Squirmy restarted');
        fileInput.value = '';
      } catch (err) {
        toast(`Restore failed: ${err.message}`);
      } finally {
        btn.disabled = false;
      }
    });

    // Updates
    $('btn-check-updates').addEventListener('click', async () => {
      const btn = $('btn-check-updates');
      btn.disabled = true;
      try {
        const res = await api('/api/updates/check', { method: 'POST' });
        $('update-result').classList.remove('hidden');
        $('upd-latest-title').textContent = res.updateAvailable
          ? `Update available: v${res.latestVersion}`
          : `Up to date (latest: v${res.latestVersion})`;
        $('upd-changelog').textContent = res.changelog || 'No changelog notes provided.';
        $('btn-install-update').classList.toggle('hidden', !res.updateAvailable);
      } catch (err) {
        toast(`Update check failed: ${err.message}`);
      } finally {
        btn.disabled = false;
      }
    });
    $('btn-install-update').addEventListener('click', async () => {
      const btn = $('btn-install-update');
      btn.disabled = true;
      try {
        await api('/api/updates/install', { method: 'POST' });
        toast('Update installed and verified!');
      } catch (err) {
        toast(err.message);
      } finally {
        btn.disabled = false;
      }
    });

    // Logs filters
    $('log-filters').addEventListener('click', (e) => {
      const btn = e.target.closest('.filter-btn');
      if (!btn) return;
      activeLogFilter = btn.dataset.source;
      document.querySelectorAll('.filter-btn').forEach((b) => b.classList.toggle('active', b === btn));
      renderLogs();
    });

    // Advanced
    $('adv-pick-folder').addEventListener('click', () => pickFolderInto(advFolders, 'adv-folders'));
    $('adv-add-manual').addEventListener('click', () => {
      const p = $('adv-manual-path').value.trim();
      if (!p) return;
      advFolders.push({ path: p, managed: $('adv-manual-mode').value === 'managed' });
      $('adv-manual-path').value = '';
      renderFolderList('adv-folders', advFolders, () => {});
    });
    $('btn-save-advanced').addEventListener('click', async () => {
      const btn = $('btn-save-advanced');
      btn.disabled = true;
      try {
        const next = Object.assign({}, currentConfig || {}, {
          musicFolders: advFolders,
          serverPort: parseInt($('adv-port').value, 10) || 4747,
          logLevel: $('adv-log-level').value,
          bindLan: $('adv-bind-lan').checked,
          lanDiscovery: $('adv-lan-discovery').checked,
          startAtLogin: $('adv-autostart').checked,
          preventSleep: $('adv-prevent-sleep').checked,
          databaseUrl: $('adv-db-url').value.trim(),
          publicUrl: $('adv-public-url').value.trim(),
          inboxPath: $('adv-inbox-path').value.trim(),
          updateManifest: $('adv-update-url').value.trim(),
        });
        const saved = await api('/api/config', { method: 'PUT', body: JSON.stringify(next) });
        applyConfig(saved);
        toast('Settings saved');
      } catch (err) {
        toast(err.message);
      } finally {
        btn.disabled = false;
      }
    });
  }

  async function init() {
    bindEvents();
    renderFolderList('onboard-folders', onboardFolders, () => {});
    selectTab(location.hash.replace('#', '') || 'overview');

    try {
      const [status, cfg, logs] = await Promise.all([
        api('/api/status'),
        api('/api/config'),
        api('/api/logs?source=all&limit=500'),
      ]);
      logEntries = logs.items || [];
      applyConfig(cfg);
      applyStatus(status);
      renderLogs();
      connectSSE();
    } catch (err) {
      toast(`Authentication required: open Squirmy Control from the system tray (${err.message})`);
    }
  }

  init();
})();
