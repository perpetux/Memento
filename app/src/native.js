'use strict';
// Funzioni del telefono per l'app Android: notifiche delle scadenze,
// impronta (sblocco e conferma del vault), sincronizzazione con Google
// Drive. Ognuna degrada senza errori se il plugin non c'e' (browser, test).
(function () {
  const Cap = window.Capacitor;
  const plugin = (name) => (Cap && Cap.Plugins && Cap.Plugins[name]) || null;
  // Versione dell'app: 'github' (APK dalle Release) o 'play' (Play Store).
  // La decide app/canale.json, diverso nei branch main e play.
  const CONFIG = window.MEMENTO_CONFIG || {};
  const CANALE = CONFIG.canale === 'play' ? 'play' : 'github';
  const tr = (k, p) => window.MementoI18n.t(k, p);
  const pref = (key, def) => { try { return { ...def, ...JSON.parse(localStorage.getItem(key) || '{}') }; } catch (_) { return { ...def }; } };
  const setPref = (key, value) => localStorage.setItem(key, JSON.stringify(value));
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const json = async (be, path) => { const r = await be.request(path, {}); if (!r.ok) throw new Error('richiesta non riuscita'); return r.json(); };

  // ==================================================================
  // NOTIFICHE DELLE SCADENZE (notifiche locali, funzionano senza rete)
  // ==================================================================
  const NOTIFY_KEY = 'memento-notify';
  const notifyId = (key) => { let h = 0; for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) | 0; return Math.abs(h) % 2147483000 + 1; };
  const at = (date, time) => new Date(`${String(date).slice(0, 10)}T${time}:00`);
  const Notify = {
    available: () => !!plugin('LocalNotifications'),
    // on = scadenze (da accendere), flights = voli (accesi finche' non si spengono)
    // widgets = note e impegni copiati per i widget (acceso finche' non si spegne)
    settings: () => pref(NOTIFY_KEY, { on: false, hour: 9, flights: true, live: true, widgets: true }),
    setWidgets(on) { setPref(NOTIFY_KEY, { ...Notify.settings(), widgets: !!on }); },
    async enable(on) {
      const LN = plugin('LocalNotifications');
      if (on && LN) {
        const perm = await LN.requestPermissions();
        if (perm.display !== 'granted') throw new Error(tr('notify_denied'));
      }
      setPref(NOTIFY_KEY, { ...Notify.settings(), on });
      if (!on && LN) await Notify.clear();
    },
    async enableFlights(on) {
      const LN = plugin('LocalNotifications');
      if (on && LN) {
        const perm = await LN.requestPermissions();
        if (perm.display !== 'granted') throw new Error(tr('notify_denied'));
      }
      setPref(NOTIFY_KEY, { ...Notify.settings(), flights: on, flightsAsked: true });
    },
    // Prima carta d'imbarco salvata: si chiede il permesso una volta sola.
    async askFlights() {
      const LN = plugin('LocalNotifications');
      const s = Notify.settings();
      if (!LN || !s.flights || s.flightsAsked) return;
      setPref(NOTIFY_KEY, { ...s, flightsAsked: true });
      try { await LN.requestPermissions(); } catch (_) { /* rifiutato */ }
    },
    setHour(hour) { setPref(NOTIFY_KEY, { ...Notify.settings(), hour }); },
    async clear() {
      const LN = plugin('LocalNotifications');
      if (!LN) return;
      const pending = await LN.getPending();
      if (pending.notifications.length) await LN.cancel({ notifications: pending.notifications.map((n) => ({ id: n.id })) });
    },
    // Notifiche di una carta d'imbarco: il giorno prima e tre ore prima della
    // partenza; senza orario, la mattina del volo e la sera prima.
    flightNotifications(card, now = Date.now(), shownIds = new Set()) {
      const A = window.MementoAirlines;
      const bp = window.MementoBCBP && window.MementoBCBP.parse(card.number);
      const leg = bp && bp.legs[0];
      const date = (leg && leg.date) || (card.expiry_date && card.expiry_date.slice(0, 10));
      if (!date) return [];
      const from = leg ? leg.from : '';
      const to = bp ? bp.legs[bp.legs.length - 1].to : '';
      const city = (c) => (A && A.city(c)) || c;
      const route = from && to ? `${city(from)} → ${city(to)}` : card.name;
      const flight = leg ? `${leg.carrier} ${leg.flight}` : card.name;
      const time = card.flight_time || '';
      const seat = leg && leg.seat ? `${tr('card_flight_seat')} ${leg.seat}` : '';
      const extra = { type: 'card', id: card.id };
      const list = [];
      // Fine del giorno del volo: dopo, la notifica fissa si toglie.
      const [yy, mm, dd] = date.split('-').map(Number);
      const until = new Date(yy, mm - 1, dd + 1).getTime();
      const add = (when, title, body, tag, fixed = false, end = until) => {
        const id = notifyId(`volo:${card.id}:${tag}:${date}:${time}`);
        if (isNaN(when)) return;
        // La notifica fissa, se il suo momento e' passato ma il volo no (carta
        // salvata all'ultimo), compare subito; se e' gia' sullo schermo resta.
        if (when.getTime() <= now) {
          if (!fixed || now >= end || shownIds.has(id)) return;
          when = new Date(now + 3000);
        }
        const n = { id, title, body, schedule: { at: when, allowWhileIdle: true }, extra: { ...extra, until } };
        // Notifica fissa: resta in cima finche' il volo non e' passato e
        // ogni tocco riapre la carta d'imbarco con il codice.
        if (fixed) Object.assign(n, { ongoing: true, autoCancel: false });
        list.push(n);
      };
      if (time) {
        // Ritardo letto da FlightView (se c'e'): le notifiche si spostano.
        const live = FlightLive.cached(card.id);
        const late = live && window.MementoFlightView ? window.MementoFlightView.delayMinutes(live.info) : 0;
        const dep = new Date(at(date, time).getTime() + (late > 0 && late < 720 ? late : 0) * 60000);
        add(new Date(dep.getTime() - 24 * 3600 * 1000), tr('card_flight_notify_tomorrow', { route }), [flight, time].join(' · '), 'giorno');
        add(new Date(dep.getTime() - 3 * 3600 * 1000), tr('card_flight_notify_soon', { flight, time }), [route, seat].filter(Boolean).join(' · '), 'ore', true, dep.getTime());
      } else {
        const eve = at(date, '19:00'); eve.setDate(eve.getDate() - 1);
        add(eve, tr('card_flight_notify_tomorrow', { route }), flight, 'giorno');
        add(at(date, '07:00'), tr('card_flight_notify_today', { route }), [flight, seat].filter(Boolean).join(' · '), 'ore', true);
      }
      return list;
    },
    // Riprogramma tutto: le scadenze dei prossimi 60 giorni (promemoria con
    // la loro ora, il resto all'ora scelta) e i voli. Aggiorna anche il widget.
    async reschedule(be) {
      const LN = plugin('LocalNotifications');
      const s = Notify.settings();
      let cards = [];
      try { cards = (await json(be, '/cards')).filter((c) => c.kind === 'volo'); } catch (_) { cards = null; }
      if (cards) Device.updateWidget(cards).catch(() => {});
      Device.updateWidgetData(be).catch(() => {});
      if (!LN) return;
      // Notifiche fisse di voli gia' passati (o di carte cancellate): via.
      const shownIds = new Set();
      try {
        const live = new Set((cards || []).map((c) => String(c.id)));
        const { notifications: shown } = await LN.getDeliveredNotifications();
        (shown || []).forEach((n) => shownIds.add(n.id));
        const stale = (shown || []).filter((n) => n.extra && n.extra.type === 'card' && (Number(n.extra.until) < Date.now() || (cards && !live.has(String(n.extra.id)))));
        if (stale.length) await LN.removeDeliveredNotifications({ notifications: stale });
      } catch (_) { /* elenco non disponibile */ }
      let flightsOk = false;
      if (s.flights && cards) { try { flightsOk = (await LN.checkPermissions()).display === 'granted'; } catch (_) { flightsOk = false; } }
      if (!s.on && !flightsOk) return;
      const notifications = [];
      if (s.on) {
        let upcoming, reminders;
        try {
          [upcoming, reminders] = await Promise.all([json(be, '/search/reminders/upcoming?days=60'), json(be, '/reminders')]);
        } catch (_) { return; } // bloccata o senza rete: si riprova alla prossima modifica
        const times = new Map(reminders.map((r) => [String(r.id), r.time]));
        const typeLabel = { reminder: tr('type_reminder'), account: tr('type_account'), document: tr('type_document'), project: tr('type_project') };
        const now = Date.now();
        let hidden = [];
        try { hidden = JSON.parse(localStorage.getItem('memento-hidden-sections') || '[]'); } catch (_) { hidden = []; }
        const viewOf = { project: 'projects', account: 'accounts', document: 'drive' };
        upcoming.filter((x) => !hidden.includes(viewOf[x.type])).forEach((x) => {
          const time = x.type === 'reminder' && times.get(String(x.id)) ? times.get(String(x.id)).slice(0, 5) : `${String(s.hour).padStart(2, '0')}:00`;
          const when = at(x.date, time);
          if (isNaN(when) || when.getTime() <= now) return;
          const title = x.type === 'account' ? tr('today_renewal_of', { name: x.label }) : x.label;
          notifications.push({ id: notifyId(`${x.type}:${x.id}:${x.date}`), title, body: typeLabel[x.type] || '', schedule: { at: when, allowWhileIdle: true }, extra: { type: x.type, id: x.id } });
        });
      }
      if (flightsOk) cards.forEach((c) => notifications.push(...Notify.flightNotifications(c, Date.now(), shownIds)));
      notifications.sort((a, b) => a.schedule.at - b.schedule.at);
      await Notify.clear();
      if (notifications.length) await LN.schedule({ notifications: notifications.slice(0, 60) });
    },
    // Tocco su una notifica: apre la carta d'imbarco.
    wireTaps() {
      const LN = plugin('LocalNotifications');
      if (!LN || Notify.wired) return;
      Notify.wired = true;
      LN.addListener('localNotificationActionPerformed', (e) => {
        const x = e && e.notification && e.notification.extra;
        if (x && x.type === 'card' && x.id) window.MementoShell.openLink(`memento://carta/${x.id}`);
      });
    },
  };

  // ==================================================================
  // STATO DEL VOLO DA FLIGHTVIEW: la pagina pubblica del volo si apre in
  // una finestra invisibile sul telefono (plugin MementoDevice) e se ne legge
  // il testo con flightview.js. Solo su richiesta: quando si aggiunge la
  // carta e con il tasto "Aggiorna". Ultimo risultato salvato sul telefono.
  // ==================================================================
  const LIVE_KEY = 'memento-flight-live:';
  const FlightLive = {
    available: () => !!plugin('MementoDevice') && !!window.MementoFlightView && Notify.settings().live !== false,
    // Primo volo della carta: dal codice del biglietto o dal nome.
    target(card) {
      const bp = window.MementoBCBP && window.MementoBCBP.parse(card.number);
      const leg = bp && bp.legs[0];
      if (leg && leg.date) return { carrier: leg.carrier, flight: leg.flight, date: leg.date, from: leg.from };
      const f = String(card.name || '').match(/\b([A-Z0-9]{2})\s?(\d{1,4})\b/);
      const r = String(card.name || '').match(/\b([A-Z]{3})\s*(?:→|->|-)/);
      const date = card.expiry_date && card.expiry_date.slice(0, 10);
      return f && date ? { carrier: f[1], flight: f[2], date, from: r ? r[1] : '' } : null;
    },
    async lookup(t) {
      const D = plugin('MementoDevice');
      if (!D || !t || !window.MementoFlightView) return null;
      const r = await D.readPage({ url: window.MementoFlightView.url(t.carrier, t.flight, t.date, t.from), timeout: 20000 });
      return window.MementoFlightView.parse(r && r.text);
    },
    cached(id) { try { return JSON.parse(localStorage.getItem(LIVE_KEY + id) || 'null'); } catch (_) { return null; } },
    async refresh(card) {
      const info = await FlightLive.lookup(FlightLive.target(card));
      if (info && !info.notFound) localStorage.setItem(LIVE_KEY + card.id, JSON.stringify({ info, at: Date.now() }));
      return info;
    },
    forget(id) { localStorage.removeItem(LIVE_KEY + id); },
  };

  // ==================================================================
  // ROTAZIONE E WIDGET (plugin MementoDevice dell'app)
  // ==================================================================
  const Device = {
    // Carta d'imbarco aperta: lo schermo resta in verticale.
    lockPortrait() {
      const D = plugin('MementoDevice');
      if (D) return D.lockPortrait().catch(() => {});
      try { return screen.orientation.lock('portrait').catch(() => {}); } catch (_) { return Promise.resolve(); }
    },
    unlock() {
      const D = plugin('MementoDevice');
      if (D) return D.unlockOrientation().catch(() => {});
      try { screen.orientation.unlock(); } catch (_) { /* niente */ }
      return Promise.resolve();
    },
    // Prossimo volo sul widget: si manda appena c'e' (anche settimane prima)
    // con l'intervallo in cui mostrarlo, dalla mezzanotte del giorno prima
    // alla fine del giorno del volo; il widget si ridisegna da solo ogni mezz'ora,
    // quindi compare anche se l'app non si apre. Testo con la data, non
    // "domani": resterebbe vecchio.
    nextFlight(cards, now = new Date()) {
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const lang = (window.MementoI18n && window.MementoI18n.getLang && window.MementoI18n.getLang()) === 'en' ? 'en-GB' : 'it-IT';
      let best = null;
      cards.forEach((c) => {
        const bp = window.MementoBCBP && window.MementoBCBP.parse(c.number);
        const leg = bp && bp.legs[0];
        const date = (leg && leg.date) || (c.expiry_date && c.expiry_date.slice(0, 10));
        if (!date) return;
        const [y, m, d] = date.split('-').map(Number);
        const day = new Date(y, m - 1, d);
        if (day < today) return;
        const sortKey = `${date} ${c.flight_time || '99:99'}`;
        if (best && best.sortKey <= sortKey) return;
        const route = leg ? `${leg.from} → ${bp.legs[bp.legs.length - 1].to}` : c.name;
        const label = day.toLocaleDateString(lang, { weekday: 'short', day: 'numeric', month: 'short' }).replace('.', '');
        const A = window.MementoAirlines;
        const flightNo = leg ? `${leg.carrier}${leg.flight}` : ((String(c.name || '').match(/\b([A-Z0-9]{2})\s?(\d{1,4})\b/) || []).slice(1).join(''));
        const fromCode = leg ? leg.from : ((String(c.name || '').match(/\b([A-Z]{3})\s*(?:→|->|-)/) || [])[1] || '');
        const place = fromCode ? [A && A.airportName(fromCode), A && A.city(fromCode), fromCode, 'airport'].filter(Boolean).join(' ') : '';
        best = { sortKey, card: c, id: String(c.id), title: `✈ ${route}`, sub: [label, c.flight_time, leg ? `${leg.carrier} ${leg.flight}` : ''].filter(Boolean).join(' · '),
          seat: bp && bp.legs.length === 1 && leg.seat ? `${tr('card_flight_seat')} ${leg.seat}` : '',
          status: flightNo ? `https://www.google.com/search?q=${encodeURIComponent(flightNo)}` : '',
          maps: place ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}` : '',
          from: new Date(y, m - 1, d - 1).getTime(), until: new Date(y, m - 1, d + 1).getTime() };
      });
      return best;
    },
    // Volo sul widget Oggi, con l'immagine del codice gia' pronta: si rifa'
    // solo se cambia la carta (disegnarla costa qualche decimo di secondo).
    async updateWidget(cards) {
      const D = plugin('MementoDevice');
      if (!D) return;
      const f = Device.nextFlight(cards);
      if (!f) { D.clearWidgetFlight().catch(() => {}); Device.codeKey = ''; return; }
      const key = `${f.id}|${f.card.number}|${f.card.format}`;
      const send = { id: f.id, title: f.title, sub: f.sub, seat: f.seat, status: f.status, maps: f.maps, from: f.from, until: f.until };
      if (key !== Device.codeKey) {
        const ui = window.MementoUI;
        let code = '';
        try { if (ui && ui.cardCodePng) code = await ui.cardCodePng(f.card); } catch (_) { code = ''; }
        send.code = code;
        if (code) Device.codeKey = key;
      } else {
        delete send.code; // il codice gia' salvato resta
      }
      D.setWidgetFlight(send).catch(() => {});
    },
    codeKey: '',
    // Copia ridotta di note e impegni per i widget Note, Impegni e Oggi.
    // Con l'interruttore "Note e impegni nei widget" spento: nessun contenuto.
    widgetNoteText(n) {
      const body = String(n.body || '').trim();
      const list = n.checklist || [];
      if (!list.length) return body.slice(0, 400);
      const open = list.filter((c) => !c.done);
      const lines = open.slice(0, 6).map((c) => `☐ ${c.text}`);
      if (open.length > 6) lines.push(tr('note_more_items', { n: open.length - 6 }));
      const done = list.length - open.length;
      if (done) lines.push(done === 1 ? tr('note_done_one') : tr('note_done_count', { n: done }));
      return [body.slice(0, 200), ...lines].filter(Boolean).join('\n');
    },
    async updateWidgetData(be) {
      const D = plugin('MementoDevice');
      if (!D || !D.setWidgetData) return;
      const show = Notify.settings().widgets !== false;
      const out = { v: 1, show, notes: [], agenda: [] };
      if (show) {
        let ideas, upcoming, reminders;
        try {
          [ideas, upcoming, reminders] = await Promise.all([json(be, '/ideas'), json(be, '/search/reminders/upcoming?days=30'), json(be, '/reminders')]);
        } catch (_) { return; } // bloccata o senza rete: resta la copia di prima
        out.notes = ideas.filter((n) => !n.archived)
          .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || String(b.created_at || '').localeCompare(String(a.created_at || '')))
          .slice(0, 25)
          .map((n) => ({ id: String(n.id), title: String(n.title || '').trim(), text: Device.widgetNoteText(n), color: n.color || '', pinned: !!n.pinned }))
          .filter((n) => n.title || n.text);
        let hidden = [];
        try { hidden = JSON.parse(localStorage.getItem('memento-hidden-sections') || '[]'); } catch (_) { hidden = []; }
        const viewOf = { project: 'projects', account: 'accounts', document: 'drive', reminder: 'reminders' };
        const times = new Map(reminders.map((r) => [String(r.id), r.time]));
        const kind = { reminder: tr('type_reminder'), account: tr('type_account'), document: tr('type_document'), project: tr('type_project') };
        out.agenda = upcoming.filter((x) => x.date && !hidden.includes(viewOf[x.type]))
          .map((x) => ({
            type: x.type, id: String(x.id), date: String(x.date).slice(0, 10),
            time: x.type === 'reminder' && times.get(String(x.id)) ? times.get(String(x.id)).slice(0, 5) : '',
            label: x.type === 'account' ? tr('today_renewal_of', { name: x.label }) : x.label,
            kind: kind[x.type] || '', target: `apri/${x.type}/${x.id}`,
          }))
          .sort((a, b) => `${a.date} ${a.time || '99'}`.localeCompare(`${b.date} ${b.time || '99'}`))
          .slice(0, 40);
      }
      D.setWidgetData({ data: JSON.stringify(out) }).catch(() => {});
    },
  };

  // ==================================================================
  // IMPRONTA
  // ==================================================================
  const BIO_KEY = 'memento-bio';
  const BIO_SERVER = 'io.github.katergaris.memento';
  // Senza questo valore il plugin chiude la richiesta al primo dito non
  // riconosciuto. 5 e' il massimo che accetta: poi blocca Android stesso.
  const BIO_TRIES = 5;
  const Bio = {
    settings: () => pref(BIO_KEY, { unlock: false, vault: false }),
    async available() {
      const NB = plugin('NativeBiometric');
      if (!NB) return false;
      try { return !!(await NB.isAvailable()).isAvailable; } catch (_) { return false; }
    },
    async verify(reason) {
      const NB = plugin('NativeBiometric');
      if (!NB) return true;
      try {
        await NB.verifyIdentity({ title: 'Memento', reason, subtitle: reason, negativeButtonText: tr('btn_cancel'), maxAttempts: BIO_TRIES });
        return true;
      } catch (_) { return false; }
    },
    // Sblocco: la chiave dell'archivio sta nel portachiavi di Android.
    // Modo "plain": chiave AES del plugin, impronta chiesta da noi. Su alcuni
    // telefoni il salvataggio fallisce ("Failed to save credentials": chiave
    // rimasta rovinata, StrongBox che non cifra): si cancella e si riprova, poi
    // si passa al modo "secure" (chiave legata all'impronta, prompt del plugin).
    async saveKey(engine, { allowSecure = true } = {}) {
      const NB = plugin('NativeBiometric');
      const raw = await engine.exportRawKey();
      // Salvataggio controllato: su alcuni telefoni (Honor) la chiave si
      // salva ma poi non si rilegge, e lo sblocco falliva senza dire nulla.
      const plain = async () => {
        await NB.setCredentials({ username: 'memento', password: raw, server: BIO_SERVER });
        const back = await NB.getCredentials({ server: BIO_SERVER });
        if (!back || back.password !== raw) throw new Error('readback');
      };
      const errs = [];
      // Modo "device": chiave del plugin di Memento (MementoDevicePlugin),
      // senza StrongBox e senza vincoli, con controllo di rilettura.
      const D = plugin('MementoDevice');
      const device = async () => {
        await D.bioKeySave({ value: raw });
        const back = await D.bioKeyLoad();
        if (!back || back.value !== raw) throw new Error('readback');
      };
      // Ordine: modo "device" (il piu' compatibile), poi la chiave del
      // plugin, poi quella legata all'impronta. Una chiave gia' attiva in un
      // modo (refreshKey dopo il cambio password) resta in quel modo; i
      // vecchi sblocchi senza "mode" sono del plugin (primi telefoni Xiaomi).
      const mode = Bio.settings().unlock ? (Bio.settings().mode || 'plain') : '';
      if (D && D.bioKeySave && (!mode || mode === 'device')) {
        try { await device(); return 'device'; } catch (e) { errs.push(e); }
      }
      if (!mode || mode === 'plain') {
        try { await plain(); return 'plain'; } catch (e) { errs.push(e); }
        try { await NB.deleteCredentials({ server: BIO_SERVER }); } catch (_) { /* gia' assente */ }
        try { await plain(); return 'plain'; } catch (e) { errs.push(e); }
      }
      if (allowSecure && (!mode || mode === 'secure')) {
        try {
          await NB.setCredentials({
            username: 'memento', password: raw, server: BIO_SERVER, accessControl: 2,
            title: 'Memento', negativeButtonText: tr('btn_cancel'), maxAttempts: BIO_TRIES,
          });
          return 'secure';
        } catch (e) { errs.push(e); }
      }
      const detail = errs.map((e) => [e && e.code, e && e.message].filter(Boolean).join(' ')).filter(Boolean).pop() || '';
      throw new Error(tr('bio_save_failed') + (detail ? ` (${detail})` : ''));
    },
    async enableUnlock(engine) {
      if (!(await Bio.verify(tr('bio_enable_reason')))) throw new Error(tr('bio_failed'));
      const mode = await Bio.saveKey(engine);
      setPref(BIO_KEY, { ...Bio.settings(), unlock: true, mode });
    },
    async disableUnlock() {
      try { await plugin('NativeBiometric').deleteCredentials({ server: BIO_SERVER }); } catch (_) { /* gia' assente */ }
      try { await plugin('MementoDevice').bioKeyDelete(); } catch (_) { /* assente o gia' tolta */ }
      setPref(BIO_KEY, { ...Bio.settings(), unlock: false, mode: undefined });
    },
    async refreshKey(engine) {
      if (!Bio.settings().unlock || !plugin('NativeBiometric')) return;
      const mode = await Bio.saveKey(engine);
      setPref(BIO_KEY, { ...Bio.settings(), mode });
    },
    // Annullata dall'utente o dal sistema, o troppi tentativi (2 e 4): si resta
    // sulla password senza avvisi, la chiave non c'entra.
    isCancel: (e) => ['2', '4', '10', '11', '13', '15', '16', '17'].includes(String(e && e.code)),
    readError(e) {
      const detail = [e && e.code, e && e.message].filter(Boolean).join(' ');
      return new Error(tr('bio_read_failed') + (detail ? ` (${detail})` : ''));
    },
    async unlock(engine) {
      const NB = plugin('NativeBiometric');
      let cred;
      if (Bio.settings().mode === 'secure') {
        // Il plugin mostra da se' la richiesta dell'impronta.
        try {
          cred = await NB.getSecureCredentials({
            server: BIO_SERVER, title: 'Memento', subtitle: tr('bio_unlock_reason'), negativeButtonText: tr('btn_cancel'), maxAttempts: BIO_TRIES,
          });
        } catch (e) {
          if (Bio.isCancel(e)) return false;
          throw Bio.readError(e);
        }
      } else if (Bio.settings().mode === 'device') {
        if (!(await Bio.verify(tr('bio_unlock_reason')))) return false;
        try { cred = { password: (await plugin('MementoDevice').bioKeyLoad()).value }; } catch (e) { throw Bio.readError(e); }
      } else {
        if (!(await Bio.verify(tr('bio_unlock_reason')))) return false;
        try { cred = await NB.getCredentials({ server: BIO_SERVER }); } catch (e) { throw Bio.readError(e); }
      }
      if (!cred || !cred.password) throw Bio.readError(null);
      await engine.unlockWithKey(cred.password);
      return true;
    },
    setVault(on) { setPref(BIO_KEY, { ...Bio.settings(), vault: on }); },
    async confirmVault() { return !Bio.settings().vault || Bio.verify(tr('bio_vault_reason')); },
  };

  // ==================================================================
  // SINCRONIZZAZIONE CON GOOGLE DRIVE (cartella privata dell'app)
  // ==================================================================
  const SYNC_KEY = 'memento-sync';
  const DRIVE = 'https://www.googleapis.com/drive/v3';
  const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
  const MAIN_FILE = 'memento-cloud.json';
  let token = null, tokenUntil = 0, initialized = false, running = null;

  const Sync = {
    clientId: () => (window.MEMENTO_CONFIG && window.MEMENTO_CONFIG.googleWebClientId) || '',
    // Solo nella versione del Play Store: la versione GitHub non ha Google Drive.
    configured: () => CANALE === 'play' && !!(Sync.clientId() && plugin('SocialLogin')),
    settings: () => pref(SYNC_KEY, { on: false, last: null, error: '' }),
    async token(interactive = true) {
      if (token && Date.now() < tokenUntil) return token;
      if (!interactive) return null;
      const SL = plugin('SocialLogin');
      if (!initialized) { await SL.initialize({ google: { webClientId: Sync.clientId() } }); initialized = true; }
      // drive.appdata: copia privata; drive: voci condivise con altre persone.
      const res = await SL.login({ provider: 'google', options: { scopes: ['https://www.googleapis.com/auth/drive.appdata', 'https://www.googleapis.com/auth/drive'] } });
      const t = res && res.result && res.result.accessToken && res.result.accessToken.token;
      if (!t) throw new Error(tr('sync_no_token'));
      const email = res.result.profile && res.result.profile.email;
      if (email) setPref(SYNC_KEY, { ...Sync.settings(), email: email.toLowerCase() });
      token = t; tokenUntil = Date.now() + 50 * 60 * 1000;
      return token;
    },
    async api(method, url, { body, type } = {}) {
      const t = await Sync.token();
      const res = await fetch(url, { method, headers: { Authorization: `Bearer ${t}`, ...(type ? { 'Content-Type': type } : {}) }, body });
      if (res.status === 401) { token = null; throw new Error(tr('sync_auth_expired')); }
      if (!res.ok) throw new Error(`Google Drive: ${res.status}`);
      return res;
    },
    async find(name) {
      const q = encodeURIComponent(`name = '${name}'`);
      const res = await Sync.api('GET', `${DRIVE}/files?spaces=appDataFolder&q=${q}&fields=files(id,name)`);
      const files = (await res.json()).files || [];
      return files[0] || null;
    },
    async listFiles() {
      const out = new Map();
      let page = '';
      do {
        const res = await Sync.api('GET', `${DRIVE}/files?spaces=appDataFolder&pageSize=1000&fields=nextPageToken,files(id,name)${page ? `&pageToken=${page}` : ''}`);
        const data = await res.json();
        (data.files || []).forEach((f) => out.set(f.name, f.id));
        page = data.nextPageToken || '';
      } while (page);
      return out;
    },
    async download(id) { return (await Sync.api('GET', `${DRIVE}/files/${id}?alt=media`)).json(); },
    async query(q, fields = 'files(id,name)') {
      const out = [];
      let page = '';
      do {
        const res = await Sync.api('GET', `${DRIVE}/files?q=${encodeURIComponent(q)}&pageSize=1000&fields=nextPageToken,${encodeURIComponent(fields)}${page ? `&pageToken=${page}` : ''}`);
        const data = await res.json();
        out.push(...(data.files || []));
        page = data.nextPageToken || '';
      } while (page);
      return out;
    },
    // inAppData=false: file nel Drive normale (servono per condividere).
    async upload(name, value, id, inAppData = true) {
      const content = JSON.stringify(value);
      if (id) { await Sync.api('PATCH', `${UPLOAD}/files/${id}?uploadType=media`, { body: content, type: 'application/json' }); return id; }
      const boundary = 'memento' + Math.random().toString(36).slice(2);
      const meta = inAppData ? { name, parents: ['appDataFolder'] } : { name, mimeType: 'application/json' };
      const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${content}\r\n--${boundary}--`;
      const res = await Sync.api('POST', `${UPLOAD}/files?uploadType=multipart&fields=id`, { body, type: `multipart/related; boundary=${boundary}` });
      return (await res.json()).id;
    },
    // Scarica la copia, la unisce voce per voce, ricarica la versione unita.
    // password serve solo la prima volta su un telefono (o dopo un cambio).
    async run(engine, password) {
      if (running) return running;
      running = (async () => {
        const files = await Sync.listFiles();
        const mainId = files.get(MAIN_FILE) || null;
        let remoteFiles = [];
        if (mainId) {
          const payload = await engine.openCloudEnvelope(await Sync.download(mainId), password);
          await engine.mergeRemote(payload.state);
          remoteFiles = payload.files || [];
          for (const name of remoteFiles) {
            if (await engine.hasFile(name)) continue;
            const fid = files.get(`file-${name}.json`);
            if (fid) await engine.importCloudFile(name, await Sync.download(fid));
          }
        } else if (!engine.cloudReady) {
          if (!password) { const e = new Error(tr('sync_need_password')); e.passwordRequired = true; throw e; }
          await engine.setupCloudKey(password);
        }
        const envelope = await engine.cloudEnvelope();
        for (const d of engine.rows('documents')) {
          if (d.deleted_at || !d.stored_name || files.has(`file-${d.stored_name}.json`)) continue;
          const enc = await engine.cloudFile(d.stored_name);
          if (enc) await Sync.upload(`file-${d.stored_name}.json`, enc);
        }
        await Sync.upload(MAIN_FILE, envelope, mainId);
        await Sync.runShares(engine);
        setPref(SYNC_KEY, { ...Sync.settings(), on: true, last: new Date().toISOString(), error: '' });
      })();
      try { return await running; } catch (e) {
        if (!e.passwordRequired && !(e.data && e.data.passwordRequired)) setPref(SYNC_KEY, { ...Sync.settings(), error: e.message });
        throw e;
      } finally { running = null; }
    },
    // Voci del vault condivise: chiave pubblica di ciascuno in un file
    // memento-identity.json, ogni voce in un file memento-share-<id>.json
    // condiviso su Drive con le persone (lettura o modifica).
    async grant(fileId, email, role, notify) {
      const perms = (await (await Sync.api('GET', `${DRIVE}/files/${fileId}/permissions?fields=permissions(id,emailAddress,role)`)).json()).permissions || [];
      const has = perms.find((p) => (p.emailAddress || '').toLowerCase() === email);
      if (has) {
        if (has.role !== role && has.role !== 'owner') await Sync.api('PATCH', `${DRIVE}/files/${fileId}/permissions/${has.id}`, { body: JSON.stringify({ role }), type: 'application/json' });
        return;
      }
      const qs = notify ? `sendNotificationEmail=true&emailMessage=${encodeURIComponent(tr('share_email_message'))}` : 'sendNotificationEmail=false';
      await Sync.api('POST', `${DRIVE}/files/${fileId}/permissions?${qs}`, { body: JSON.stringify({ type: 'user', role, emailAddress: email }), type: 'application/json' });
    },
    async revoke(fileId, email) {
      const perms = (await (await Sync.api('GET', `${DRIVE}/files/${fileId}/permissions?fields=permissions(id,emailAddress,role)`)).json()).permissions || [];
      const has = perms.find((p) => (p.emailAddress || '').toLowerCase() === email && p.role !== 'owner');
      if (has) await Sync.api('DELETE', `${DRIVE}/files/${fileId}/permissions/${has.id}`);
    },
    async runShares(engine) {
      const email = Sync.settings().email;
      if (!email) return;
      const ident = await engine.ensureIdentity(email);
      const mine = await Sync.query("name = 'memento-identity.json' and 'me' in owners and trashed = false");
      const identityId = await Sync.upload('memento-identity.json', { email, publicJwk: ident.publicJwk }, mine[0] && mine[0].id, false);
      for (const f of await Sync.query("name = 'memento-identity.json' and not 'me' in owners and trashed = false", 'files(id,owners(emailAddress))')) {
        const owner = ((f.owners || [])[0] || {}).emailAddress;
        const c = await Sync.download(f.id);
        if (owner && c && String(c.email).toLowerCase() === owner.toLowerCase()) await engine.learnContact(owner, c.publicJwk);
      }
      const ids = [];
      for (const f of await Sync.query("name contains 'memento-share-' and trashed = false")) {
        const c = await Sync.download(f.id);
        if (!c || !c.id) continue;
        ids.push(c.id);
        const res = await engine.applyShareFile(c, f.id);
        // In attesa della nostra chiave: la si rende leggibile a chi condivide.
        if (res.status === 'pending' && res.owner) await Sync.grant(identityId, res.owner.toLowerCase(), 'reader', false);
      }
      await engine.dropMissingShares(ids);
      for (const o of await engine.shareOutbox()) {
        const fileId = await Sync.upload(`memento-share-${o.file.id}.json`, o.file, o.fileId, false);
        if (o.isOwner) {
          for (const m of o.members) await Sync.grant(fileId, m.email, m.role === 'writer' ? 'writer' : 'reader', true);
          for (const gone of o.removed) await Sync.revoke(fileId, gone);
        }
        await engine.markShared(o.entryId, fileId, o.pending);
      }
    },

    // Sincronizzazione automatica: solo se gia' collegata e con un accesso
    // Google ancora valido (niente finestre inattese mentre si lavora).
    async auto(engine) {
      if (!Sync.settings().on || !engine.cloudReady || !(await Sync.token(false))) return;
      try { await Sync.run(engine); } catch (_) { /* resta l'errore nello stato */ }
    },
    disconnect() {
      token = null; tokenUntil = 0;
      setPref(SYNC_KEY, { on: false, last: null, error: '' });
      try { plugin('SocialLogin').logout({ provider: 'google' }); } catch (_) { /* gia' scollegato */ }
    },
    renderPanel(block, ui, engine) {
      const state = block.querySelector('[data-sync-state]');
      const actions = block.querySelector('[data-sync-actions]');
      const paint = () => {
        const s = Sync.settings();
        actions.innerHTML = '';
        if (!Sync.configured()) { state.textContent = tr('sync_not_configured'); return; }
        if (!s.on) {
          state.textContent = tr('sync_off');
          const b = ui.el(`<button type="button" class="btn btn-primary">${esc(tr('sync_connect'))}</button>`);
          b.addEventListener('click', () => go());
          actions.appendChild(b);
          return;
        }
        state.textContent = s.error ? tr('sync_error', { msg: s.error }) : (s.last ? tr('sync_last', { when: new Date(s.last).toLocaleString() }) : tr('sync_on'));
        const now = ui.el(`<button type="button" class="btn btn-primary">${esc(tr('sync_now'))}</button>`);
        const off = ui.el(`<button type="button" class="btn btn-ghost">${esc(tr('sync_disconnect'))}</button>`);
        now.addEventListener('click', () => go());
        off.addEventListener('click', () => { Sync.disconnect(); paint(); });
        actions.append(now, off);
      };
      const askPassword = () => new Promise((resolve) => {
        const form = ui.el(`<form class="modal-body" style="padding:0"><p class="card-sub">${esc(tr('sync_password_why'))}</p>
          <div class="form-row"><label>${esc(tr('local_password_current'))}</label><input type="password" name="p" required autocomplete="current-password" /></div>
          <div class="form-actions"><button type="button" class="btn btn-ghost" data-cancel>${esc(tr('btn_cancel'))}</button><button type="submit" class="btn btn-primary">${esc(tr('btn_confirm'))}</button></div></form>`);
        form.addEventListener('submit', (e) => { e.preventDefault(); ui.closeModal(); resolve(form.p.value); });
        form.querySelector('[data-cancel]').addEventListener('click', () => { ui.closeModal(); resolve(null); });
        ui.openModal(tr('sync_title_password'), form);
      });
      const go = async (password) => {
        state.textContent = tr('sync_running');
        try {
          await Sync.run(engine, password);
          ui.toast(tr('sync_done'));
        } catch (e) {
          if (e.passwordRequired || (e.data && e.data.passwordRequired)) {
            const p = await askPassword();
            if (p) return go(p);
          } else ui.toast(e.message);
        }
        paint();
      };
      paint();
    },
  };

  // ==================================================================
  // AGGIORNAMENTI: all'apertura confronta la versione installata con le
  // release "app-v*" di GitHub; se c'e' di meglio propone di installarla.
  // ==================================================================
  const UPDATE_KEY = 'memento-update';
  const RELEASES = 'https://api.github.com/repos/perpetux/Memento/releases?per_page=20';
  const cmpVer = (a, b) => {
    const pa = String(a).split(/[.-]/).map((x) => parseInt(x, 10) || 0);
    const pb = String(b).split(/[.-]/).map((x) => parseInt(x, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
    }
    return 0;
  };
  // Freccia che scende nel vassoio finche' si scarica; alla fine il ✓ di MementoMotion.
  const ARROW = '<svg class="upd-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><g class="upd-fre"><path d="M12 4v11M7 10l5 5 5-5"/></g><path d="M5 20h14"/></svg>';
  const Update = {
    // Solo nella versione GitHub: sul Play Store aggiorna Google Play.
    available: () => CANALE === 'github' && !!plugin('ApkUpdater'),
    async current() {
      const App = plugin('App');
      try { return (await App.getInfo()).version; } catch (_) { return null; }
    },
    // Ultima release con un APK allegato: { version, url, notes }.
    async latest() {
      const r = await fetch(RELEASES, { headers: { Accept: 'application/vnd.github+json' } });
      if (!r.ok) throw new Error(tr('update_check_failed'));
      const list = await r.json();
      let best = null;
      for (const rel of list) {
        const m = /^app-v(\d+\.\d+\.\d+)$/.exec(rel.tag_name || '');
        const apk = (rel.assets || []).find((a) => /\.apk$/i.test(a.name));
        if (!m || rel.draft || !apk) continue;
        if (!best || cmpVer(m[1], best.version) > 0) best = { version: m[1], url: apk.browser_download_url, size: apk.size };
      }
      return best;
    },
    // Nuova versione rispetto a quella installata, oppure null.
    async check() {
      const [cur, last] = await Promise.all([Update.current(), Update.latest()]);
      return cur && last && cmpVer(last.version, cur) > 0 ? last : null;
    },
    async install(rel, onProgress) {
      const U = plugin('ApkUpdater');
      if (!(await U.canInstall()).value) {
        await U.openInstallSettings();
        throw Object.assign(new Error(tr('update_allow_install')), { needPermission: true });
      }
      const h = await U.addListener('progress', (e) => onProgress && onProgress(e.percent));
      try { await U.downloadAndInstall({ url: rel.url }); } finally { h.remove(); }
    },
    // Riquadro con versione, avanzamento e tasti.
    offer(ui, rel) {
      const mb = rel.size ? ` · ${(rel.size / 1048576).toFixed(1)} MB` : '';
      const body = ui.el(`<div class="modal-body" style="padding:0">
        <p class="update-version">${esc(tr('update_version', { v: rel.version }))}${esc(mb)}</p>
        <div class="update-bar hidden"><span></span></div>
        <div class="form-actions"><button type="button" class="btn btn-ghost" data-later>${esc(tr('update_later'))}</button>
        <button type="button" class="btn btn-primary" data-go>${ARROW}<span>${esc(tr('update_install'))}</span></button></div></div>`);
      const bar = body.querySelector('.update-bar');
      const go = body.querySelector('[data-go]');
      const label = (t) => { go.querySelector('span').textContent = t; };
      body.querySelector('[data-later]').addEventListener('click', () => {
        setPref(UPDATE_KEY, { later: rel.version, at: Date.now() });
        ui.closeModal();
      });
      go.addEventListener('click', async () => {
        go.disabled = true; go.classList.add('is-down');
        bar.classList.remove('hidden');
        try {
          await Update.install(rel, (p) => { bar.firstElementChild.style.width = `${p}%`; label(`${p}%`); });
          go.classList.remove('is-down');
          if (window.MementoMotion) { go.innerHTML = window.MementoMotion.CHECK; await new Promise((ok) => setTimeout(ok, 700)); }
          ui.closeModal();
        } catch (e) {
          ui.toast(e.message);
          go.disabled = false; go.classList.remove('is-down');
          label(e.needPermission ? tr('update_retry') : tr('update_install'));
          bar.classList.add('hidden');
        }
      });
      ui.openModal(tr('update_title'), body);
    },
    // All'apertura: una volta, dopo lo sblocco. "Piu' tardi" vale un giorno.
    async onStart() {
      if (!Update.available()) return;
      let rel;
      try { rel = await Update.check(); } catch (_) { return; }
      if (!rel) return;
      const p = pref(UPDATE_KEY, {});
      if (p.later === rel.version && Date.now() - (p.at || 0) < 24 * 3600 * 1000) return;
      const show = () => {
        const ui = window.MementoUI;
        if (!ui || !ui.isReady() || document.querySelector('.modal-backdrop')) { setTimeout(show, 800); return; }
        Update.offer(ui, rel);
      };
      show();
    },
    // Blocco nelle Impostazioni: versione installata e controllo a mano.
    // Riga nelle Impostazioni: controllo a mano (la versione installata e'
    // nella riga Versione).
    block(ui) {
      let busy = false;
      const row = ui.setRow({
        icon: 'arrows-clockwise', label: tr('update_check'),
        onClick: async () => {
          if (busy) return;
          busy = true; row.classList.add('is-busy');
          try {
            const rel = await Update.check();
            if (rel) Update.offer(ui, rel); else ui.toast(tr('update_none'));
          } catch (e) { ui.toast(e.message); }
          busy = false; row.classList.remove('is-busy');
        },
      });
      return row;
    },
  };

  // ==================================================================
  // COPIA SUL SERVER DI CASA: stessa copia cifrata di Google Drive (file
  // principale + un file per documento), salvata sul server Memento con la
  // chiave creata nelle sue Impostazioni. Il server non la puo' leggere.
  // ==================================================================
  const SERVER_KEY = 'memento-server-backup';
  const SERVER_MAIN = 'memento-cloud.json';
  let serverRunning = null;
  const ServerSync = {
    settings: () => pref(SERVER_KEY, { url: '', token: '', last: null, error: '' }),
    connected: () => { const s = ServerSync.settings(); return !!(s.url && s.token); },
    // Codice mostrato dal server: "MEMENTO-BK1 <indirizzo> <chiave>".
    parseCode(text) {
      const m = /^MEMENTO-BK1\s+(https?:\/\/\S+)\s+([A-Za-z0-9_-]{16,})$/.exec(String(text || '').trim());
      if (!m) throw new Error(tr('srvbk_code_invalid'));
      return { url: m[1].replace(/\/+$/, ''), token: m[2] };
    },
    async api(method, name, body) {
      const s = ServerSync.settings();
      const res = await fetch(`${s.url}/api/app-store/phone/files${name ? `/${encodeURIComponent(name)}` : ''}`, {
        method, headers: { Authorization: `Bearer ${s.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (res.status === 401) throw new Error(tr('srvbk_key_invalid'));
      if (!res.ok) throw new Error(tr('srvbk_http', { status: res.status }));
      return res;
    },
    // Unisce la copia del server con il telefono e carica la versione unita.
    // password serve solo la prima volta (o se la copia ha un'altra password).
    async run(engine, password) {
      if (serverRunning) return serverRunning;
      serverRunning = (async () => {
        const names = new Set((await (await ServerSync.api('GET')).json()).map((f) => f.name));
        if (names.has(SERVER_MAIN)) {
          const payload = await engine.openCloudEnvelope(await (await ServerSync.api('GET', SERVER_MAIN)).json(), password);
          await engine.mergeRemote(payload.state);
          for (const name of payload.files || []) {
            if (await engine.hasFile(name) || !names.has(`file-${name}.json`)) continue;
            await engine.importCloudFile(name, await (await ServerSync.api('GET', `file-${name}.json`)).json());
          }
        } else if (!engine.cloudReady) {
          if (!password) { const e = new Error(tr('sync_need_password')); e.passwordRequired = true; throw e; }
          await engine.setupCloudKey(password);
        }
        const envelope = await engine.cloudEnvelope();
        for (const d of engine.rows('documents')) {
          if (d.deleted_at || !d.stored_name || names.has(`file-${d.stored_name}.json`)) continue;
          const enc = await engine.cloudFile(d.stored_name);
          if (enc) await ServerSync.api('PUT', `file-${d.stored_name}.json`, enc);
        }
        await ServerSync.api('PUT', SERVER_MAIN, envelope);
        setPref(SERVER_KEY, { ...ServerSync.settings(), last: new Date().toISOString(), error: '' });
      })();
      try { return await serverRunning; } catch (e) {
        if (!e.passwordRequired && !(e.data && e.data.passwordRequired)) setPref(SERVER_KEY, { ...ServerSync.settings(), error: e.message });
        throw e;
      } finally { serverRunning = null; }
    },
    async auto(engine) {
      if (!ServerSync.connected() || !engine.cloudReady) return;
      try { await ServerSync.run(engine); } catch (_) { /* resta l'errore nello stato */ }
    },
    disconnect() { setPref(SERVER_KEY, { url: '', token: '', last: null, error: '' }); },
    block(ui, engine) {
      const b = ui.el(`<div class="section-block"><h3>${esc(tr('srvbk_title'))}</h3><p class="card-sub" data-state></p>
        <div class="card-actions" style="padding-top:10px" data-actions></div></div>`);
      const state = b.querySelector('[data-state]');
      const actions = b.querySelector('[data-actions]');
      const btn = (label, primary, fn) => { const x = ui.el(`<button type="button" class="btn${primary ? ' btn-primary' : ''}"></button>`); x.textContent = label; x.addEventListener('click', fn); actions.appendChild(x); return x; };
      const askPassword = () => new Promise((resolve) => {
        const form = ui.el(`<form class="modal-body" style="padding:0">
          <div class="form-row"><label>${esc(tr('local_password_current'))}</label><input type="password" name="p" required autocomplete="current-password" /></div>
          <div class="form-actions"><button type="button" class="btn btn-ghost" data-cancel>${esc(tr('btn_cancel'))}</button><button type="submit" class="btn btn-primary">${esc(tr('btn_confirm'))}</button></div></form>`);
        form.addEventListener('submit', (e) => { e.preventDefault(); ui.closeModal(); resolve(form.p.value); });
        form.querySelector('[data-cancel]').addEventListener('click', () => { ui.closeModal(); resolve(null); });
        ui.openModal(tr('sync_title_password'), form);
      });
      const go = async (password) => {
        state.textContent = tr('sync_running');
        try { await ServerSync.run(engine, password); ui.toast(tr('srvbk_done')); } catch (e) {
          if (e.passwordRequired || (e.data && e.data.passwordRequired)) { const p = await askPassword(); if (p) return go(p); } else ui.toast(e.message);
        }
        paint();
      };
      const connect = async (text) => {
        try { const c = ServerSync.parseCode(text); setPref(SERVER_KEY, { ...ServerSync.settings(), ...c, error: '' }); } catch (e) { ui.toast(e.message); return; }
        await go();
      };
      const paint = () => {
        const s = ServerSync.settings();
        actions.innerHTML = '';
        if (!ServerSync.connected()) {
          state.textContent = '';
          btn(tr('srvbk_scan'), true, async () => { const r = await ui.scanCode(); if (r) connect(r.text); });
          btn(tr('srvbk_paste'), false, async () => { const v = await ui.askValue(tr('srvbk_paste'), { label: tr('srvbk_code_label') }); if (v) connect(v); });
          return;
        }
        let host = s.url; try { host = new URL(s.url).host; } catch (_) { /* resta l'indirizzo */ }
        state.textContent = s.error ? tr('sync_error', { msg: s.error }) : s.last ? tr('srvbk_last', { host, when: new Date(s.last).toLocaleString(window.MementoI18n.getLang() === 'en' ? 'en-GB' : 'it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) }) : host;
        btn(tr('srvbk_now'), true, () => go());
        btn(tr('sync_disconnect'), false, () => { ServerSync.disconnect(); paint(); });
      };
      paint();
      return b;
    },
  };


  // ==================================================================
  // SOSTIENI MEMENTO
  // ==================================================================
  // Play Store: mance con Google Play (prodotti a consumo creati in Play
  // Console con questi ID), un link a pagamenti esterni non e' permesso.
  // GitHub: link a Ko-fi, se la pagina e' indicata in canale.json.
  const TIPS = [['mancia_piccola', 'tip_small', 'coffee'], ['mancia_grande', 'tip_big', 'hand-heart']];
  const Tips = {
    prices: null,
    block(ui) {
      const kofi = /^https:\/\/ko-fi\.com\/[^/]+$/.test(CONFIG.kofi || '') ? CONFIG.kofi : '';
      const D = plugin('Donazioni');
      if (CANALE === 'play' ? !D : !kofi) return null;
      // Righe come in Sintonia: Ko-fi (GitHub) o le due mance col prezzo di Play.
      if (CANALE === 'github') return ui.setRow({ icon: 'heart', label: 'Ko-fi', href: kofi });
      const rows = TIPS.map(([id, label, ic]) => [id, ui.setRow({
        icon: ic, label: tr(label), disabled: true,
        onClick: () => D.compra({ id }).catch(() => ui.toast(tr('tip_unavailable'))),
      })]);
      const b = ui.setRows(...rows.map((x) => x[1]));
      const paint = () => rows.forEach(([id, r]) => {
        const p = Tips.prices && Tips.prices[id];
        r.setValue(p || '');
        r.disabled = !p;
        r.classList.toggle('is-off', !p);
      });
      if (Tips.prices) paint();
      else {
        D.prodotti().then((res) => {
          Tips.prices = {};
          for (const p of (res && res.prodotti) || []) Tips.prices[p.id] = p.prezzo;
          paint();
        }).catch(() => {});
      }
      return b;
    },
    listen() {
      const D = plugin('Donazioni');
      if (CANALE !== 'play' || !D || Tips.listening) return;
      Tips.listening = true;
      D.addListener('donazione', (d) => {
        const ui = window.MementoUI;
        if (!ui) return;
        if (d.esito === 'grazie') ui.toast(tr('tip_thanks'));
        else if (d.esito === 'attesa') ui.toast(tr('tip_pending'));
        else if (d.esito === 'errore' || d.esito === 'non_disponibile') ui.toast(tr('tip_unavailable'));
      });
    },
  };
  Tips.listen();

  window.MementoNative = { Notify, Device, FlightLive, Bio, Sync, Update, ServerSync, Tips, canale: CANALE };
})();
