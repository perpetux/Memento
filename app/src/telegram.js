'use strict';
// Telegram nella versione GitHub dell'app (TDLib nativo, come in Sintonia).
// Tre usi, tutti con file gia' cifrati dall'app: Telegram vede solo buste
// illeggibili.
//  1. COPIA: la stessa copia cifrata di Google Drive e del server di casa
//     (file principale + un file per documento) in un canale privato creato
//     apposta o nei Messaggi salvati. Si apre solo con la password principale.
//  2. PERSONE FIDATE: la prima volta l'elemento parte come file .mem cifrato
//     con una chiave casuale che sta solo nel QR mostrato da chi manda (30
//     minuti). Chi lo inquadra si fida della chiave pubblica scritta nel QR e
//     risponde con la sua (memento-id.json con il codice del QR): da li' le
//     due persone sono fidate e gli elementi vanno cifrati per la loro chiave.
//     Nessuna chiave viene accettata senza QR.
//  3. CONDIVISIONE: un elemento qualsiasi (.mem, #mementoinvio) oppure una
//     voce del Vault condivisa con una persona fidata che resta aggiornata
//     (memento-share-<id>.json, #mementoshare, ogni modifica = messaggio
//     nuovo e quello vecchio cancellato).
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
  // names = {userId: nome} per mostrare le persone
  // since = data (s) dell'ultimo controllo dei messaggi in arrivo
  // pairs = {codice: {user, exp, chat, fname, at}} QR mostrati in attesa di risposta
  // memWaiting = {id: {chat, msg, user, at}} file .mem arrivati, in attesa del QR
  // replies = risposte a un QR da mandare appena Telegram e' collegato
  const settings = () => pref(KEY, { on: false, backup: { on: false }, names: {}, since: 0, pairs: {}, memWaiting: {}, replies: [], last: null, error: '' });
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

  // ---------------- persone fidate ----------------
  // L'identita' del telefono per le condivisioni e' "tg:<id dell'account>".
  async function identity(engine) {
    const me = await whenReady();
    const cur = engine.myEmail();
    if (!cur || cur.startsWith('tg:')) await engine.ensureIdentity(`tg:${me.id}`);
    // Nome del telefono (quello che vede chi riceve): se manca, quello di Telegram.
    if (!engine.identityName() && me.name) await engine.setIdentityName(me.name);
    return engine.state.settings.identity;
  }
  const PAIR_MS = 30 * 60000; // durata del QR
  const randHex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const fileBase = (what) => String(what || 'memento').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 40) || 'memento';
  const isItemName = (n) => /\.mem(ento)?$/.test(n || '');

  // Abbinamento in attesa: il codice del QR, a chi e' stato mostrato (0 = a
  // chiunque lo inquadri) e il .mem da togliere dalla chat alla scadenza.
  function newPair(user, chat, fname, at, mem) {
    const code = randHex(8);
    const exp = Date.now() + PAIR_MS;
    save({ pairs: { ...settings().pairs, [code]: { user: Number(user) || 0, exp, chat: chat || 0, fname: fname || '', at: at || 0, mem: mem || '' } } });
    return { code, exp };
  }
  async function dropPairMsg(p) {
    if (!p.chat || !p.fname || !S.me) return;
    try {
      const list = await chatDocs(p.chat, (x) => x.date < p.at - 120);
      const ids = [];
      for (const x of list) {
        if (docName(x) !== p.fname || senderId(x) !== S.me.id || x.date > p.at + 600) continue;
        // solo quel .mem (stesso nome puo' avere un invio diretto)
        try { const f = await readDoc(x); if (f && f.format === 'memento-mem' && f.id === p.mem) ids.push(x.id); } catch (_) { /* illeggibile */ }
      }
      await deleteMsgs(p.chat, ids);
    } catch (_) { /* chat non leggibile */ }
  }
  // QR scaduti: il .mem esce dalla chat; il codice resta qualche giorno per
  // una risposta mandata in tempo ma arrivata dopo.
  async function expirePairs() {
    const now = Date.now();
    const pairs = { ...settings().pairs };
    let changed = false;
    for (const [code, p] of Object.entries(pairs)) {
      if (now > p.exp && !p.dropped) { await dropPairMsg(p); p.dropped = true; changed = true; }
      if (now > p.exp + 7 * 86400000) { delete pairs[code]; changed = true; }
    }
    const waiting = { ...settings().memWaiting };
    for (const [id, w] of Object.entries(waiting)) if (now - w.at > 2 * 86400000) { delete waiting[id]; changed = true; }
    if (changed) save({ pairs, memWaiting: waiting });
  }

  // Risposta a un QR inquadrato: la nostra chiave, con il codice del QR.
  async function sendReply(engine, tg, pair) {
    const ident = await identity(engine);
    const chat = await privateChat(tg);
    const name = engine.identityName() || (S.me && S.me.name) || '';
    await sendDoc(chat, ID_FILE, JSON.stringify({ format: 'memento-id', v: 2, tg: S.me.id, name, publicJwk: ident.publicJwk, pair }), `Memento ${TAG_ID}`);
  }
  async function flushReplies(engine) {
    const list = settings().replies;
    if (!list.length) return;
    const left = [];
    for (const x of list) {
      if (Date.now() - x.at > 7 * 86400000) continue;
      try { await sendReply(engine, x.tg, x.pair); } catch (_) { left.push(x); }
    }
    save({ replies: left });
  }

  // ---------------- invio di un elemento ----------------
  // Persona fidata: cifrato per la sua chiave, arriva da solo. Altrimenti file
  // .mem con una chiave casuale che sta solo nel QR (30 minuti).
  async function sendItem(engine, type, id, what, userId) {
    const me = await whenReady();
    await identity(engine);
    const who = `tg:${userId}`;
    const chat = await privateChat(userId);
    const fname = `${fileBase(what)}.mem`;
    const name = await userName(userId);
    if (engine.isTrusted(who)) {
      const sealed = await engine.sealTransfer(type, id, { publicJwk: engine.state.settings.contacts[who] });
      sealed.from = engine.identityName() || me.name || sealed.from;
      await sendDoc(chat, fname, JSON.stringify(sealed), `Memento ${TAG_SEND}`);
      return { direct: true, name };
    }
    const { file, key } = await engine.sealMem(type, id);
    const at = Math.floor(Date.now() / 1000);
    await sendDoc(chat, fname, JSON.stringify(file), `Memento ${TAG_SEND}`);
    const pair = newPair(userId, chat, fname, at, file.id);
    return { direct: false, name, exp: pair.exp, qr: await engine.memQr({ id: file.id, key, exp: pair.exp, pair: pair.code, tg: me.id }) };
  }
  // Solo abbinamento (Persone fidate -> Aggiungi): QR senza elemento.
  async function pairQr(engine) {
    const me = await whenReady();
    await identity(engine);
    const pair = newPair(0);
    return { exp: pair.exp, qr: await engine.memQr({ exp: pair.exp, pair: pair.code, tg: me.id }) };
  }

  // ---------------- chi riceve: QR inquadrato ----------------
  // Il .mem gia' visto negli arrivi o nella chat con chi manda; null = non
  // trovato (si sceglie il file a mano).
  async function findMem(info) {
    if (!info || !info.id || !connected()) return null;
    const w = settings().memWaiting[info.id];
    if (w) {
      try {
        const f = await readDoc(await req({ '@type': 'getMessage', chat_id: w.chat, message_id: w.msg }));
        if (f && f.format === 'memento-mem' && f.id === info.id) return f;
      } catch (_) { /* messaggio tolto */ }
    }
    if (!info.tg) return null;
    try {
      const chat = await privateChat(info.tg);
      const since = Math.floor((info.exp - PAIR_MS) / 1000) - 600;
      for (const m of await chatDocs(chat, (x) => x.date < since)) {
        if (senderId(m) !== info.tg || !isItemName(docName(m))) continue;
        try {
          const f = await readDoc(m);
          if (f && f.format === 'memento-mem' && f.id === info.id) return f;
        } catch (_) { /* file illeggibile */ }
      }
    } catch (_) { /* chat non leggibile */ }
    return null;
  }
  // Dopo il QR: chi lo ha mostrato diventa persona fidata e riceve la nostra
  // chiave (subito, o al prossimo collegamento).
  async function trustFromQr(engine, info) {
    if (!info || !info.tg) return;
    await engine.trustContact(`tg:${info.tg}`, info.publicJwk, info.name);
    if (!settings().names[info.tg]) rememberName(info.tg, info.name);
    if (info.id && settings().memWaiting[info.id]) {
      const w = { ...settings().memWaiting };
      delete w[info.id];
      save({ memWaiting: w });
    }
    if (S.me && info.tg === S.me.id) return;
    if (connected()) { try { await sendReply(engine, info.tg, info.pair); return; } catch (_) { /* si riprova dopo */ } }
    save({ replies: [...settings().replies, { tg: info.tg, pair: info.pair, at: Date.now() }] });
  }

  // ---------------- arrivi e condivisioni ----------------
  let running = null;
  let onReceived = null; // (esito di importTransfer) -> avviso nell'interfaccia
  let onNotice = null; // (testo, tipo) -> avviso; tipo 'scan' = serve il QR
  const notice = (text, kind) => { if (onNotice) { try { onNotice(text, kind); } catch (_) { /* vista chiusa */ } } };
  async function syncShares(engine) {
    if (running) return running;
    running = (async () => {
      if (!engine.unlocked) throw new Error(tr('tg_not_connected'));
      const me = await whenReady();
      await identity(engine);
      await expirePairs();
      await flushReplies(engine);
      const st = settings();
      const seen = new Set(engine.state.settings.tgSeen || []);
      // Primo giro: gli ultimi 90 giorni. Poi dall'ultimo controllo con un
      // giorno di margine (i messaggi in arrivo hanno l'ora del server).
      const since = st.since ? st.since - 86400 : Math.floor(Date.now() / 1000) - 90 * 86400;
      const found = [];
      const add = (m) => {
        const n = docName(m);
        if (m.date >= since && (n === ID_FILE || isShareName(n) || isItemName(n)) && !found.some((x) => x.chat_id === m.chat_id && x.id === m.id)) found.push(m);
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
      const theirs = (test) => found.filter((x) => test(docName(x)) && senderId(x) !== me.id && !seen.has(`${x.chat_id}:${x.id}`));
      // 1. risposte ai nostri QR: la chiave vale solo con un codice valido,
      // mandato entro la scadenza dallo stesso account che dichiara
      for (const m of theirs((n) => n === ID_FILE)) {
        const from = senderId(m);
        seen.add(`${m.chat_id}:${m.id}`);
        try {
          const id = await readDoc(m);
          if (!id || id.format !== 'memento-id' || Number(id.tg) !== Number(from) || !id.publicJwk) continue;
          const pairs = settings().pairs;
          const p = id.pair && pairs[id.pair];
          if (p && (!p.user || p.user === from) && m.date * 1000 <= p.exp + 5 * 60000) {
            const who = await userName(from);
            await engine.trustContact(`tg:${from}`, id.publicJwk, who);
            const rest = { ...pairs };
            delete rest[id.pair];
            save({ pairs: rest });
            if (!p.dropped) await dropPairMsg(p);
            notice(tr('tg_trusted_now', { who }));
          } else if ((engine.state.settings.trusted || {})[`tg:${from}`] && JSON.stringify((engine.state.settings.contacts || {})[`tg:${from}`]) !== JSON.stringify(id.publicJwk)) {
            // chiave nuova senza QR (Memento reinstallato?): non si usa
            await engine.markKeyChanged(`tg:${from}`);
            notice(tr('tg_key_changed_of', { who: await userName(from) }));
          }
        } catch (_) { /* file illeggibile */ }
      }
      // 2. elementi mandati a noi: da una persona fidata si aprono da soli,
      // un .mem aspetta il QR di chi l'ha mandato
      for (const m of theirs(isItemName)) {
        const from = senderId(m);
        seen.add(`${m.chat_id}:${m.id}`);
        let env;
        try { env = await readDoc(m); } catch (_) { continue; }
        const who = await userName(from);
        if (env && env.format === 'memento-mem' && /^[0-9a-f]{32}$/.test(env.id || '')) {
          save({ memWaiting: { ...settings().memWaiting, [env.id]: { chat: m.chat_id, msg: m.id, user: from, at: Date.now() } } });
          notice(tr('tg_mem_waiting', { who }), 'scan');
          continue;
        }
        if (!engine.isTrusted(`tg:${from}`)) { notice(tr('tg_need_qr', { who })); continue; }
        try {
          env.from = who;
          const got = await engine.receiveTransfer(env);
          if (onReceived) onReceived(got);
        } catch (_) {
          // cifrato per una nostra chiave vecchia: serve di nuovo il QR
          notice(tr('tg_need_qr', { who }));
        }
      }
      // 3. voci del Vault condivise, solo da persone fidate (anche quelle
      // modificate da chi puo' scrivere)
      const latest = new Map();
      for (const m of theirs(isShareName)) {
        const n = docName(m);
        const prev = latest.get(n);
        if (!prev || m.date > prev.date || (m.date === prev.date && m.id > prev.id)) latest.set(n, m);
      }
      for (const m of latest.values()) {
        const k = `${m.chat_id}:${m.id}`;
        if (!engine.isTrusted(`tg:${senderId(m)}`)) { seen.add(k); continue; }
        try {
          const file = await readDoc(m);
          const res = await engine.applyShareFile(file, 'tg');
          // Revoca: la busta nuova non ha piu' la nostra chiave, la voce si toglie.
          if (res.status === 'not-member' && file.owner !== `tg:${me.id}`) {
            const before = engine.rows('vault').length;
            engine.state.tables.vault = engine.rows('vault').filter((x) => !(x.share && x.share.id === file.id && x.share.owner !== `tg:${me.id}`));
            if (engine.rows('vault').length !== before) await engine.save();
          }
          // Modifica di chi puo' scrivere: arriva solo a chi ha creato la voce,
          // che la rimanda a tutti gli altri.
          if (res.status === 'ok' && file.owner === `tg:${me.id}`) {
            const rec = engine.rows('vault').find((x) => x.share && x.share.id === file.id);
            if (rec) rec.share.dirty = true;
          }
          if (res.status !== 'pending') seen.add(k);
          await userName(senderId(m));
        } catch (_) { seen.add(k); }
      }
      // 4. voci condivise da mandare (nuove, modificate, persone tolte)
      for (const o of await engine.shareOutbox()) {
        const name = `memento-share-${o.file.id}.json`;
        const targets = o.isOwner ? o.members.map((x) => x.email) : [o.owner];
        for (const who of [...targets, ...(o.isOwner ? o.removed : [])]) {
          const mm = /^tg:(\d+)$/.exec(who);
          if (!mm || Number(mm[1]) === me.id) continue;
          const removed = o.removed.includes(who);
          if (!removed && !engine.isTrusted(who)) continue;
          const chat = await privateChat(mm[1]);
          const mine = await chatDocs(chat, (x) => x.date < now - 365 * 86400);
          await deleteMsgs(chat, mine.filter((x) => docName(x) === name && senderId(x) === me.id).map((x) => x.id));
          // A chi e' stato tolto va la busta nuova senza la sua chiave: il suo
          // Memento toglie la voce (come quando Drive toglie l'accesso).
          await sendDoc(chat, name, JSON.stringify(o.file), `Memento ${TAG_SHARE}`);
        }
        await engine.markShared(o.entryId, 'tg', o.pending);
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

  // Scelta di un contatto (ricerca per nome), prima le persone fidate.
  // onlyTrusted = solo loro (voci del Vault). Restituisce {id, name} o null.
  function pickContact(ui, title, opts = {}) {
    const engine = opts.engine || (window.MementoBackend && window.MementoBackend.engine) || null;
    const trusted = engine ? engine.trustedList().filter((t) => !t.changed && /^tg:\d+$/.test(t.who)) : [];
    const tIds = new Set(trusted.map((t) => Number(t.who.slice(3))));
    return new Promise((resolve) => {
      const box = ui.el(`<div class="tg-pick"><input type="search" class="tg-search" placeholder="${esc(tr('tg_search_contact'))}" /><div class="tg-list"><p class="card-sub">${esc(tr('tg_loading'))}</p></div></div>`);
      const list = box.querySelector('.tg-list');
      let all = [];
      let picked = null;
      const paint = (q) => {
        const f = String(q || '').toLowerCase();
        list.innerHTML = '';
        const shown = all.filter((c) => !f || c.name.toLowerCase().includes(f) || c.phone.includes(f))
          .sort((a, b) => (tIds.has(b.id) - tIds.has(a.id)) || a.name.localeCompare(b.name));
        if (!shown.length) { list.appendChild(ui.el(`<p class="card-sub">${esc(tr(opts.onlyTrusted ? 'tg_no_trusted' : 'tg_no_contacts'))}</p>`)); return; }
        shown.slice(0, 200).forEach((c) => {
          const r = ui.setRow({ icon: tIds.has(c.id) ? 'shield-check' : 'user', label: c.name, value: c.phone, onClick: () => { picked = c; ui.closeModal(); } });
          list.appendChild(r);
        });
      };
      box.querySelector('input').addEventListener('input', (e) => paint(e.target.value));
      ui.openModal(title || tr('tg_pick_contact'), box, { onClose: () => resolve(picked) });
      if (opts.onlyTrusted) {
        all = trusted.map((t) => ({ id: Number(t.who.slice(3)), name: personName(t), phone: '' }));
        paint('');
        return;
      }
      contacts().then((c) => { all = c; paint(''); }, (e) => { list.innerHTML = ''; list.appendChild(ui.el(`<p class="auth-error">${esc(e.message)}</p>`)); });
    });
  }

  // QR da far inquadrare (in persona o come immagine), valido 30 minuti.
  function showPairQr(ui, r, title) {
    const time = new Date(r.exp).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
    const saveBtn = ui.el(`<button type="button" class="btn btn-ghost">${esc(tr('tg_qr_save'))}</button>`);
    saveBtn.addEventListener('click', () => ui.saveQrImage(r.qr, `memento-qr-${title}`).catch((e) => ui.toast(e.message)));
    const done = ui.el(`<button type="button" class="btn btn-primary">${esc(tr('qr_done'))}</button>`);
    done.addEventListener('click', () => ui.closeModal());
    return ui.showQr(title, r.qr, tr('tg_qr_valid', { time }), [saveBtn, done]);
  }

  // Tasto "Telegram" nel foglio Condividi di un elemento.
  async function shareFlow(ui, engine, type, id, what) {
    if (!connected()) { loginSheet(ui, () => shareFlow(ui, engine, type, id, what)); return; }
    const c = await pickContact(ui, tr('tg_send_to'), { engine });
    if (!c) return;
    ui.toast(tr('tg_sending'));
    try {
      const r = await sendItem(engine, type, id, what, c.id);
      if (r.direct) { ui.toast(tr('tg_sent', { who: r.name }), { duration: 6000, icon: window.MementoMotion.PLANE }); return; }
      document.querySelectorAll('.toast').forEach((t) => t.remove());
      await showPairQr(ui, r, r.name);
    } catch (e) { ui.toast(e.message); }
  }

  const locale = () => (window.MementoI18n.getLang() === 'en' ? 'en-GB' : 'it-IT');
  const day = (iso) => { try { return new Date(iso).toLocaleDateString(locale(), { day: 'numeric', month: 'short', year: 'numeric' }); } catch (_) { return ''; } };
  const personName = (t) => { const m = /^tg:(\d+)$/.exec(t.who); return (m && settings().names[m[1]]) || t.name || tr('tg_contact'); };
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
        ui.setRow({ icon: 'sign-out', label: tr('tg_logout'), danger: true, onClick: async () => {
          if (!(await ui.askConfirm(tr('tg_logout_confirm')))) return;
          try { await req({ '@type': 'logOut' }); } catch (_) { /* gia' fuori */ }
          save({ on: false, backup: { ...settings().backup, on: false, chat: null }, since: 0, pairs: {}, memWaiting: {}, replies: [] });
          S.me = null;
          paint();
        } }),
      );
      if (s.error) node.appendChild(ui.el(`<p class="auth-error" style="padding:6px 4px">${esc(s.error)}</p>`));
      // Persone fidate: tocco = toglierla (servira' di nuovo il QR).
      group(tr('tg_trusted'),
        ...engine.trustedList().map((t) => ui.setRow({
          icon: t.changed ? 'warning' : 'shield-check', label: personName(t),
          value: t.changed ? tr('tg_key_changed') : day(t.since),
          onClick: async () => {
            if (!(await ui.askConfirm(tr('tg_untrust_confirm', { who: personName(t) })))) return;
            await engine.untrust(t.who);
            paint();
          },
        })),
        ui.setRow({ icon: 'qr-code', label: tr('tg_trust_add'), chevron: true, onClick: async () => {
          try { showPairQr(ui, await pairQr(engine), tr('tg_trusted')); } catch (e) { ui.toast(e.message); }
        } }),
      );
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
    sendItem, syncShares, backupRun, auto, contacts, pairQr, showPairQr, findMem, trustFromQr,
    onReceived: (f) => { onReceived = f; },
    onNotice: (f) => { onNotice = f; },
    available: () => S.disp === true,
  };
})();
