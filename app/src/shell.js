'use strict';
// Guscio dell'app Android: sceglie la modalita' e prepara window.MementoBackend
// prima di caricare app.js (la stessa interfaccia del server).
//
// - "Collegata": le richieste vanno al server Memento di casa. Con
//   CapacitorHttp attivo, fetch passa dal telefono (niente CORS, cookie di
//   sessione salvati dal sistema).
// - "Sul telefono": risponde MementoLocalBackend, dati cifrati in IndexedDB.
(function () {
  const MODE_KEY = 'memento-app-mode';
  const URL_KEY = 'memento-server-url';
  const tr = (k, p) => window.MementoI18n.t(k, p);
  const Cap = window.Capacitor;
  const plugin = (name) => (Cap && Cap.Plugins && Cap.Plugins[name]) || null;
  const isNative = !!(Cap && Cap.isNativePlatform && Cap.isNativePlatform());

  function h(html) { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; }
  function esc(s) { return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

  // ---------------- Archivio IndexedDB ----------------
  function idbStorage(dbName = 'memento-local') {
    let dbp = null;
    const open = () => (dbp = dbp || new Promise((resolve, reject) => {
      const req = indexedDB.open(dbName, 1);
      req.onupgradeneeded = () => req.result.createObjectStore('kv');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }));
    const tx = async (mode, fn) => {
      const db = await open();
      return new Promise((resolve, reject) => {
        const t = db.transaction('kv', mode);
        const out = fn(t.objectStore('kv'));
        t.oncomplete = () => resolve(out && 'result' in out ? out.result : undefined);
        t.onerror = () => reject(t.error);
      });
    };
    return {
      get: (k) => tx('readonly', (s) => s.get(k)).then((v) => (v === undefined ? null : v)),
      put: (k, v) => tx('readwrite', (s) => s.put(v, k)),
      del: (k) => tx('readwrite', (s) => s.delete(k)),
      clear: () => tx('readwrite', (s) => s.clear()),
    };
  }

  // ---------------- Salvare e condividere un file ----------------
  async function blobToBase64(blob) {
    const buf = new Uint8Array(await blob.arrayBuffer());
    return window.MementoCrypto.toB64(buf);
  }
  async function saveFile(blob, name) {
    const Filesystem = plugin('Filesystem');
    const Share = plugin('Share');
    if (isNative && Filesystem) {
      const written = await Filesystem.writeFile({ path: name, data: await blobToBase64(blob), directory: 'CACHE' });
      if (Share) { await Share.share({ title: name, url: written.uri }); return; }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }
  function pickFile(accept) {
    return new Promise((resolve) => {
      const input = h(`<input type="file" accept="${esc(accept)}" class="hidden" />`);
      input.addEventListener('change', () => { resolve(input.files[0] || null); input.remove(); });
      document.body.appendChild(input);
      input.click();
    });
  }

  // Dopo ogni modifica (e allo sblocco) si riprogrammano le notifiche e, nella
  // modalita' telefono, si sincronizza con Drive se collegato. A raffica:
  // una sola volta dopo qualche secondo di calma.
  function afterChanges(be, engine) {
    const N = window.MementoNative;
    if (!N) return;
    clearTimeout(afterChanges.t1); clearTimeout(afterChanges.t2);
    afterChanges.t1 = setTimeout(() => N.Notify.reschedule(be).catch(() => {}), 3000);
    if (engine) afterChanges.t2 = setTimeout(() => { N.Sync.auto(engine); N.ServerSync.auto(engine); tgAuto(engine); }, 30000);
  }
  // Telegram (solo versione GitHub): copia cifrata e condivisioni.
  const TG = () => window.MementoTelegram || null;
  function tgAuto(engine) { const T = TG(); if (T && engine) T.auto(engine); }
  function watch(be, engine) {
    const inner = be.request;
    be.request = async (path, opts = {}) => {
      const method = (opts.method || 'GET').toUpperCase();
      // Impronta prima di mostrare una password del vault (preferenza).
      if (/^\/vault\/[^/]+\/reveal$/.test(path) && method === 'GET' && window.MementoNative && engine === null) {
        if (!(await window.MementoNative.Bio.confirmVault())) {
          return { ok: false, status: 403, json: async () => ({ error: tr('bio_failed') }) };
        }
      }
      const res = await inner(path, opts);
      // Prima carta d'imbarco salvata: permesso per le notifiche del volo.
      if (res.ok && /^\/cards(\/\d+)?$/.test(path) && (method === 'POST' || method === 'PUT') && window.MementoNative) {
        try { if (JSON.parse(opts.body || '{}').kind === 'volo') window.MementoNative.Notify.askFlights(); } catch (_) { /* corpo non JSON */ }
      }
      const authOk = res.ok && (path === '/auth/login' || path === '/auth/setup');
      if (res.ok && (method !== 'GET' || authOk)) afterChanges(be, engine);
      if (authOk && engine) setTimeout(() => tgAuto(engine), 4000);
      if (res.ok && path === '/auth/status') {
        // La risposta si legge una volta sola: la si rilegge da qui.
        const data = await res.json();
        if (data.authenticated) afterChanges(be, engine);
        return { ok: true, status: res.status, json: async () => data, headers: res.headers };
      }
      return res;
    };
    return be;
  }

  // ---------------- Modalita' collegata ----------------
  function serverBackend(base) {
    const root = base.replace(/\/+$/, '');
    const req = (path, opts = {}) => fetch(root + '/api' + path, {
      credentials: 'include',
      headers: opts.body instanceof FormData ? {} : { 'Content-Type': 'application/json' },
      ...opts,
    });
    return {
      mode: 'server',
      request: req,
      async fileUrl(url) {
        const res = await fetch(root + url, { credentials: 'include' });
        if (!res.ok) throw new Error(tr('err_unexpected'));
        return URL.createObjectURL(await res.blob());
      },
      async download(url) {
        const res = await fetch(root + url, { credentials: 'include' });
        if (!res.ok) throw new Error(tr('err_unexpected'));
        const cd = res.headers.get('Content-Disposition') || '';
        const m = cd.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i);
        await saveFile(await res.blob(), m ? decodeURIComponent(m[1]) : 'memento-file');
      },
      async extendSettings(G, ui) {
        G.notify.push(notifyBlock(ui, this));
        G.security.push(await bioBlock(ui, null), privacyRows(ui, false));
        appGroup(G, ui, root.replace(/^https?:\/\//, ''));
      },
    };
  }

  // ---------------- Modalita' sul telefono ----------------
  function localBackend() {
    const storage = idbStorage();
    const be = new window.MementoLocalBackend.LocalBackend(storage, {
      version: 'app', build: '',
      confirmReveal: () => (window.MementoNative ? window.MementoNative.Bio.confirmVault() : true),
    });
    // Versione mostrata in fondo alla schermata di accesso: quella dell'APK.
    const AppPlugin = plugin('App');
    if (AppPlugin && AppPlugin.getInfo) AppPlugin.getInfo().then((i) => { be.hooks.version = i.version; }).catch(() => {});
    const today = () => new Date().toISOString().slice(0, 10);
    return {
      mode: 'local',
      engine: be,
      request: (path, opts) => be.request(path, opts),
      // Condivisione di voci del vault: solo Telegram (versione GitHub). Dal
      // 2026-12-20 Drive non si usa piu' per condividere; nella versione Play
      // il tasto non c'e'.
      get canShare() { return !!(TG() && TG().available()); },
      // Persone delle condivisioni: contatti di Telegram.
      get shareViaTelegram() { return this.canShare; },
      syncNow() {
        if (TG() && TG().connected()) TG().syncShares(be).catch((e) => window.MementoUI.toast(e.message));
      },
      // Schermata di sblocco: tasto impronta (e primo tentativo automatico).
      async offerBiometric(onUnlocked) {
        const N = window.MementoNative;
        if (!N || !N.Bio.settings().unlock || !(await N.Bio.available())) return;
        const form = document.getElementById('auth-form');
        if (form.querySelector('[data-bio-unlock]')) return;
        const btn = document.createElement('button');
        btn.type = 'button'; btn.dataset.bioUnlock = '1';
        const tryUnlock = async () => {
          // Se l'impronta e' riconosciuta ma la chiave non si legge, lo si dice
          // (prima non succedeva nulla); resta comunque la password.
          try { return !!(await N.Bio.unlock(be)); } catch (e) {
            const err = document.getElementById('auth-error');
            if (err) { err.textContent = `${e.message}. ${tr('bio_read_hint')}`; err.classList.remove('hidden'); }
            return false;
          }
        };
        form.appendChild(btn);
        // Si scorre per aprire; il lucchetto si apre solo se l'impronta e' giusta.
        const lock = window.MementoMotion.slider(btn, tr('bio_unlock_btn'), tryUnlock, () => { btn.remove(); afterChanges(this, be); onUnlocked(); });
        lock.open();
      },
      async fileUrl(url) {
        const m = url.match(/\/api\/drive\/([^/]+)\/(view|download)/);
        if (!m) throw new Error(tr('err_unexpected'));
        const { blob } = await be.fileBlob(m[1], { preview: m[2] === 'view' });
        return URL.createObjectURL(blob);
      },
      async download(url) {
        const m = url.match(/\/api\/drive\/([^/]+)\/download/);
        if (m) { const { blob, name } = await be.fileBlob(m[1]); await saveFile(blob, name); return; }
        if (url.startsWith('/api/backup')) { await exportFlow(); return; }
        throw new Error(tr('err_unexpected'));
      },
      // Sezione Impostazioni sul telefono: dati, password, modalita'.
      // Impostazioni sul telefono: i blocchi vanno nei gruppi (G), la pagina
      // la disegna showSettings di app.js.
      async renderSettings(G, ui) {
        const counts = be.counts();
        G.data.push(
          ui.setRow({ icon: 'database', label: tr('set_archive'), sub: tr('local_data_counts', { notes: counts.ideas, vault: counts.vault, docs: counts.documents }) }),
          ui.setRow({ icon: 'upload-simple', label: tr('local_export'), sub: '.memento', onClick: () => exportFlow().catch((e) => ui.toast(e.message)) }),
          ui.setRow({ icon: 'tray-arrow-down', label: tr('local_import'), onClick: () => importFlow(ui).catch((e) => ui.toast(e.message)) }),
        );

        // Ricevere da un altro telefono: ogni elemento va nella sua sezione.
        // Con Telegram: QR delle persone fidate; senza (versione Play) solo il file .mem.
        const tgOk = !!(TG() && await TG().check());
        G.share.push(
          ...(tgOk ? [ui.setRow({ icon: 'qr-code', label: tr('set_receive'), onClick: () => ui.receive() })] : []),
          ui.setRow({ icon: 'file-text', label: tr('transfer_open_file_btn'), sub: '.mem', onClick: () => ui.openTransferFile() }),
        );

        // Sincronizzazione con Google Drive: solo se la build ha l'accesso a
        // Google (variabile GOOGLE_WEB_CLIENT_ID), altrimenti non si mostra.
        // Riga con lo stato, foglio con i comandi di sempre.
        if (window.MementoNative && window.MementoNative.Sync.configured()) {
          const sync = ui.el(`<div class="section-block"><h3>${esc(tr('local_sync_title'))}</h3>
            <p class="card-sub" data-sync-state></p>
            <div class="card-actions" style="padding-top:10px" data-sync-actions></div></div>`);
          window.MementoNative.Sync.renderPanel(sync, ui, be);
          const s = window.MementoNative.Sync.settings();
          G.data.push(ui.setRow({ icon: 'cloud-arrow-up', label: 'Google Drive', value: s.on ? (s.error ? '!' : shortWhen(s.last) || tr('set_on')) : tr('set_off'), page: { key: 'drive', node: sync } }));
        }

        // Telegram: copia cifrata nel canale privato, contatti per condividere.
        if (tgOk) {
          G.data.push(ui.setRow({ icon: 'paper-plane-tilt', label: 'Telegram', value: TG().statusValue(), page: { key: 'telegram', node: TG().block(ui, be) } }));
        }

        if (window.MementoNative) {
          const SS = window.MementoNative.ServerSync;
          const s = SS.settings();
          let host = '';
          if (SS.connected()) { try { host = new URL(s.url).host; } catch (_) { host = s.url; } }
          G.data.push(ui.setRow({ icon: 'house-line', label: tr('srvbk_title'), value: SS.connected() ? (s.error ? '!' : host) : tr('set_off'), page: { key: 'home-server', node: SS.block(ui, be) } }));
        }

        const info = await (await be.request('/security')).json();
        G.notify.push(notifyBlock(ui, this));

        G.security.push(
          ui.setRow({ icon: 'key', label: tr('local_password_title'), chevron: true, onClick: () => changePasswordFlow(ui) }),
          await bioBlock(ui, be),
          ui.totpBlock(info),
          privacyRows(ui, true),
        );

        G.look.push(ui.themeBlock(), ui.sectionsBlock());
        appGroup(G, ui, tr('app_mode_local_on'));
        return true;
      },
    };

    async function askTwice(ui, title, { confirm = true } = {}) {
      return new Promise((resolve) => {
        const form = ui.el(`<form class="modal-body" style="padding:0">
          <div class="form-row"><label>${esc(tr('auth_password'))}</label><input type="password" name="p1" required minlength="8" autocomplete="new-password" /></div>
          ${confirm ? `<div class="form-row"><label>${esc(tr('local_password_repeat'))}</label><input type="password" name="p2" required minlength="8" autocomplete="new-password" /></div>` : ''}
          <div class="form-actions"><button type="button" class="btn btn-ghost" data-cancel>${esc(tr('btn_cancel'))}</button><button type="submit" class="btn btn-primary">${esc(tr('btn_confirm'))}</button></div></form>`);
        form.addEventListener('submit', (e) => {
          e.preventDefault();
          if (confirm && form.p1.value !== form.p2.value) { ui.toast(tr('local_password_mismatch')); return; }
          ui.closeModal(); resolve(form.p1.value);
        });
        form.querySelector('[data-cancel]').addEventListener('click', () => { ui.closeModal(); resolve(null); });
        ui.openModal(title, form);
      });
    }
    async function exportFlow() {
      const ui = window.MementoUI;
      const password = await askTwice(ui, tr('local_export_password'));
      if (!password) return;
      ui.toast(tr('local_exporting'));
      const envelope = await be.exportFile(password);
      await saveFile(new Blob([JSON.stringify(envelope)], { type: 'application/json' }), `memento-${today()}.memento`);
    }
    async function importFlow(ui) {
      const file = await pickFile('.memento,application/json');
      if (!file) return;
      let envelope;
      try { envelope = JSON.parse(await file.text()); } catch (_) { ui.toast(tr('local_file_unknown')); return; }
      const password = await askTwice(ui, tr('local_import_password'), { confirm: false });
      if (!password) return;
      const counts = await be.importFile(envelope, password, 'merge');
      ui.toast(tr('local_import_done', { notes: counts.ideas, vault: counts.vault }));
      ui.render('security', { fromHash: true });
    }
    async function changePasswordFlow(ui) {
      const form = ui.el(`<form class="modal-body" style="padding:0">
        <div class="form-row"><label>${esc(tr('local_password_current'))}</label><input type="password" name="cur" required autocomplete="current-password" /></div>
        <div class="form-row"><label>${esc(tr('local_password_new'))}</label><input type="password" name="p1" required minlength="8" autocomplete="new-password" /></div>
        <div class="form-row"><label>${esc(tr('local_password_repeat'))}</label><input type="password" name="p2" required minlength="8" autocomplete="new-password" /></div>
        <div class="form-actions"><button type="button" class="btn btn-ghost" data-cancel>${esc(tr('btn_cancel'))}</button><button type="submit" class="btn btn-primary">${esc(tr('btn_save'))}</button></div></form>`);
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (form.p1.value !== form.p2.value) { ui.toast(tr('local_password_mismatch')); return; }
        try { await be.changePassword(form.cur.value, form.p1.value); } catch (err) { ui.toast(err.message); return; }
        if (window.MementoNative) window.MementoNative.Bio.refreshKey(be).catch(() => {});
        ui.closeModal(); ui.toast(tr('local_password_changed'));
      });
      form.querySelector('[data-cancel]').addEventListener('click', ui.closeModal);
      ui.openModal(tr('local_change_password'), form);
    }
  }

  // Data breve dell'ultima sincronizzazione ("10 dic, 18:30").
  function shortWhen(iso) {
    if (!iso) return '';
    try {
      return new Date(iso).toLocaleString(window.MementoI18n.getLang() === 'en' ? 'en-GB' : 'it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    } catch (_) { return ''; }
  }
  // Privacy sul telefono: blocco automatico (solo "Sul telefono", minuti in
  // secondo piano, -1 = mai), appunti che si svuotano, schermo protetto.
  const LOCK_KEY = 'memento-autolock';
  const SECURE_KEY = 'memento-secure';
  function lockMinutes() { const v = localStorage.getItem(LOCK_KEY); return v == null ? 5 : Number(v); }
  function applySecure() {
    const D = plugin('MementoDevice');
    if (D && D.setSecure) D.setSecure({ on: localStorage.getItem(SECURE_KEY) === '1' }).catch(() => {});
  }
  function privacyRows(ui, local) {
    if (!plugin('MementoDevice')) return document.createDocumentFragment();
    const min = (n) => tr('set_minutes', { n });
    return ui.setRows(
      local ? ui.setRow({
        icon: 'clock', label: tr('set_autolock'),
        select: { options: [[1, min(1)], [5, min(5)], [15, min(15)], [30, min(30)], [60, tr('set_hour')], [-1, tr('set_never')]], value: lockMinutes(), onChange: (v) => localStorage.setItem(LOCK_KEY, String(v)) },
      }) : null,
      ui.setRow({
        icon: 'copy', label: tr('set_clip'),
        select: { options: [[30, tr('set_seconds', { n: 30 })], [60, min(1)], [120, min(2)], [0, tr('set_never')]], value: ui.clipSeconds(), onChange: (v) => localStorage.setItem(ui.CLIP_KEY, String(v)) },
      }),
      toggleRow(ui, 'eye-slash', tr('set_secure'), localStorage.getItem(SECURE_KEY) === '1', async (on) => {
        localStorage.setItem(SECURE_KEY, on ? '1' : '0');
        applySecure();
      }),
    );
  }

  // Riga con interruttore (modello Sintonia).
  function toggleRow(ui, icon, label, checked, onChange) {
    return ui.setRow({ icon, label, toggle: { checked, onChange } });
  }
  function notifyBlock(ui, be) {
    const N = window.MementoNative;
    if (!N || !N.Notify.available()) return document.createDocumentFragment();
    const s = N.Notify.settings();
    const hourRow = ui.setRow({
      icon: 'clock', label: tr('notify_hour'),
      select: {
        options: Array.from({ length: 24 }, (_, h) => [h, `${String(h).padStart(2, '0')}:00`]),
        value: s.hour,
        onChange: (v) => { N.Notify.setHour(Number(v)); N.Notify.reschedule(be).catch(() => {}); },
      },
    });
    hourRow.classList.toggle('hidden', !s.on);
    return ui.setRows(
      toggleRow(ui, 'bell', tr('notify_on'), s.on, async (on) => {
        await N.Notify.enable(on);
        hourRow.classList.toggle('hidden', !on);
        if (on) { await N.Notify.reschedule(be); ui.toast(tr('notify_enabled')); }
      }),
      hourRow,
      toggleRow(ui, 'airplane', tr('notify_flights'), s.flights, async (on) => {
        await N.Notify.enableFlights(on);
        await N.Notify.reschedule(be);
      }),
      toggleRow(ui, 'arrows-clockwise', tr('flight_live_setting'), s.live !== false, async (on) => {
        localStorage.setItem('memento-notify', JSON.stringify({ ...N.Notify.settings(), live: on }));
      }),
      // Note e impegni copiati per i widget della schermata Home (visibili a chi
      // ha il telefono in mano anche ad app bloccata): si possono spegnere.
      toggleRow(ui, 'squares-four', tr('widgets_content_setting'), s.widgets !== false, async (on) => {
        N.Notify.setWidgets(on);
        await N.Device.updateWidgetData(be);
      }),
    );
  }
  async function bioBlock(ui, engine) {
    const N = window.MementoNative;
    // Senza impronta configurata sul telefono le righe non servono.
    if (!N || !(await N.Bio.available())) return document.createDocumentFragment();
    const s = N.Bio.settings();
    return ui.setRows(
      engine ? toggleRow(ui, 'fingerprint', tr('bio_unlock'), s.unlock, async (on) => {
        if (on) await N.Bio.enableUnlock(engine); else await N.Bio.disableUnlock();
      }) : null,
      toggleRow(ui, 'lock-key', tr('bio_vault'), s.vault, async (on) => {
        if (on && !(await N.Bio.verify(tr('bio_enable_reason')))) throw new Error(tr('bio_failed'));
        N.Bio.setVault(on);
      }),
    );
  }

  // Gruppo App: aggiornamenti (solo versione GitHub), modalita'; le mance
  // hanno il loro gruppo. Versione, codice sorgente ed "Esci" li aggiunge app.js.
  function appGroup(G, ui, label) {
    const N = window.MementoNative;
    if (N && N.Update.available()) G.app.push(N.Update.block(ui));
    if (N && N.Tips) G.support.push(N.Tips.block(ui));
    G.app.push(appBlock(ui, label));
  }

  // Modalita' attuale (valore) e cambio modalita' (tocco).
  function appBlock(ui, label) {
    return ui.setRow({
      icon: 'swap', label: tr('app_mode_title'), value: label, chevron: true,
      onClick: async () => {
        if (!(await ui.askConfirm(tr('app_mode_switch_confirm'), { confirmLabel: tr('app_mode_switch'), danger: false }))) return;
        localStorage.removeItem(MODE_KEY);
        location.hash = '';
        location.reload();
      },
    });
  }

  // ---------------- Scelta della modalita' al primo avvio ----------------
  function chooseMode() {
    return new Promise((resolve) => {
      const screen = h(`
        <div class="auth-screen mode-screen">
          <div class="mode-card">
            <img src="/icon-192.png" width="64" height="64" alt="" class="mode-logo" />
            <h1>Memento</h1>
            <button type="button" class="mode-tile mode-tile-local" data-mode="local">
              <b>${esc(tr('app_mode_local'))}</b>
              <span>${esc(tr('app_mode_local_sub'))}</span>
            </button>
            <button type="button" class="mode-tile" data-mode="server">
              <b>${esc(tr('app_mode_server'))}</b>
              <span>${esc(tr('app_mode_server_sub'))}</span>
            </button>
            <form class="mode-server hidden">
              <input type="url" name="url" required placeholder="https://memento.casa.example" autocomplete="url" inputmode="url" />
              <p class="form-error hidden"></p>
              <button type="submit" class="btn btn-primary btn-block">${esc(tr('app_mode_connect'))}</button>
            </form>
          </div>
        </div>`);
      document.body.appendChild(screen);
      const form = screen.querySelector('.mode-server');
      const err = form.querySelector('.form-error');
      form.url.value = localStorage.getItem(URL_KEY) || '';
      screen.querySelector('[data-mode="local"]').addEventListener('click', () => {
        localStorage.setItem(MODE_KEY, 'local');
        screen.remove();
        resolve('local');
      });
      screen.querySelector('[data-mode="server"]').addEventListener('click', () => {
        form.classList.remove('hidden');
        form.url.focus();
      });
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        let url = form.url.value.trim().replace(/\/+$/, '');
        if (!/^https?:\/\//i.test(url)) url = 'http://' + url;
        err.classList.add('hidden');
        try {
          const res = await fetch(url + '/api/health');
          const data = await res.json();
          if (data.status !== 'ok') throw new Error();
        } catch (_) {
          err.textContent = tr('app_mode_unreachable');
          err.classList.remove('hidden');
          return;
        }
        localStorage.setItem(URL_KEY, url);
        localStorage.setItem(MODE_KEY, 'server');
        screen.remove();
        resolve('server');
      });
    });
  }

  // ---------------- Tasto indietro di Android ----------------
  function wireBackButton() {
    const App = plugin('App');
    if (!App || !App.addListener) return;
    App.addListener('backButton', () => {
      const close = document.querySelector('.modal-backdrop .modal-close, .preview-backdrop .preview-close');
      if (close) { close.click(); return; }
      const sheet = document.querySelector('#sections-sheet:not(.hidden)');
      if (sheet) { sheet.classList.add('hidden'); return; }
      const qc = document.querySelector('#quick-capture:not(.hidden)');
      if (qc) { document.body.click(); return; }
      if (location.hash && !/^#\/?(today)?$/.test(location.hash)) { history.back(); return; }
      App.exitApp();
    });
    // Tornando all'app dopo un po', la modalita' locale si blocca da sola.
    let hiddenAt = 0;
    App.addListener('appStateChange', ({ isActive }) => {
      const be = window.MementoBackend;
      // Tornando nell'app: widget e notifiche dei voli aggiornati.
      if (isActive && be && window.MementoNative && (be.mode !== 'local' || be.engine.unlocked)) window.MementoNative.Notify.reschedule(be).catch(() => {});
      if (!be || be.mode !== 'local') return;
      if (!isActive) { hiddenAt = Date.now(); return; }
      if (window.MementoNative && be.engine.unlocked) { window.MementoNative.Sync.auto(be.engine); window.MementoNative.ServerSync.auto(be.engine); tgAuto(be.engine); }
      const mins = lockMinutes();
      if (mins >= 0 && hiddenAt && Date.now() - hiddenAt > mins * 60 * 1000 && be.engine.unlocked) { be.engine.lock(); location.reload(); }
    });
  }

  // Indirizzi memento:// (scorciatoie sull'icona e widget): si eseguono
  // appena l'app e' sbloccata.
  let pendingLink = null;
  function handleDeepLink(url) {
    const m = String(url || '').match(/^memento:\/\/([a-z]+)((?:\/[\w-]+)*)/i);
    if (!m) return;
    pendingLink = m[1].toLowerCase() + (m[2] || '');
    runPendingLink();
  }
  // nota, lista, nota/ID, note, scadenza, impegni, oggi, carte, carta/ID,
  // ricevi, apri/TIPO/ID (voce degli impegni).
  function runPendingLink() {
    const ui = window.MementoUI;
    if (!pendingLink) return;
    if (!ui || !ui.isReady()) { setTimeout(runPendingLink, 400); return; }
    const [what, a, b] = pendingLink.split('/');
    pendingLink = null;
    if (what === 'nota' && a) ui.openNote(a);
    else if (what === 'nota') ui.newNote(false);
    else if (what === 'lista') ui.newNote(true);
    else if (what === 'note') ui.render('ideas');
    else if (what === 'scadenza') ui.newReminder();
    else if (what === 'impegni') ui.render('reminders');
    else if (what === 'oggi') ui.render('today');
    else if (what === 'apri' && a && b) ui.openItem(a, b);
    else if (what === 'carte') ui.render('cards');
    else if (what === 'ricevi') {
      // Senza Telegram (versione Play) si apre solo la pagina: lì c'è «Apri un file».
      ui.render('security');
      const T = TG();
      Promise.resolve(T ? T.check() : false).catch(() => false).then((ok) => { if (ok) setTimeout(() => ui.receive(), 400); });
    }
    else if (what === 'carta' && a) location.hash = `#/cards/${a}`;
  }
  // "Condividi -> Memento" (ShareReceiverPlugin): l'evento dice solo che c'e'
  // qualcosa, il contenuto si prende con take() (una volta sola). Si apre il
  // foglio appena l'app e' sbloccata; i file passano come File veri.
  let pendingShare = null;
  let lastShareId = null; // evento e lettura all'avvio portano la stessa condivisione
  async function takeShare() {
    const SR = plugin('ShareReceiver');
    if (!SR) return;
    let res;
    try { res = await SR.take(); } catch (_) { return; }
    if (!res || !res.share || res.share.id === lastShareId) return;
    const s = res.share;
    lastShareId = s.id;
    const files = [];
    for (const f of s.files || []) {
      try {
        const src = window.Capacitor.convertFileSrc(f.path);
        const blob = await (await fetch(src)).blob();
        files.push(new File([blob], f.name, { type: f.mime || blob.type || 'application/octet-stream' }));
      } catch (_) { /* file non leggibile: si salta */ }
    }
    pendingShare = { text: s.text || '', subject: s.subject || '', files };
    runPendingShare();
  }
  function runPendingShare() {
    const ui = window.MementoUI;
    if (!pendingShare) return;
    if (!ui || !ui.isReady()) { setTimeout(runPendingShare, 400); return; }
    const data = pendingShare;
    pendingShare = null;
    ui.receiveShared(data);
    const SR = plugin('ShareReceiver');
    // Foglio mostrato e File gia' in memoria: il plugin puo' dimenticarla.
    if (SR) SR.clear().catch(() => {});
  }
  function wireShare() {
    const SR = plugin('ShareReceiver');
    if (!SR) return;
    SR.addListener('shared', () => takeShare());
    takeShare();
  }

  function wireDeepLinks() {
    const App = plugin('App');
    if (!App) return;
    App.addListener('appUrlOpen', (e) => handleDeepLink(e.url));
    if (App.getLaunchUrl) App.getLaunchUrl().then((r) => { if (r && r.url) handleDeepLink(r.url); }).catch(() => {});
  }

  function loadApp() {
    const s = document.createElement('script');
    s.src = '/app.js';
    document.body.appendChild(s);
  }

  async function boot() {
    let mode = localStorage.getItem(MODE_KEY);
    if (mode !== 'local' && mode !== 'server') mode = await chooseMode();
    const backend = mode === 'local' ? localBackend() : serverBackend(localStorage.getItem(URL_KEY) || '');
    window.MementoBackend = watch(backend, mode === 'local' ? backend.engine : null);
    document.documentElement.dataset.appMode = mode;
    wireBackButton();
    wireDeepLinks();
    wireShare();
    applySecure();
    if (window.MementoNative) window.MementoNative.Notify.wireTaps();
    if (mode === 'local' && TG()) {
      // Ripresa della sessione di Telegram (se l'accesso era stato fatto), avvisi
      // per gli elementi arrivati e un controllo ogni 5 minuti ad app aperta.
      TG().check();
      TG().onReceived((got) => { const ui = window.MementoUI; if (ui && ui.announceReceived) ui.announceReceived(got); });
      TG().onNotice((text, kind) => {
        const ui = window.MementoUI;
        if (!ui) return;
        ui.toast(text, kind === 'scan' ? { action: tr('tg_scan'), onAction: () => ui.receive(), duration: 10000 } : { duration: 8000 });
      });
      setInterval(() => { if (document.visibilityState === 'visible') tgAuto(backend.engine); }, 5 * 60 * 1000);
    }
    loadApp();
    if (window.MementoNative) window.MementoNative.Update.onStart();
  }

  // La scelta della lingua viene prima di tutto (stessa schermata del server).
  window.MementoShell = { boot, idbStorage, saveFile, openLink: handleDeepLink };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
