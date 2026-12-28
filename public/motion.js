// Piccoli movimenti dell'interfaccia. Regole: solo in risposta a un tocco o per
// qualcosa di gia' riuscito, sotto i 350 ms, solo transform/opacity; con
// "Rimuovi animazioni" cambia lo stato e niente si muove.
(function () {
  'use strict';
  const OUT = 'cubic-bezier(.2,.8,.2,1)';
  const still = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const wait = (ms) => new Promise((r) => { setTimeout(r, still() ? 0 : ms); });
  const anim = (node, frames, ms, o = {}) => (still() || !node ? Promise.resolve()
    : node.animate(frames, { duration: ms, easing: OUT, ...o }).finished.catch(() => {}));
  const svg = (inner, cls = '') => `<svg class="mv ${cls}" viewBox="0 0 24 24" aria-hidden="true">${inner}</svg>`;
  const CHECK = svg('<path pathLength="1" d="M5 12.5l4.5 4.5L19 7"/>', 'mv-check');

  // Per chi usa il lettore di schermo: l'esito che gli altri vedono nel tasto.
  function announce(text) {
    let box = document.getElementById('mv-live');
    if (!box) { box = document.createElement('div'); box.id = 'mv-live'; box.setAttribute('role', 'status'); document.body.appendChild(box); }
    box.textContent = '';
    setTimeout(() => { box.textContent = text; }, 30);
  }

  // Copia riuscita: l'icona diventa una spunta. false se il tasto non ha icona.
  function copied(btn, text) {
    const icon = btn && btn.isConnected && btn.querySelector('svg');
    if (!icon) return false;
    announce(text);
    if (!btn._icon) { btn._icon = icon.outerHTML; btn._box = icon.getBoundingClientRect().width; }
    clearTimeout(btn._back);
    icon.outerHTML = CHECK;
    const now = btn.querySelector('svg');
    now.style.width = now.style.height = `${btn._box || 20}px`;
    anim(now, [{ transform: 'scale(.6)' }, { transform: 'scale(1.18)', offset: 0.6 }, { transform: 'none' }], 240);
    btn._back = setTimeout(() => {
      const x = btn.querySelector('svg'); if (!x || !btn._icon) return;
      x.outerHTML = btn._icon; btn._icon = null;
      anim(btn.querySelector('svg'), [{ opacity: 0, transform: 'scale(.6)' }, { opacity: 1, transform: 'none' }], 180);
    }, 1300);
    return true;
  }

  // Fissa in alto: la puntina si raddrizza (o si inclina, togliendola).
  const pin = (btn, on) => anim(btn && btn.querySelector('svg'),
    [{ transform: `rotate(${on ? 40 : -30}deg) scale(${on ? 0.85 : 1})` }, { transform: 'none' }], 240);

  // Voce spuntata: una riga la attraversa. Si aspetta la fine prima di ridisegnare.
  function strike(label) {
    if (!label || still()) return Promise.resolve();
    const line = document.createElement('span');
    line.className = 'mv-strike';
    while (label.firstChild) line.appendChild(label.firstChild);
    label.appendChild(line);
    void line.offsetWidth; line.classList.add('on');
    return wait(300);
  }

  // Come sopra per un campo di testo (le voci di una nota aperta).
  function strikeField(row, field) {
    if (still()) return Promise.resolve();
    const cs = getComputedStyle(field), c = document.createElement('canvas').getContext('2d');
    c.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    const pad = parseFloat(cs.paddingLeft) || 0;
    const line = document.createElement('i');
    line.className = 'mv-line';
    line.style.left = `${field.offsetLeft + pad}px`;
    line.style.width = `${Math.min(c.measureText(field.value).width, field.clientWidth - pad * 2)}px`;
    line.style.top = `${field.offsetTop + (parseFloat(cs.paddingTop) || 0) + parseFloat(cs.fontSize) * 0.72}px`;
    row.appendChild(line);
    void line.offsetWidth; line.classList.add('on');
    return wait(300);
  }

  const shake = (node) => anim(node, [0, -7, 6, -5, 4, -2, 0].map((x) => ({ transform: `translateX(${x}px)`, easing: 'ease-in-out' })), 340, { easing: 'linear' });

  // Tasto di un modulo: tre punti finche' si aspetta, poi com'era o "Riprova".
  function busy(btn) {
    clearTimeout(btn._back);
    if (btn._label == null) btn._label = btn.textContent;
    btn.classList.remove('mv-ko'); btn.setAttribute('aria-busy', 'true');
    btn.innerHTML = '<span class="mv-dots" aria-hidden="true"><i></i><i></i><i></i></span>';
  }
  function idle(btn) {
    clearTimeout(btn._back); btn.removeAttribute('aria-busy'); btn.classList.remove('mv-ko');
    if (btn._label != null) { btn.textContent = btn._label; btn._label = null; }
  }
  function fail(btn, retry) {
    if (btn._label == null) btn._label = btn.textContent;
    btn.removeAttribute('aria-busy');
    btn.textContent = retry; btn.classList.add('mv-ko'); shake(btn);
    btn._back = setTimeout(() => idle(btn), 1900);
  }

  // Cestino: le lettere del tasto finiscono dentro. bin() disegna il tasto, toBin() lo anima.
  const BIN = svg('<g class="mv-lid"><path d="M4.5 7h15M9.5 7V4.5h5V7"/></g><path d="M6.2 10l.9 10h9.8l.9-10z"/>', 'mv-bin');
  function bin(btn, text) {
    btn.classList.add('mv-tobin'); btn.setAttribute('aria-label', text);
    btn.innerHTML = `${BIN}<span aria-hidden="true"></span>`;
    [...text].forEach((c) => { const i = document.createElement('i'); i.textContent = c; btn.lastChild.appendChild(i); });
  }
  async function toBin(btn) {
    if (still()) return;
    const can = btn.querySelector('.mv-bin'), r = can.getBoundingClientRect(), letters = [...btn.querySelectorAll('i')];
    const spots = letters.map((x) => x.getBoundingClientRect());
    const step = Math.min(24, 200 / letters.length);
    btn.classList.add('open');
    await Promise.all(letters.map((x, i) => {
      const dx = r.left + r.width / 2 - spots[i].left - spots[i].width / 2;
      return anim(x, [{ transform: 'none', opacity: 1 },
        { transform: `translate(${dx * 0.55}px,-15px) rotate(-14deg) scale(.86)`, opacity: 1, offset: 0.5 },
        { transform: `translate(${dx}px,-7px) rotate(-30deg) scale(.6)`, opacity: 1, offset: 0.8 },
        { transform: `translate(${dx}px,5px) rotate(-36deg) scale(.45)`, opacity: 0 }],
      300, { delay: i * step, fill: 'both', easing: 'linear' });
    }));
    btn.classList.remove('open');
    await anim(can, [{ transform: 'none' }, { transform: 'translateY(1.5px) scale(1.06,.9)', offset: 0.5 }, { transform: 'none' }], 160);
  }

  // Tieni premuto (eliminazioni definitive): la barra si riempie in 0,9 s, se si
  // lascia prima torna indietro. onTap: tocco breve, tastiera e lettori di
  // schermo, che non possono tenere premuto: li' si chiede conferma.
  function hold(btn, { onDone, onTap }) {
    let timer = null, done = false;
    btn.classList.add('mv-hold');
    btn.insertAdjacentHTML('beforeend', '<i class="mv-fill" aria-hidden="true"></i>');
    const stop = () => { clearTimeout(timer); timer = null; btn.classList.remove('on'); };
    btn.addEventListener('pointerdown', (e) => {
      if (e.button > 0 || btn.disabled) return;
      done = false; stop(); btn.classList.add('on');
      timer = setTimeout(() => { stop(); done = true; onDone(); }, 900);
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => btn.addEventListener(ev, stop));
    btn.addEventListener('contextmenu', (e) => e.preventDefault());
    btn.addEventListener('click', (e) => { e.preventDefault(); if (done) { done = false; return; } onTap(); });
  }

  // Scorri per aprire: onOpen restituisce true se si e' aperto davvero; solo
  // allora il lucchetto si apre, altrimenti il cursore torna al suo posto.
  function slider(btn, text, onOpen, onOpened) {
    btn.classList.add('mv-slide'); btn.setAttribute('aria-label', text);
    btn.innerHTML = `<span class="txt" aria-hidden="true"></span><span class="knob">${svg('<path class="arc" d="M8 11V8a4 4 0 0 1 8 0v3"/><rect x="5" y="11" width="14" height="9" rx="2.5" fill="currentColor"/>')}</span>`;
    btn.querySelector('.txt').textContent = text;
    const max = () => btn.clientWidth - 52;
    let from = null, x = 0, moved = false, working = false;
    const go = (v) => { x = Math.max(0, Math.min(max(), v)); btn.style.setProperty('--x', `${x}px`); btn.style.setProperty('--k', max() > 0 ? x / max() : 0); };
    const open = async () => {
      if (working) return;
      working = true; from = null; btn.classList.add('ease'); go(max());
      let ok = false;
      try { ok = await onOpen(); } finally { working = false; }
      if (!ok) { go(0); return; }
      btn.classList.add('ok'); await wait(260); onOpened();
    };
    btn.addEventListener('pointerdown', (e) => {
      moved = false;
      if (working || e.button > 0 || e.clientX - btn.getBoundingClientRect().left > 64) return;
      from = e.clientX - x; btn.classList.remove('ease'); btn.setPointerCapture(e.pointerId);
    });
    btn.addEventListener('pointermove', (e) => { if (from !== null) { go(e.clientX - from); if (x > 4) moved = true; } });
    const end = () => { if (from === null) return; from = null; if (x > max() * 0.82) open(); else { btn.classList.add('ease'); go(0); } };
    btn.addEventListener('pointerup', end); btn.addEventListener('pointercancel', end);
    btn.addEventListener('click', (e) => {
      if (e.detail === 0) { open(); return; }
      if (!working && !moved) anim(btn.querySelector('.knob'), [{ translate: '0' }, { translate: '16px' }, { translate: '0' }], 320, { easing: 'ease-in-out' });
    });
    return { open };
  }

  // Gocce che si staccano da un tasto: items = [{icon, label, run}], al massimo tre.
  function drops(anchor, items) {
    const r = anchor.getBoundingClientRect(), S = 54;
    const spots = items.length === 3 ? [[-66, -58], [0, -86], [66, -58]] : items.length === 2 ? [[-38, -74], [38, -74]] : [[0, -80]];
    const box = document.createElement('div');
    box.className = 'mv-drops'; box.setAttribute('role', 'menu');
    if (!document.getElementById('mv-goo')) {
      document.body.insertAdjacentHTML('beforeend', '<svg width="0" height="0" style="position:absolute" aria-hidden="true"><filter id="mv-goo" x="-20%" y="-20%" width="140%" height="140%" color-interpolation-filters="sRGB"><feGaussianBlur in="SourceGraphic" stdDeviation="6"/><feColorMatrix values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 22 -10"/></filter></svg>');
    }
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    box.innerHTML = `<div class="goo" style="left:${cx - 120}px;top:${cy - 130}px">${'<i></i>'.repeat(items.length + 1)}</div>`;
    // Il + resta visibile sopra la goccia e si gira in una x.
    const plus = document.createElement('span');
    plus.className = 'plus'; plus.innerHTML = anchor.innerHTML;
    plus.style.left = `${cx - S / 2}px`; plus.style.top = `${cy - S / 2}px`;
    box.appendChild(plus);
    const blobs = [...box.querySelectorAll('.goo i')];
    let closed = false;
    const close = () => {
      if (closed) return; closed = true;
      box.classList.remove('on'); blobs.forEach((b) => { b.style.transform = ''; });
      document.removeEventListener('keydown', onKey, true);
      setTimeout(() => box.remove(), still() ? 0 : 260);
    };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); anchor.focus(); } };
    items.forEach((it, i) => {
      const b = document.createElement('button');
      b.type = 'button'; b.setAttribute('role', 'menuitem'); b.setAttribute('aria-label', it.label); b.innerHTML = it.icon;
      b.style.left = `${cx + spots[i][0] - S / 2}px`; b.style.top = `${cy + spots[i][1] - S / 2}px`;
      b.addEventListener('click', (e) => { e.stopPropagation(); close(); it.run(); });
      box.appendChild(b);
    });
    // Il click che segue la pressione lunga non deve chiudere le gocce appena nate.
    const born = Date.now();
    box.addEventListener('click', () => { if (Date.now() - born > 350) close(); });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(box);
    void box.offsetWidth; box.classList.add('on');
    items.forEach((it, i) => { blobs[i].style.transform = `translate(${spots[i][0]}px,${spots[i][1]}px)`; });
    return close;
  }

  // Elastico in fondo all'elenco (in cima c'e' gia' "tira per aggiornare").
  function elastic(host) {
    let y0 = null, node = null;
    const atEnd = () => host.scrollTop > 0 && host.scrollTop + host.clientHeight >= host.scrollHeight - 1;
    host.addEventListener('touchstart', () => { y0 = null; node = host.firstElementChild; }, { passive: true });
    host.addEventListener('touchmove', (e) => {
      if (still() || !node || e.touches.length > 1) return;
      const y = e.touches[0].clientY;
      if (y0 === null) { if (atEnd()) y0 = y; return; }
      const d = y0 - y;
      if (d <= 0) { node.style.transform = ''; if (!atEnd()) y0 = null; return; }
      node.style.transition = 'none';
      node.style.transform = `translateY(${-70 * (1 - 1 / (d / 160 + 1))}px)`;
    }, { passive: true });
    const end = () => {
      if (y0 === null || !node) return;
      const n = node; y0 = null;
      n.style.transition = `transform .32s ${OUT}`; n.style.transform = '';
      setTimeout(() => { n.style.transition = ''; }, 340);
    };
    host.addEventListener('touchend', end); host.addEventListener('touchcancel', end);
  }

  // Aereo che parte e lascia la spunta, davanti all'avviso "Mandato a…".
  const PLANE = `<span class="mv-sent" aria-hidden="true">${svg('<path d="M21 3L3 10.5l7 3.5 3.5 7z"/><path d="M21 3L10 14"/>', 'mv-plane')}${CHECK}</span>`;

  // Giorno e notte.
  function dayNight(label) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'mv-day'; b.setAttribute('role', 'switch'); b.setAttribute('aria-label', label);
    b.innerHTML = '<i class="night"></i><svg class="stars" viewBox="0 0 44 36" aria-hidden="true"><path d="M8 3l1 3 3 1-3 1-1 3-1-3-3-1 3-1zM33 17l1.2 3.3 3.3 1.2-3.3 1.2L33 26l-1.2-3.3-3.3-1.2 3.3-1.2z"/><circle cx="21" cy="12" r="1.3"/><circle cx="15" cy="27" r="1.6"/><circle cx="35" cy="6" r="1.2"/></svg>'
      + '<svg class="clouds" viewBox="0 0 62 32" aria-hidden="true"><g fill="#fff" opacity=".55"><circle cx="14" cy="24" r="10"/><circle cx="30" cy="17" r="11"/><circle cx="50" cy="11" r="13"/><path d="M8 20h54v14H8z"/></g><g fill="#fff"><circle cx="12" cy="30" r="8"/><circle cx="26" cy="26" r="9"/><circle cx="42" cy="23" r="10"/><circle cx="58" cy="18" r="11"/><path d="M12 27h50v8H12z"/></g></svg>'
      + '<span class="sun"><svg viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="20.5" fill="#dcdfe6"/><g fill="#a9b0bf"><circle cx="14" cy="14" r="5"/><circle cx="27" cy="23" r="4.2"/><circle cx="15" cy="28" r="2.8"/><circle cx="26" cy="11" r="1.8"/></g></svg></span>';
    b.set = (dark) => { b.classList.toggle('dark', dark); b.setAttribute('aria-checked', String(dark)); };
    return b;
  }

  // Pressione: cio' che si tocca cede sotto il dito e torna su al rilascio,
  // anche con un tocco velocissimo. Usa "scale", che non tocca i transform.
  // Uno scorrimento lo annulla (pointercancel).
  const PRESS = 'button, a[href], [role="button"]';
  let held = null;
  function release() {
    if (!held) return;
    const { node, to, t0, down } = held; held = null;
    setTimeout(() => { down.cancel(); anim(node, [{ scale: to }, { scale: '1.015', offset: 0.6 }, { scale: '1' }], 220); }, Math.max(0, 80 - (Date.now() - t0)));
  }
  document.addEventListener('pointerdown', (e) => {
    release();
    if (e.button > 0 || still() || !e.target.closest) return;
    const node = e.target.closest(PRESS);
    if (!node || node.disabled || node.closest('.mv-slide, .mv-hold, .mv-drops, .mv-day')) return;
    const w = node.offsetWidth, to = String(w > 220 ? 0.98 : w > 110 ? 0.965 : 0.92);
    held = { node, to, t0: Date.now(), down: node.animate([{ scale: '1' }, { scale: to }], { duration: 90, easing: 'ease-out', fill: 'forwards' }) };
  }, true);
  ['pointerup', 'pointercancel'].forEach((ev) => document.addEventListener(ev, release, true));

  // Tenere premuto un link o un'immagine non li "stacca" con il loro indirizzo.
  document.addEventListener('dragstart', (e) => { if (e.target.closest && e.target.closest('a, img')) e.preventDefault(); });

  window.MementoMotion = { copied, announce, pin, strike, strikeField, shake, busy, idle, fail, bin, toBin, hold, slider, drops, elastic, dayNight, PLANE, CHECK };
}());
