// Caricamento di file con multer (Drive e importazione CSV del Vault): nome salvato sicuro, contenuto intatto,
// campi del modulo letti, file troppo grandi rifiutati.
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const fs = require('fs');
const path = require('path');

process.env.DB_PATH = ':memory:';
process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || 'test-encryption-key-not-for-production';
const driveRouter = require('./routes/drive');
const vaultRouter = require('./routes/vault');

const UPLOAD_DIR = path.join(__dirname, '..', 'uploads');

async function withServer(fn) {
  const app = express();
  app.use(express.json());
  app.use('/drive', driveRouter);
  app.use('/vault', vaultRouter);
  // come in index.js: gli errori di multer diventano una risposta, non un crash
  app.use((err, req, res, next) => res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 500).json({ error: err.message }));
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('drive: caricamento, campi del modulo, download con lo stesso contenuto', async () => {
  await withServer(async (base) => {
    const contenuto = 'documento A\n'.repeat(1000);
    const form = new FormData();
    form.append('file', new Blob([contenuto], { type: 'text/plain' }), 'Documento A.TXT');
    form.append('folder', 'Casa');
    form.append('tags', JSON.stringify(['prova']));
    form.append('display_name', '  Nome A  ');
    const r = await fetch(base + '/drive', { method: 'POST', body: form });
    assert.equal(r.status, 201);
    const doc = await r.json();
    try {
      assert.equal(doc.original_name, 'Documento A.TXT');
      assert.match(doc.stored_name, /^[0-9a-f]{32}\.txt$/);
      assert.equal(doc.folder, 'Casa');
      assert.deepEqual(doc.tags, ['prova']);
      assert.equal(doc.display_name, 'Nome A');
      assert.equal(doc.size, Buffer.byteLength(contenuto));
      const giu = await fetch(`${base}/drive/${doc.id}/download`);
      assert.equal(giu.status, 200);
      assert.equal(await giu.text(), contenuto);
    } finally {
      fs.rmSync(path.join(UPLOAD_DIR, doc.stored_name), { force: true });
    }
  });
});

test('drive: estensione strana scartata, richiesta senza file rifiutata', async () => {
  await withServer(async (base) => {
    const form = new FormData();
    form.append('file', new Blob(['x']), 'nome.<script>');
    const doc = await (await fetch(base + '/drive', { method: 'POST', body: form })).json();
    fs.rmSync(path.join(UPLOAD_DIR, doc.stored_name), { force: true });
    assert.match(doc.stored_name, /^[0-9a-f]{32}$/);
    const vuoto = await fetch(base + '/drive', { method: 'POST', body: new FormData() });
    assert.equal(vuoto.status, 400);
  });
});

test('vault: importazione CSV dal modulo, file oltre 5 MB rifiutato', async () => {
  await withServer(async (base) => {
    const csv = 'name,url,username,password\nSito A,https://example.org,utente-a,segreta-a\nSito B,,utente-b,segreta-b\n';
    const form = new FormData();
    form.append('file', new Blob([csv], { type: 'text/csv' }), 'password.csv');
    const r = await fetch(base + '/vault/import', { method: 'POST', body: form });
    assert.equal(r.status, 200);
    const esito = await r.json();
    assert.equal(esito.imported, 2);

    const grande = new FormData();
    grande.append('file', new Blob([Buffer.alloc(6 * 1024 * 1024, 97)]), 'grande.csv');
    const no = await fetch(base + '/vault/import', { method: 'POST', body: grande });
    assert.equal(no.status, 413);
  });
});
