'use strict';
// Telegram nella versione GitHub dell'app (TDLib nativo, come in Sintonia).
// Tre usi, tutti con file gia' cifrati dall'app: Telegram vede solo buste
// illeggibili.
//  1. COPIA: la stessa copia cifrata di Google Drive e del server di casa
//     (file principale + un file per documento) in un canale privato creato
//     apposta o nei Messaggi salvati. Si apre solo con la password principale.
//  2. CHIAVI: nella chat con un contatto il telefono manda la sua chiave
//     pubblica (memento-id.json). La chiave arriva dall'account Telegram del
//     contatto, quindi e' sua; da li' si cifra solo per lui.
//  3. CONDIVISIONE: un elemento qualsiasi mandato una volta (.memento cifrato
//     per il contatto, #mementoinvio) oppure una voce del Vault condivisa che
//     resta aggiornata (memento-share-<id>.json, #mementoshare, ogni modifica
//     = messaggio nuovo e quello vecchio cancellato).
// Se il plugin non c'e' (browser, versione Play) non fa niente.
(function () {
  const Cap = window.Capacitor;
  const P = () => (Cap && Cap.Plugins && Cap.Plugins.MementoTelegram) || null;
  const CONFIG = window.MEMENTO_CONFIG || {};
  const tr = (k, p) => window.MementoI18n.t(k, p);
  const pref = (key, def) => { try { return { ...def, ...JSON.parse(localStorage.getItem(key) || '{}') }; } catch (_) { return { ...def }; } };
  const setPref = (key, value) => localStorage.setItem(key, JSON.stringify(value));
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const KEY = 'memento-telegram';
  const TAG_BACKUP = '#mementobackup';
  const TAG_ID = '#mementoid';
  const TAG_SEND = '#mementoinvio';
  const TAG_SHARE = '#mementoshare';
  const MAIN = 'memento-cloud.json';
  const ID_FILE = 'memento-id.json';
  const isShareName = (n) => /^memento-share-[0-9a-f]{32}\.json$/.test(n || '');

  // on = accesso fatto (si riprende la sessione all'avvio)
  // backup = {on, chat, title, kind: 'channel'|'saved', last, error}
  // names = {userId: nome} per mostrare le persone; idSent = {userId: impronta}
  // since = data (s) dell'ultimo controllo dei messaggi in arrivo
  // queue = elementi da mandare appena arriva la chiave del contatto
  const settings = () => pref(KEY, { on: false, backup: { on: false }, names: {}, idSent: {}, since: 0, queue: [], last: null, error: '' });
  const save = (patch) => setPref(KEY, { ...settings(), ...patch });

  const S = { disp: null, perche: '', stato: null, rete: '', me: null, listeners: new Set(), checking: null };
  const tipo = () => (S.stato && S.stato['@type']) || '';
  const ready = () => tipo() === 'authorizationStateReady';

  function tgErr(x) {
    const e = new Error((x && x.message) || 'Telegram');
    e.code = x && x.code;
    return e;
  }
  async function req(q) {
    const p = P();
    if (!p) throw new Error('Telegram');
    const r = await p.chiedi({ q });
    const x = r && r.r;
    if (!x || x['@type'] === 'error') throw tgErr(x);
    return x;
  }
  function errText(e) {
    const m = String((e && e.message) || '');
    if (/PHONE_NUMBER_INVALID|PHONE_NUMBER_BANNED/.test(m)) return tr('tg_err_phone');
    if (/PHONE_CODE_INVALID|PHONE_CODE_EMPTY/.test(m)) return tr('tg_err_code');
    if (/PHONE_CODE_EXPIRED/.test(m)) return tr('tg_err_code_expired');
    if (/PASSWORD_HASH_INVALID/.test(m)) return tr('tg_err_password');
    if ((e && e.code === 429) || /FLOOD|Too Many/i.test(m)) return tr('tg_err_flood');
    return tr('tg_err_generic');
  }

  function update(d) {
    if (!d) return;
    S.disp = !!d.disponibile; S.perche = d.perche || '';
    if (d.stato) S.stato = d.stato;
    if (d.rete) S.rete = d.rete;
    const t = tipo();
    if (t === 'authorizationStateReady') {
      if (!settings().on) save({ on: true });
      if (!S.me) loadMe();
    }
    if (t === 'authorizationStateClosed' || t === 'authorizationStateLoggingOut') S.me = null;
    S.listeners.forEach((f) => { try { f(); } catch (_) { /* vista chiusa */ } });
  }
  let wired = false;
  function wire() {
    const p = P();
    if (wired || !p || !p.addListener) return;
    wired = true;
    try { Promise.resolve(p.addListener('tgStato', update)).catch(() => {}); } catch (_) { /* niente eventi */ }
  }
  // Disponibile in questa build? Se l'utente aveva fatto l'accesso, si
  // riprende la sessione.
  function check(start) {
    const p = P();
    if (CONFIG.canale === 'play' || !p) { S.disp = false; return Promise.resolve(false); }
    wire();
    if (S.checking && !start) return S.checking;
    S.checking = p.stato({ avvia: !!(start || settings().on) }).then((d) => { update(d); return S.disp; }, () => { S.disp = false; return false; });
    return S.checking;
  }
  async function loadMe() {
    try {
      const u = await req({ '@type': 'getMe' });
      S.me = { id: u.id, name: [u.first_name, u.last_name].filter(Boolean).join(' '), phone: u.phone_number ? `+${u.phone_number}` : '' };
      S.listeners.forEach((f) => { try { f(); } catch (_) { /* */ } });
    } catch (_) { /* riprova alla prossima */ }
    return S.me;
  }
  // Aspetta che la sessione sia pronta (all'avvio TDLib ci mette qualche secondo).
  async function whenReady(ms = 20000) {
    await check();
    if (!S.disp) throw new Error(tr('tg_not_available'));
    const end = Date.now() + ms;
    while (!ready()) {
      if (Date.now() > end || /Closed|WaitPhone|WaitCode|WaitPassword|WaitEmail|WaitRegistration/.test(tipo())) throw new Error(tr('tg_not_connected'));
      await new Promise((r) => setTimeout(r, 400));
    }
    if (!S.me) await loadMe();
    if (!S.me) throw new Error(tr('tg_not_connected'));
    return S.me;
  }
  const connected = () => S.disp && ready();

  // ---------------- file ----------------
  async function sendDoc(chatId, name, text, caption) {
    const { path } = await P().scriviFile({ nome: name, testo: text });
    return req({
      '@type': 'sendMessage', chat_id: chatId,
      options: { '@type': 'messageSendOptions', disable_notification: true },
      input_message_content: {
        '@type': 'inputMessageDocument',
        document: { '@type': 'inputDocument', document: { '@type': 'inputFileLocal', path }, disable_content_type_detection: true },
        caption: { '@type': 'formattedText', text: caption },
      },
    });
  }
  async function readDoc(m, again) {
    const f = m.content.document.document;
    const x = await req({ '@type': 'downloadFile', file_id: f.id, priority: 16, offset: 0, limit: 0, synchronous: true });
    if (!x || !x.local || !x.local.path) throw new Error('Telegram: file');
    try {
      const { testo } = await P().leggiFile({ path: x.local.path });
      return JSON.parse(testo);
    } catch (e) {
      // Messaggio mandato da qui: TDLib ricorda l'originale nella cache, che
      // puo' essere stato tolto. Si dimentica la copia locale e si riscarica.
      if (again || !/mancante/.test(String((e && e.message) || e))) throw e;
      try { await req({ '@type': 'deleteFile', file_id: f.id }); } catch (_) { /* niente da togliere */ }
      return readDoc(m, true);
    }
  }
  const docName = (m) => (m && m.content && m.content['@type'] === 'messageDocument' && m.content.document && m.content.document.file_name) || '';
  const senderId = (m) => (m && m.sender_id && m.sender_id['@type'] === 'messageSenderUser' ? m.sender_id.user_id : 0);
  // Tutti i documenti di una chat (dal piu' recente), finche' stop(m) non dice basta.
  async function chatDocs(chatId, stop) {
    const out = [];
    let from = 0;
    for (let i = 0; i < 50; i++) {
      const r = await req({ '@type': 'searchChatMessages', chat_id: chatId, query: '', from_message_id: from, offset: 0, limit: 100, filter: { '@type': 'searchMessagesFilterDocument' } });
      const list = r.messages || [];
      for (const m of list) { if (stop && stop(m)) return out; out.push(m); }
      if (!list.length || !r.next_from_message_id) break;
      from = r.next_from_message_id;
    }
    return out;
  }
  async function privateChat(userId) {
    const c = await req({ '@type': 'createPrivateChat', user_id: Number(userId), force: false });
    return c.id;
  }
  async function deleteMsgs(chatId, ids) {
    if (!ids.length) return;
    try { await req({ '@type': 'deleteMessages', chat_id: chatId, message_ids: ids, revoke: true }); } catch (_) { /* gia' cancellati */ }
  }

  // ---------------- persone ----------------
  function rememberName(id, name) {
    if (!id || !name) return;
    const s = settings();
    if (s.names[id] === name) return;
    save({ names: { ...s.names, [id]: name } });
  }
  async function userName(id) {
    const known = settings().names[id];
    if (known) return known;
    try {
      const u = await req({ '@type': 'getUser', user_id: Number(id) });
      const n = [u.first_name, u.last_name].filter(Boolean).join(' ') || (u.usernames && u.usernames.active_usernames && `@${u.usernames.active_usernames[0]}`) || String(id);
      rememberName(id, n);
      return n;
    } catch (_) { return String(id); }
  }
  // Nome da mostrare per un membro di una condivisione ("tg:123" -> "Nome").
  function label(who) {
    const m = /^tg:(\d+)$/.exec(String(who || ''));
    if (!m) return String(who || '');
    return settings().names[m[1]] || tr('tg_contact');
  }
  async function contacts() {
    await whenReady();
    const r = await req({ '@type': 'getContacts' });
    const out = [];
    for (const id of r.user_ids || []) {
      try {
        const u = await req({ '@type': 'getUser', user_id: id });
        const name = [u.first_name, u.last_name].filter(Boolean).join(' ') || String(id);
        rememberName(id, name);
        out.push({ id, name, phone: u.phone_number ? `+${u.phone_number}` : '' });
      } catch (_) { /* utente non leggibile */ }
    }
    out.sort((a, b) => a.name.localeCompare(b.name));
    return out;
  }

  // ---------------- chiavi ----------------
  // L'identita' del telefono per le condivisioni e' "tg:<id dell'account>".
  async function identity(engine) {
    const me = await whenReady();
    const cur = engine.myEmail();
    if (!cur || cur.startsWith('tg:')) await engine.ensureIdentity(`tg:${me.id}`);
    // Nome del telefono (quello che vede chi riceve): se manca, quello di Telegram.
    if (!engine.identityName() && me.name) await engine.setIdentityName(me.name);
    return engine.state.settings.identity;
  }
  const fingerprint = (jwk) => `${jwk && jwk.x}|${jwk && jwk.y}`;
  // Manda la propria chiave pubblica nella chat con il contatto (una volta,
  // o di nuovo se la chiave e' cambiata).
  async function sendIdentity(engine, userId) {
    const ident = await identity(engine);
    const fp = fingerprint(ident.publicJwk);
    if (settings().idSent[userId] === fp) return;
    const chat = await privateChat(userId);
    const name = engine.identityName() || (S.me && S.me.name) || '';
    await sendDoc(chat, ID_FILE, JSON.stringify({ format: 'memento-id', v: 1, tg: S.me.id, name, publicJwk: ident.publicJwk }), `Memento ${TAG_ID}`);
    save({ idSent: { ...settings().idSent, [userId]: fp } });
  }

  // ---------------- invio di un elemento ----------------
  // Con la chiave del contatto: subito. Senza: si manda la nostra e l'elemento
  // parte quando arriva la sua (il suo Memento risponde da solo).
  async function sendItem(engine, type, id, what, userId) {
    await identity(engine);
    const pub = (engine.state.settings.contacts || {})[`tg:${userId}`];
    if (!pub) {
      await sendIdentity(engine, userId);
      const q = settings().queue.filter((x) => !(x.user === userId && JSON.stringify(x.type) === JSON.stringify(type) && x.id === id));
      save({ queue: [...q, { user: userId, type, id: id ?? null, what: String(what || '').slice(0, 80), at: Date.now() }] });
      return { queued: true, name: await userName(userId) };
    }
    const sealed = await engine.sealTransfer(type, id, { publicJwk: pub });
    sealed.from = (S.me && S.me.name) || sealed.from;
    const chat = await privateChat(userId);
    await sendIdentity(engine, userId);
    const fname = `${String(what || 'memento').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 40) || 'memento'}.memento`;
    await sendDoc(chat, fname, JSON.stringify(sealed), `Memento ${TAG_SEND}`);
    return { queued: false, name: await userName(userId) };
  }
  async function flushQueue(engine) {
    const q = settings().queue;
    if (!q.length) return;
    const contactsMap = engine.state.settings.contacts || {};
    const left = [];
    for (const it of q) {
      if (!contactsMap[`tg:${it.user}`] || Date.now() - it.at > 30 * 86400000) { if (Date.now() - it.at <= 30 * 86400000) left.push(it); continue; }
      try { await sendItem(engine, it.type, it.id, it.what, it.user); } catch (_) { left.push(it); }
    }
    save({ queue: left });
  }

  // ---------------- arrivi e condivisioni ----------------
  let running = null;
  let onReceived = null; // (esito di importTransfer) -> avviso nell'interfaccia
  async function syncShares(engine) {
    if (running) return running;
    running = (async () => {
      if (!engine.unlocked) throw new Error(tr('tg_not_connected'));
      const me = await whenReady();
      await identity(engine);
      const st = settings();
      const seen = new Set(engine.state.settings.tgSeen || []);
      // Primo giro: gli ultimi 90 giorni. Poi dall'ultimo controllo con un
      // giorno di margine (i messaggi in arrivo hanno l'ora del server).
      const since = st.since ? st.since - 86400 : Math.floor(Date.now() / 1000) - 90 * 86400;
      const found = [];
      const add = (m) => {
        const n = docName(m);
        if (m.date >= since && (n === ID_FILE || isShareName(n) || /\.memento$/.test(n)) && !found.some((x) => x.chat_id === m.chat_id && x.id === m.id)) found.push(m);
      };
      // Chat private con messaggi dall'ultimo controllo: i documenti di
      // ciascuna (come la scheda File della chat). La ricerca globale qui
      // sotto resta come aggiunta: con il testo vuoto non sempre risponde.
      try { await req({ '@type': 'loadChats', chat_list: { '@type': 'chatListMain' }, limit: 100 }); } catch (_) { /* gia' caricate */ }
      let chatIds = [];
      try { chatIds = (await req({ '@type': 'getChats', chat_list: { '@type': 'chatListMain' }, limit: 100 })).chat_ids || []; } catch (_) { /* nessuna */ }
      for (const id of chatIds) {
        let c;
        try { c = await req({ '@type': 'getChat', chat_id: id }); } catch (_) { continue; }
        if (!c || !c.type || c.type['@type'] !== 'chatTypePrivate' || c.type.user_id === me.id) continue;
        if (c.last_message && c.last_message.date < since) continue;
        try { (await chatDocs(id, (m) => m.date < since)).forEach(add); } catch (_) { /* chat non leggibile */ }
      }
      let offset = '';
      for (let i = 0; i < 20; i++) {
        let r;
        try {
          r = await req({ '@type': 'searchMessages', chat_list: null, query: '', offset, limit: 100,
          filter: { '@type': 'searchMessagesFilterDocument' }, chat_type_filter: { '@type': 'searchMessagesChatTypeFilterPrivate' }, min_date: since, max_date: 0 });
        } catch (_) { break; }
        const list = r.messages || [];
        let old = false;
        for (const m of list) { if (m.date < since) old = true; else add(m); }
        if (old || !list.length || !r.next_offset) break;
        offset = r.next_offset;
      }
      found.sort((a, b) => a.date - b.date || a.id - b.id);
      const now = Math.floor(Date.now() / 1000);
      // 1. chiavi dei contatti (prima, servono per il resto)
      const answer = new Set();
      for (const m of found.filter((x) => docName(x) === ID_FILE && senderId(x) !== me.id)) {
        const k = `${m.chat_id}:${m.id}`;
        const from = senderId(m);
        try {
          const id = await readDoc(m);
          // la chiave vale solo se dichiara lo stesso account che l'ha mandata
          if (id && id.format === 'memento-id' && Number(id.tg) === Number(from) && id.publicJwk) {
            await engine.learnContact(`tg:${from}`, id.publicJwk);
            if (id.name) rememberName(from, String(id.name).slice(0, 60)); else await userName(from);
            answer.add(from);
          }
        } catch (_) { /* file illeggibile */ }
        seen.add(k);
      }
      // 2. elementi mandati a noi
      for (const m of found.filter((x) => /\.memento$/.test(docName(x)) && senderId(x) !== me.id)) {
        const k = `${m.chat_id}:${m.id}`;
        if (seen.has(k)) continue;
        const from = senderId(m);
        answer.add(from);
        try {
          const env = await readDoc(m);
          env.from = await userName(from);
          const got = await engine.receiveTransfer(env);
          seen.add(k);
          if (onReceived) onReceived(got);
        } catch (e) {
          // preparato per un altro telefono (o per la nostra vecchia chiave): si salta
          seen.add(k);
        }
      }
      // 3. voci del Vault condivise (anche quelle modificate da chi puo' scrivere)
      const latest = new Map();
      for (const m of found.filter((x) => isShareName(docName(x)) && senderId(x) !== me.id)) {
        const n = docName(m);
        const prev = latest.get(n);
        if (!prev || m.date > prev.date || (m.date === prev.date && m.id > prev.id)) latest.set(n, m);
      }
      for (const m of latest.values()) {
        const k = `${m.chat_id}:${m.id}`;
        if (seen.has(k)) continue;
        try {
          const file = await readDoc(m);
          const res = await engine.applyShareFile(file, 'tg');
          // Modifica di chi puo' scrivere: arriva solo a chi ha creato la voce,
          // che la rimanda a tutti gli altri.
          if (res.status === 'not-member' && file.owner !== `tg:${me.id}`) {
            const before = engine.rows('vault').length;
            engine.state.tables.vault = engine.rows('vault').filter((x) => !(x.share && x.share.id === file.id && x.share.owner !== `tg:${me.id}`));
            if (engine.rows('vault').length !== before) await engine.save();
          }
          if (res.status === 'ok' && file.owner === `tg:${me.id}`) {
            const rec = engine.rows('vault').find((x) => x.share && x.share.id === file.id);
            if (rec) rec.share.dirty = true;
          }
          if (res.status === 'pending' && res.owner) { const o = /^tg:(\d+)$/.exec(res.owner); if (o) answer.add(Number(o[1])); }
          if (res.status !== 'pending') seen.add(k);
          await userName(senderId(m));
        } catch (_) { seen.add(k); }
      }
      // 4. chi ci ha scritto con Memento riceve la nostra chiave
      for (const uid of answer) { try { await sendIdentity(engine, uid); } catch (_) { /* riprova al prossimo giro */ } }
      // 5. elementi in attesa della chiave del contatto
      await flushQueue(engine);
      // 6. voci condivise da mandare (nuove, modificate, persone tolte)
      for (const o of await engine.shareOutbox()) {
        const name = `memento-share-${o.file.id}.json`;
        const targets = o.isOwner ? o.members.map((x) => x.email) : [o.owner];
        for (const who of [...targets, ...(o.isOwner ? o.removed : [])]) {
          const mm = /^tg:(\d+)$/.exec(who);
          if (!mm || Number(mm[1]) === me.id) continue;
          const chat = await privateChat(mm[1]);
          const mine = await chatDocs(chat, (x) => x.date < now - 365 * 86400);
          await deleteMsgs(chat, mine.filter((x) => docName(x) === name && senderId(x) === me.id).map((x) => x.id));
          if (o.removed.includes(who)) {
            // avviso di revoca: la busta nuova non ha piu' la sua chiave, il suo
            // Memento toglie la voce (come quando Drive toglie l'accesso)
            await sendDoc(chat, name, JSON.stringify(o.file), `Memento ${TAG_SHARE}`);
            continue;
          }
          await sendIdentity(engine, mm[1]);
          await sendDoc(chat, name, JSON.stringify(o.file), `Memento ${TAG_SHARE}`);
        }
        await engine.markShared(o.entryId, 'tg', o.pending);
        // Chi non ha ancora mandato la sua chiave resta in "pending": la voce
        // riparte quando arriva (learnContact), non a ogni giro.
        const rec = engine.rows('vault').find((x) => String(x.id) === String(o.entryId));
        if (rec && rec.share) rec.share.dirty = false;
      }
      engine.state.settings.tgSeen = [...seen].slice(-2000);
      await engine.save();
      save({ since: now, last: new Date().toISOString(), error: '' });
    })();
    try { return await running; } catch (e) {
      save({ error: e.message });
      throw e;
    } finally { running = null; }
  }

  // ---------------- copia cifrata ----------------
  let backupRunning = null;
  async function backupChat() {
    const b = settings().backup;
    if (b.chat) {
      try { await req({ '@type': 'getChat', chat_id: b.chat }); return b.chat; } catch (_) { /* canale sparito: se ne crea un altro */ }
    }
    let chat;
    if (b.kind === 'saved') chat = await privateChat(S.me.id);
    else chat = await findBackupChannel();
    if (!chat) {
      const c = await req({ '@type': 'createNewSupergroupChat', title: 'Memento', is_forum: false, is_channel: true,
        description: tr('tg_channel_description'), location: null, message_auto_delete_time: 0, for_import: false });
      chat = c.id;
    }
    save({ backup: { ...settings().backup, chat } });
    return chat;
  }
  // Canale "Memento" gia' creato da un altro telefono dello stesso account
  // (con dentro la copia): lo si riusa invece di crearne un secondo.
  async function findBackupChannel() {
    try { await req({ '@type': 'loadChats', chat_list: { '@type': 'chatListMain' }, limit: 200 }); } catch (_) { /* gia' caricate tutte */ }
    let ids = [];
    try { ids = (await req({ '@type': 'getChats', chat_list: { '@type': 'chatListMain' }, limit: 500 })).chat_ids || []; } catch (_) { return null; }
    for (const id of ids) {
      let c;
      try { c = await req({ '@type': 'getChat', chat_id: id }); } catch (_) { continue; }
      if (!c || c.title !== 'Memento' || !c.type || c.type['@type'] !== 'chatTypeSupergroup' || !c.type.is_channel) continue;
      try {
        const r = await req({ '@type': 'searchChatMessages', chat_id: id, query: '', from_message_id: 0, offset: 0, limit: 100, filter: { '@type': 'searchMessagesFilterDocument' } });
        if ((r.messages || []).some((m) => docName(m) === MAIN)) return id;
      } catch (_) { /* canale non leggibile */ }
    }
    return null;
  }
  async function backupRun(engine, password) {
    if (backupRunning) return backupRunning;
    backupRunning = (async () => {
      await whenReady();
      const chat = await backupChat();
      const docs = await chatDocs(chat);
      const byName = new Map();
      for (const m of docs) {
        const n = docName(m);
        if (!n || !(m.content.caption && String(m.content.caption.text || '').includes(TAG_BACKUP))) continue;
        if (!byName.has(n)) byName.set(n, []);
        byName.get(n).push(m);
      }
      const mains = byName.get(MAIN) || [];
      if (mains.length) {
        const payload = await engine.openCloudEnvelope(await readDoc(mains[0]), password);
        await engine.mergeRemote(payload.state);
        for (const name of payload.files || []) {
          const f = byName.get(`file-${name}.json`);
          if (await engine.hasFile(name) || !f) continue;
          await engine.importCloudFile(name, await readDoc(f[0]));
        }
      } else if (!engine.cloudReady) {
        if (!password) { const e = new Error(tr('sync_need_password')); e.passwordRequired = true; throw e; }
        await engine.setupCloudKey(password);
      }
      for (const d of engine.rows('documents')) {
        if (d.deleted_at || !d.stored_name || byName.has(`file-${d.stored_name}.json`)) continue;
        const enc = await engine.cloudFile(d.stored_name);
        if (enc) await sendDoc(chat, `file-${d.stored_name}.json`, JSON.stringify(enc), `Memento ${TAG_BACKUP}`);
      }
      // file principale nuovo, poi via i vecchi
      await sendDoc(chat, MAIN, JSON.stringify(await engine.cloudEnvelope()), `Memento ${TAG_BACKUP}`);
      await deleteMsgs(chat, mains.map((m) => m.id));
      save({ backup: { ...settings().backup, on: true, last: new Date().toISOString(), error: '' } });
    })();
    try { return await backupRunning; } catch (e) {
      if (!e.passwordRequired && !(e.data && e.data.passwordRequired)) save({ backup: { ...settings().backup, error: e.message } });
      throw e;
    } finally { backupRunning = null; }
  }

  // Dopo le modifiche (shell.js) e ogni 5 minuti ad app aperta.
  async function auto(engine) {
    if (!settings().on || !engine || !engine.unlocked) return;
    try { if (!(await check())) return; await whenReady(8000); } catch (_) { return; }
    if (settings().backup.on && engine.cloudReady) { try { await backupRun(engine); } catch (_) { /* resta l'errore */ } }
    try { await syncShares(engine); } catch (_) { /* resta l'errore */ }
  }

  // ---------------- interfaccia ----------------
  // Foglio di accesso: numero, codice, password; si ridisegna da solo a ogni
  // cambio di stato e si chiude ad accesso fatto.
  function loginSheet(ui, done) {
    const box = ui.el('<form class="modal-body tg-login" style="padding:0"></form>');
    let err = '';
    let phone = '';
    let changing = false;
    let busy = false;
    const paint = () => {
      const t = tipo();
      if (t === 'authorizationStateReady') {
        S.listeners.delete(paint);
        ui.closeModal();
        ui.toast(tr('tg_connected'));
        if (done) done();
        return;
      }
      const a = S.stato || {};
      let html = '';
      if (t === 'authorizationStateWaitPhoneNumber' || (changing && /WaitCode|WaitPassword/.test(t))) {
        html = `<div class="form-row"><label>${esc(tr('tg_phone'))}</label><input type="tel" name="v" inputmode="tel" autocomplete="tel" placeholder="+39…" value="${esc(phone)}" required /></div>
          <div class="form-actions"><button type="submit" class="btn btn-primary" data-step="phone">${esc(tr('tg_send_code'))}</button></div>`;
      } else if (t === 'authorizationStateWaitCode') {
        const ty = (a.code_info && a.code_info.type && a.code_info.type['@type']) || '';
        const where = /Sms/.test(ty) ? tr('tg_code_sms') : /Call/.test(ty) ? tr('tg_code_call') : tr('tg_code_app');
        html = `<p class="card-sub">${esc(where)}</p>
          <div class="form-row"><label>${esc(tr('tg_code'))}</label><input name="v" inputmode="numeric" autocomplete="one-time-code" required /></div>
          <div class="form-actions"><button type="button" class="btn btn-ghost" data-change>${esc(tr('tg_change_number'))}</button><button type="submit" class="btn btn-primary" data-step="code">${esc(tr('tg_login'))}</button></div>`;
      } else if (t === 'authorizationStateWaitPassword') {
        html = `${a.password_hint ? `<p class="card-sub">${esc(a.password_hint)}</p>` : ''}
          <div class="form-row"><label>${esc(tr('tg_password'))}</label><input type="password" name="v" autocomplete="current-password" required /></div>
          <div class="form-actions"><button type="submit" class="btn btn-primary" data-step="password">${esc(tr('tg_login'))}</button></div>`;
      } else if (/WaitEmail|WaitRegistration|WaitPremium|WaitOtherDevice/.test(t)) {
        html = `<p class="card-sub">${esc(tr('tg_finish_in_app'))}</p>
          <div class="form-actions"><button type="button" class="btn btn-ghost" data-change>${esc(tr('tg_change_number'))}</button></div>`;
      } else {
        html = `<p class="card-sub">${esc(tr('tg_starting'))}</p>`;
      }
      box.innerHTML = `${html}${err ? `<p class="auth-error">${esc(err)}</p>` : ''}<p class="card-sub tg-note">${esc(tr('tg_unofficial'))}</p>`;
      const ch = box.querySelector('[data-change]');
      if (ch) ch.addEventListener('click', () => { changing = true; err = ''; paint(); });
      const inp = box.querySelector('input');
      if (inp && !busy) setTimeout(() => inp.focus(), 60);
    };
    box.addEventListener('submit', async (e) => {
      e.preventDefault();
      const b = box.querySelector('[data-step]');
      const v = box.querySelector('input').value || '';
      const q = b.dataset.step === 'phone'
        ? { '@type': 'setAuthenticationPhoneNumber', phone_number: (phone = v.replace(/[^\d+]/g, '')) }
        : b.dataset.step === 'code' ? { '@type': 'checkAuthenticationCode', code: v.replace(/\D/g, '') }
          : { '@type': 'checkAuthenticationPassword', password: v };
      busy = true; err = ''; b.disabled = true;
      try { await req(q); changing = false; } catch (x) { err = errText(x); }
      busy = false;
      paint();
    });
    S.listeners.add(paint);
    ui.openModal(tr('tg_login_title'), box, { onClose: () => S.listeners.delete(paint) });
    paint();
    check(true);
  }

  // Scelta di un contatto (ricerca per nome). Restituisce {id, name} o null.
  function pickContact(ui, title) {
    return new Promise((resolve) => {
      const box = ui.el(`<div class="tg-pick"><input type="search" class="tg-search" placeholder="${esc(tr('tg_search_contact'))}" /><div class="tg-list"><p class="card-sub">${esc(tr('tg_loading'))}</p></div></div>`);
      const list = box.querySelector('.tg-list');
      let all = [];
      let picked = null;
      const paint = (q) => {
        const f = String(q || '').toLowerCase();
        list.innerHTML = '';
        const shown = all.filter((c) => !f || c.name.toLowerCase().includes(f) || c.phone.includes(f));
        if (!shown.length) { list.appendChild(ui.el(`<p class="card-sub">${esc(tr('tg_no_contacts'))}</p>`)); return; }
        shown.slice(0, 200).forEach((c) => {
          const r = ui.setRow({ icon: 'user', label: c.name, value: c.phone, onClick: () => { picked = c; ui.closeModal(); } });
          list.appendChild(r);
        });
      };
      box.querySelector('input').addEventListener('input', (e) => paint(e.target.value));
      ui.openModal(title || tr('tg_pick_contact'), box, { onClose: () => resolve(picked) });
      contacts().then((c) => { all = c; paint(''); }, (e) => { list.innerHTML = ''; list.appendChild(ui.el(`<p class="auth-error">${esc(e.message)}</p>`)); });
    });
  }

  // Tasto "Telegram" nel foglio Condividi di un elemento.
  async function shareFlow(ui, engine, type, id, what) {
    if (!connected()) { loginSheet(ui, () => shareFlow(ui, engine, type, id, what)); return; }
    const c = await pickContact(ui, tr('tg_send_to'));
    if (!c) return;
    ui.toast(tr('tg_sending'));
    try {
      const r = await sendItem(engine, type, id, what, c.id);
      ui.toast(r.queued ? tr('tg_queued', { who: r.name }) : tr('tg_sent', { who: r.name }), { duration: 6000 });
    } catch (e) { ui.toast(e.message); }
  }

  const when = (iso) => {
    if (!iso) return '';
    try { return new Date(iso).toLocaleString(window.MementoI18n.getLang() === 'en' ? 'en-GB' : 'it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); } catch (_) { return ''; }
  };
  // Pagina "Telegram" delle Impostazioni: account, copia cifrata, arrivi.
  function block(ui, engine) {
    const node = ui.el('<div class="tg-page"></div>');
    // Titolo piccolo e riquadro di righe, come le altre pagine delle Impostazioni.
    const group = (title, ...rows) => {
      if (title) node.appendChild(ui.el(`<div class="set-sez">${esc(title)}</div>`));
      const list = ui.el('<div class="set-list"></div>');
      list.appendChild(ui.setRows(...rows));
      node.appendChild(list);
    };
    const paint = () => {
      if (!node.isConnected && node.dataset.painted) { S.listeners.delete(paint); return; }
      node.dataset.painted = '1';
      node.innerHTML = '';
      const s = settings();
      if (!connected()) {
        const waiting = s.on && (!S.stato || tipo() === 'authorizationStateWaitTdlibParameters');
        group('', ui.setRow({ icon: 'paper-plane-tilt', label: tr('tg_login_title'), value: waiting ? tr('tg_starting') : '', chevron: true, onClick: () => loginSheet(ui) }));
        node.appendChild(ui.el(`<p class="card-sub" style="padding:12px 4px">${esc(tr('tg_unofficial'))}</p>`));
        return;
      }
      const b = s.backup;
      group(tr('tg_account'), ui.setRow({ icon: 'user', label: (S.me && S.me.name) || 'Telegram', value: (S.me && S.me.phone) || '' }));
      const runNow = async (password) => {
        try { await backupRun(engine, password); ui.toast(tr('tg_backup_done')); } catch (e) {
          if (e.passwordRequired || (e.data && e.data.passwordRequired)) {
            const pw = await ui.askValue(tr('sync_need_password'), { type: 'password' });
            if (pw) return runNow(pw);
            return;
          }
          ui.toast(e.message);
        }
        paint();
      };
      group(tr('tg_backup'),
        ui.setRow({ icon: 'cloud-arrow-up', label: tr('tg_backup_auto'), toggle: { checked: !!b.on, onChange: async (on) => {
          save({ backup: { ...settings().backup, on } });
          if (on) runNow();
        } } }),
        ui.setRow({ icon: 'folder', label: tr('tg_backup_where'), seg: { options: [['channel', tr('tg_where_channel')], ['saved', tr('tg_where_saved')]], value: b.kind || 'channel', onChange: (v) => {
          save({ backup: { ...settings().backup, kind: v, chat: null } });
        } } }),
        ui.setRow({ icon: 'arrows-clockwise', label: tr('tg_backup_now'), value: b.error ? '!' : when(b.last), onClick: () => { ui.toast(tr('tg_backup_running')); runNow(); } }),
      );
      if (b.error) node.appendChild(ui.el(`<p class="auth-error" style="padding:6px 4px">${esc(b.error)}</p>`));
      group(tr('tg_sharing'),
        ui.setRow({ icon: 'tray-arrow-down', label: tr('tg_check_now'), value: s.error ? '!' : when(s.last), onClick: async () => {
          try { await syncShares(engine); ui.toast(tr('tg_checked')); } catch (e) { ui.toast(e.message); }
          paint();
        } }),
        s.queue.length ? ui.setRow({ icon: 'clock', label: tr('tg_waiting_keys'), value: String(s.queue.length) }) : null,
        ui.setRow({ icon: 'sign-out', label: tr('tg_logout'), danger: true, onClick: async () => {
          if (!(await ui.askConfirm(tr('tg_logout_confirm')))) return;
          try { await req({ '@type': 'logOut' }); } catch (_) { /* gia' fuori */ }
          save({ on: false, backup: { ...settings().backup, on: false, chat: null }, idSent: {}, since: 0 });
          S.me = null;
          paint();
        } }),
      );
      if (s.error) node.appendChild(ui.el(`<p class="auth-error" style="padding:6px 4px">${esc(s.error)}</p>`));
    };
    S.listeners.add(paint);
    paint();
    return node;
  }
  function statusValue() {
    const s = settings();
    if (!connected()) return s.on ? '…' : tr('set_off');
    if (s.backup.error || s.error) return '!';
    return (S.me && S.me.name) || tr('set_on');
  }

  window.MementoTelegram = {
    check, connected, settings, label, block, statusValue, loginSheet, shareFlow, pickContact,
    sendItem, syncShares, backupRun, auto, contacts,
    onReceived: (f) => { onReceived = f; },
    available: () => S.disp === true,
  };
})();
