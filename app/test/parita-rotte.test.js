'use strict';
// Parità tra il server e la modalità "Sul telefono": ogni rotta di server/routes deve esistere anche in
// local-backend.js, altrimenti nell'app quella funzione risponde "Endpoint non trovato".
// Le rotte che hanno senso solo sul server stanno in SOLO_SERVER, con il motivo.
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DB_PATH = ':memory:';
process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || 'test-encryption-key-not-for-production';
const { LocalBackend, memoryStorage } = require('../src/local-backend');

// moduli montati in server/index.js come app.use('/api/<nome>', …, require('./routes/<nome>')): letti dal file, così
// un modulo nuovo entra nella prova da solo (app-store resta fuori: è il backup dei telefoni sul server)
const fs = require('fs');
const path = require('path');
const INDEX = fs.readFileSync(path.join(__dirname, '..', '..', 'server', 'index.js'), 'utf8');
const MONTATE = [...INDEX.matchAll(/app\.use\('\/api\/([a-z-]+)',[^;]*require\('\.\/routes\/([a-z-]+)'\)\)/g)]
  .filter((m) => m[1] === m[2]).map((m) => m[1]);

const SOLO_SERVER = {
  'push': 'notifiche push del browser: sul telefono ci sono le notifiche locali',
  'drive/:id/download': 'sul telefono il file si apre con fileBlob (shell.js intercetta il link)',
  'drive/:id/view': 'come sopra: anteprima con fileBlob e un indirizzo blob:',
  'backup': '.zip e "Esporta per l\'app" sono del server; nell\'app le Impostazioni sono di shell.js (renderSettings)',
};

function rotteServer() {
  const out = [];
  for (const nome of MONTATE) {
    const router = require('../../server/routes/' + nome);
    for (const l of router.stack) {
      if (!l.route) continue;
      for (const metodo of Object.keys(l.route.methods)) {
        out.push({ metodo: metodo.toUpperCase(), percorso: '/' + nome + (l.route.path === '/' ? '' : l.route.path) });
      }
    }
  }
  return out;
}

function soloServer(percorso) {
  return Object.keys(SOLO_SERVER).find((k) => percorso === '/' + k || (!k.includes('/') && percorso.startsWith('/' + k + '/')));
}

test('ogni rotta del server esiste anche nella modalità "Sul telefono"', async () => {
  const be = new LocalBackend(memoryStorage());
  await be.request('/auth/setup', { method: 'POST', body: JSON.stringify({ username: 'utente-a', password: 'password-lunga' }) });
  const mancanti = [];
  const rotte = rotteServer();
  assert.ok(MONTATE.length >= 13 && rotte.length > 50, 'moduli letti: ' + MONTATE.join(', '));
  for (const r of rotte) {
    if (soloServer(r.percorso)) continue;
    const percorso = r.percorso.replace(/:[A-Za-z_]+/g, '999999');
    const body = r.metodo === 'GET' || r.metodo === 'DELETE' ? undefined : JSON.stringify({});
    const res = await be.request(percorso, { method: r.metodo, body });
    const dati = await res.json().catch(() => null);
    if (res.status === 404 && dati && dati.error === 'Endpoint non trovato') mancanti.push(r.metodo + ' ' + r.percorso);
  }
  assert.deepEqual(mancanti, [], 'rotte mancanti in local-backend.js (aggiungerle o metterle in SOLO_SERVER con il motivo)');
});
