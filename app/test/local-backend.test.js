'use strict';
// Motore della modalita' "Sul telefono": stesse risposte del server, archivio
// cifrato, esportazione, unione di due copie.
const test = require('node:test');
const assert = require('node:assert/strict');
const { LocalBackend, mergeStates, memoryStorage, parseCsv } = require('../src/local-backend');
const serverTotp = require('../../server/totp');
const appTotp = require('../src/totp');

async function call(be, path, method = 'GET', body) {
  const res = await be.request(path, { method, body: body === undefined ? undefined : (body instanceof FormData ? body : JSON.stringify(body)) });
  return { status: res.status, data: await res.json() };
}
async function fresh() {
  const storage = memoryStorage();
  const be = new LocalBackend(storage);
  await call(be, '/auth/setup', 'POST', { username: 'io', password: 'password-lunga' });
  return { be, storage };
}

test('primo avvio, blocco e sblocco con la password', async () => {
  const storage = memoryStorage();
  const be = new LocalBackend(storage);
  assert.deepEqual((await call(be, '/auth/status')).data, { setupNeeded: true, authenticated: false, local: true });
  assert.equal((await call(be, '/auth/setup', 'POST', { username: 'io', password: 'corta' })).status, 400);
  await call(be, '/auth/setup', 'POST', { username: 'io', password: 'password-lunga' });
  await call(be, '/ideas', 'POST', { title: 'Prima nota' });
  await call(be, '/auth/logout', 'POST');
  assert.equal((await call(be, '/ideas')).status, 401);

  const again = new LocalBackend(storage);
  assert.equal((await call(again, '/auth/login', 'POST', { password: 'sbagliata' })).status, 401);
  assert.equal((await call(again, '/auth/login', 'POST', { password: 'password-lunga' })).status, 200);
  assert.equal((await call(again, '/ideas')).data[0].title, 'Prima nota');
});

test("l'archivio su disco e' cifrato: niente testo in chiaro", async () => {
  const { be, storage } = await fresh();
  await call(be, '/vault', 'POST', { site: 'Banca', password: 'segretissima-123' });
  const raw = JSON.stringify(await storage.get('archive'));
  assert.ok(!raw.includes('segretissima-123'));
  assert.ok(!raw.includes('Banca'));
});

test('note, progetti e promemoria rispondono come il server', async () => {
  const { be } = await fresh();
  const idea = (await call(be, '/ideas', 'POST', { title: 'Idea', tags: ['casa'], checklist: [{ text: 'a', done: false }] }));
  assert.equal(idea.status, 201);
  assert.deepEqual(idea.data.tags, ['casa']);
  const upd = await call(be, `/ideas/${idea.data.id}`, 'PUT', { checklist: [{ text: 'a', done: true }] });
  assert.equal(upd.data.title, 'Idea');
  assert.equal(upd.data.checklist[0].done, true);
  // Note in stile Keep: titolo facoltativo, colore, fissata, archivio.
  assert.equal((await call(be, '/ideas', 'POST', { title: '', body: '' })).status, 400);
  const keep = await call(be, '/ideas', 'POST', { body: 'Senza titolo', color: 'pink', pinned: true });
  assert.equal(keep.status, 201);
  assert.deepEqual([keep.data.color, keep.data.pinned, keep.data.archived], ['pink', true, false]);
  const arch = await call(be, `/ideas/${keep.data.id}`, 'PUT', { archived: true, pinned: false, color: 'nonvalido' });
  assert.deepEqual([arch.data.color, arch.data.pinned, arch.data.archived, arch.data.body], ['', false, true, 'Senza titolo']);
  assert.equal((await call(be, '/search?q=senza')).data.find((r) => r.id === keep.data.id).label, 'Senza titolo');

  const proj = await call(be, '/projects', 'POST', { title: 'Trasloco', status: 'strano', deadline: '2026-12-01' });
  assert.equal(proj.data.status, 'da_fare');
  assert.equal((await call(be, `/projects/${proj.data.id}`, 'PUT', { status: 'in_corso' })).data.deadline, '2026-12-01');

  assert.equal((await call(be, '/reminders', 'POST', { label: 'x' })).status, 400);
  const rem = await call(be, '/reminders', 'POST', { label: 'Bolletta', date: '2026-11-20', time: '' });
  assert.equal(rem.data.time, null);
  const moved = await call(be, `/reminders/${rem.data.id}`, 'PUT', { date: '2026-11-21' });
  assert.equal(moved.data.label, 'Bolletta');
  assert.equal(moved.data.date, '2026-11-21');
});

test('cestino: elimina, ripristina, svuota', async () => {
  const { be } = await fresh();
  const idea = (await call(be, '/ideas', 'POST', { title: 'Da buttare' })).data;
  assert.equal((await call(be, `/ideas/${idea.id}`, 'DELETE')).status, 204);
  assert.equal((await call(be, '/ideas')).data.length, 0);
  const trash = (await call(be, '/trash')).data;
  assert.equal(trash[0].type, 'idea');
  await call(be, `/trash/idea/${idea.id}/restore`, 'POST');
  assert.equal((await call(be, '/ideas')).data.length, 1);
  await call(be, `/ideas/${idea.id}`, 'DELETE');
  assert.equal((await call(be, `/trash/idea/${idea.id}`, 'DELETE')).status, 204);
  assert.equal((await call(be, '/trash')).data.length, 0);
  assert.equal(be.state.purged.length, 1);
});

test('cartelle: collegare e scollegare elementi', async () => {
  const { be } = await fresh();
  const d = (await call(be, '/dossiers', 'POST', { title: 'Casa' })).data;
  const idea = (await call(be, '/ideas', 'POST', { title: 'Caldaia' })).data;
  const linked = await call(be, `/dossiers/${d.id}/links`, 'POST', { item_type: 'idea', item_id: idea.id });
  assert.deepEqual(linked.data.items, [{ type: 'idea', id: idea.id, label: 'Caldaia' }]);
  await call(be, `/dossiers/${d.id}/links`, 'POST', { item_type: 'idea', item_id: idea.id });
  assert.equal((await call(be, `/dossiers/${d.id}`)).data.items.length, 1);
  await call(be, `/dossiers/${d.id}/links/idea/${idea.id}`, 'DELETE');
  assert.equal((await call(be, '/dossiers')).data[0].items.length, 0);
});

test('vault: la password si vede solo con reveal, il codice 2FA coincide con il server', async () => {
  const { be } = await fresh();
  const v = (await call(be, '/vault', 'POST', { site: 'Banca', username: 'io', password: 'pw', totp_secret: 'jbsw y3dp ehpk 3pxp' })).data;
  assert.equal(v.password, undefined);
  assert.equal(v.hasTotp, true);
  assert.equal((await call(be, `/vault/${v.id}/reveal`)).data.password, 'pw');
  const { data } = await call(be, `/vault/${v.id}/totp`);
  assert.equal(data.code, serverTotp.codeForStep('JBSWY3DPEHPK3PXP', serverTotp.currentStep()));
  for (const step of [0, 1, 59, 1234567]) {
    assert.equal(await appTotp.codeForStep('JBSWY3DPEHPK3PXP', step), serverTotp.codeForStep('JBSWY3DPEHPK3PXP', step));
  }
  assert.equal((await call(be, '/vault', 'POST', { site: 'x', password: 'y', totp_secret: '1111' })).status, 400);
});

test('vault: totp-known come sul server', async () => {
  const { be } = await fresh();
  await call(be, '/vault', 'POST', { site: 'Servizio A', type: 'code', password: '', totp_secret: 'jbsw y3dp ehpk 3pxp' });
  const r = await call(be, '/vault/totp-known', 'POST', { secrets: ['JBSWY3DPEHPK3PXP', 'MZXW6YTBOI'] });
  assert.deepEqual(r.data, { known: [true, false] });
  assert.equal((await call(be, '/vault/totp-known', 'POST', {})).status, 400);
});

test('vault: conferma con impronta richiesta dal telefono', async () => {
  const storage = memoryStorage();
  let allow = false;
  const be = new LocalBackend(storage, { confirmReveal: async () => allow });
  await call(be, '/auth/setup', 'POST', { username: 'io', password: 'password-lunga' });
  const v = (await call(be, '/vault', 'POST', { site: 'Banca', password: 'pw' })).data;
  assert.equal((await call(be, `/vault/${v.id}/reveal`)).status, 403);
  allow = true;
  assert.equal((await call(be, `/vault/${v.id}/reveal`)).data.password, 'pw');
});

test('import CSV del vault con virgolette', async () => {
  const rows = parseCsv('name,url,username,password\n"Banca, conto",https://b.it,io,"p""w"\nVuota,,,\n');
  assert.equal(rows[0].name, 'Banca, conto');
  assert.equal(rows[0].password, 'p"w');
  const { be } = await fresh();
  const fd = new FormData();
  fd.append('file', new File(['name,password\nA,1\nB,\n'], 'x.csv', { type: 'text/csv' }));
  const r = await call(be, '/vault/import', 'POST', fd);
  assert.deepEqual(r.data, { imported: 1, skipped: 1, total: 2 });
});

test('drive: i file sono cifrati e si riaprono', async () => {
  const { be, storage } = await fresh();
  const fd = new FormData();
  fd.append('file', new File(['contenuto riservato'], 'carta.txt', { type: 'text/plain' }));
  fd.append('display_name', 'Carta');
  const doc = (await call(be, '/drive', 'POST', fd)).data;
  assert.equal(doc.display_name, 'Carta');
  const stored = JSON.stringify(await storage.get('file:' + doc.stored_name));
  assert.ok(!stored.includes('riservato'));
  const { blob, name } = await be.fileBlob(doc.id);
  assert.equal(name, 'carta.txt');
  assert.equal(await blob.text(), 'contenuto riservato');
  await assert.rejects(be.fileBlob(doc.id, { preview: true }), /Anteprima/);
});

test('esportazione cifrata e importazione su un altro telefono', async () => {
  const { be } = await fresh();
  await call(be, '/ideas', 'POST', { title: 'Nota da portare' });
  const fd = new FormData();
  fd.append('file', new File(['pdf finto'], 'a.pdf', { type: 'application/pdf' }));
  await call(be, '/drive', 'POST', fd);
  const file = await be.exportFile('password-del-file');
  assert.equal(file.format, 'memento-export');
  assert.ok(!JSON.stringify(file).includes('Nota da portare'));

  const other = (await fresh()).be;
  await assert.rejects(other.importFile(file, 'sbagliata'), /errata/);
  const counts = await other.importFile(file, 'password-del-file');
  assert.equal(counts.ideas, 1);
  const docs = (await call(other, '/drive')).data;
  assert.equal(await (await other.fileBlob(docs[0].id)).blob.text(), 'pdf finto');
});

test('unione di due copie: vince la modifica piu\' recente, le lapidi restano', async () => {
  const base = { schema: 1, user: { username: 'io' }, purged: [], tables: { ideas: [{ id: 1, title: 'vecchio', _rev: 10 }, { id: 2, title: 'solo A', _rev: 5 }] } };
  const other = { schema: 1, user: { username: '' }, purged: [{ table: 'ideas', id: 2, at: 20 }], tables: { ideas: [{ id: 1, title: 'nuovo', _rev: 30 }, { id: 3, title: 'solo B', _rev: 7 }] } };
  const m = mergeStates(base, other);
  const titles = Object.fromEntries(m.tables.ideas.map((r) => [r.id, r.title]));
  assert.deepEqual(titles, { 1: 'nuovo', 3: 'solo B' });
  assert.equal(m.user.username, 'io');
});

test('cambio password: i dati e i file restano leggibili', async () => {
  const { be, storage } = await fresh();
  const fd = new FormData();
  fd.append('file', new File(['ciao'], 'a.txt', { type: 'text/plain' }));
  const doc = (await call(be, '/drive', 'POST', fd)).data;
  await assert.rejects(be.changePassword('sbagliata', 'nuova-password'), /errata/);
  await be.changePassword('password-lunga', 'nuova-password');
  const again = new LocalBackend(storage);
  assert.equal((await call(again, '/auth/login', 'POST', { password: 'password-lunga' })).status, 401);
  await call(again, '/auth/login', 'POST', { password: 'nuova-password' });
  assert.equal(await (await again.fileBlob(doc.id)).blob.text(), 'ciao');
});

test('sblocco con la chiave custodita dal telefono (impronta)', async () => {
  const { be, storage } = await fresh();
  await call(be, '/ideas', 'POST', { title: 'x' });
  const raw = await be.exportRawKey();
  const again = new LocalBackend(storage);
  await again.unlockWithKey(raw);
  assert.equal((await call(again, '/ideas')).data.length, 1);
});

test('carte fedelta\' e regalo: come sul server', async () => {
  const { be, storage } = await fresh();
  const g = (await call(be, '/cards', 'POST', { kind: 'regalo', name: 'Libreria', brand: 'feltrinelli', balance: '25,50', pin: '4321', format: 'QR', number: 'ABC' })).data;
  assert.equal(g.brand, 'feltrinelli');
  assert.equal(g.balance, 25.5);
  assert.equal(g.hasPin, true);
  assert.equal(g.pin, undefined);
  assert.equal((await call(be, `/cards/${g.id}/pin`)).data.pin, '4321');
  assert.equal((await call(be, `/cards/${g.id}/spend`, 'POST', { amount: 30 })).data.balance, 0);
  assert.ok(!JSON.stringify(await storage.get('archive')).includes('4321'));
  assert.equal((await call(be, '/search?q=libr')).data[0].type, 'card');
  await call(be, `/cards/${g.id}`, 'DELETE');
  assert.equal((await call(be, '/trash')).data[0].type, 'card');
});

test('vault: tipo Codici anche solo con il segreto 2FA', async () => {
  const { be } = await fresh();
  assert.equal((await call(be, '/vault', 'POST', { site: 'X', type: 'code' })).status, 400);
  const c = await call(be, '/vault', 'POST', { site: 'GitHub', type: 'code', totp_secret: 'JBSWY3DPEHPK3PXP' });
  assert.equal(c.status, 201);
  assert.equal(c.data.type, 'code');
  assert.equal(c.data.hasTotp, true);
});

test('verifica in due passaggi sul telefono: attivazione, sblocco, codici di recupero', async () => {
  const { be, storage } = await fresh();
  const setup = (await call(be, '/security/totp/setup', 'POST')).data;
  assert.match(setup.otpauth, /^otpauth:\/\/totp\//);
  const secret = setup.secret.replace(/\s/g, '');
  assert.equal((await call(be, '/security/totp/enable', 'POST', { code: '000000' })).status, 400);
  const code = await appTotp.codeForStep(secret, appTotp.currentStep());
  const enabled = (await call(be, '/security/totp/enable', 'POST', { code })).data;
  assert.equal(enabled.recoveryCodes.length, 10);
  assert.equal((await call(be, '/security')).data.recoveryCodesLeft, 10);

  const again = new LocalBackend(storage);
  const noCode = await call(again, '/auth/login', 'POST', { password: 'password-lunga' });
  assert.equal(noCode.status, 401);
  assert.equal(noCode.data.totpRequired, true);
  assert.equal((await call(again, '/ideas')).status, 401);
  // lo stesso codice gia' usato non vale una seconda volta
  assert.equal((await call(again, '/auth/login', 'POST', { password: 'password-lunga', code })).status, 401);
  assert.equal((await call(again, '/auth/login', 'POST', { password: 'password-lunga', code: enabled.recoveryCodes[0] })).status, 200);
  assert.equal((await call(again, '/security')).data.recoveryCodesLeft, 9);
  await call(again, '/auth/logout', 'POST');
  assert.equal((await call(again, '/auth/login', 'POST', { password: 'password-lunga', code: enabled.recoveryCodes[0] })).status, 401);
  await call(again, '/auth/login', 'POST', { password: 'password-lunga', code: enabled.recoveryCodes[1] });
  assert.equal((await call(again, '/security/totp/disable', 'POST', { password: 'sbagliata' })).status, 403);
  await call(again, '/security/totp/disable', 'POST', { password: 'password-lunga' });
  await call(again, '/auth/logout', 'POST');
  assert.equal((await call(again, '/auth/login', 'POST', { password: 'password-lunga' })).status, 200);
});

test('copia sul cloud: due telefoni con la stessa password principale', async () => {
  const a = (await fresh()).be;
  await call(a, '/ideas', 'POST', { title: 'Dal telefono A' });
  const fd = new FormData();
  fd.append('file', new File(['documento A'], 'a.txt', { type: 'text/plain' }));
  const doc = (await call(a, '/drive', 'POST', fd)).data;
  await assert.rejects(a.setupCloudKey('sbagliata'), /Password/);
  await a.setupCloudKey('password-lunga');
  const env = await a.cloudEnvelope();
  assert.ok(!JSON.stringify(env).includes('Dal telefono A'));
  assert.ok(!JSON.stringify(env).includes(a.state.settings.cloud.key));
  const encFile = await a.cloudFile(doc.stored_name);

  // telefono B: archivio con sale diverso, stessa password principale
  const b = (await fresh()).be;
  await call(b, '/ideas', 'POST', { title: 'Dal telefono B' });
  await assert.rejects(b.openCloudEnvelope(env), (e) => e.data && e.data.passwordRequired);
  const payload = await b.openCloudEnvelope(env, 'password-lunga');
  await b.mergeRemote(payload.state);
  await b.importCloudFile(doc.stored_name, encFile);
  const titles = (await call(b, '/ideas')).data.map((i) => i.title).sort();
  assert.deepEqual(titles, ['Dal telefono A', 'Dal telefono B']);
  assert.equal(await (await b.fileBlob(doc.id)).blob.text(), 'documento A');
  // B ricarica e A riapre senza chiedere la password (stessa chiave cloud)
  const env2 = await b.cloudEnvelope();
  const back = await a.openCloudEnvelope(env2);
  await a.mergeRemote(back.state);
  assert.equal((await call(a, '/ideas')).data.length, 2);
});

// Simula Google Drive: file per id, come li vede ciascuno.
async function syncShares(drive, be, email) {
  await be.ensureIdentity(email);
  drive.identities[email] = (await be.ensureIdentity(email)).publicJwk;
  for (const [who, jwk] of Object.entries(drive.identities)) if (who !== email) await be.learnContact(who, jwk);
  const ids = [];
  for (const [fid, f] of Object.entries(drive.files)) {
    if (!f.access.includes(email)) continue;
    ids.push(f.content.id);
    await be.applyShareFile(f.content, fid);
  }
  await be.dropMissingShares(ids);
  for (const o of await be.shareOutbox()) {
    const fid = o.fileId || 'f' + Object.keys(drive.files).length;
    const access = o.isOwner ? [o.owner, ...o.members.map((m) => m.email)] : drive.files[fid].access;
    drive.files[fid] = { content: o.file, access };
    await be.markShared(o.entryId, fid, o.pending);
  }
}

test('condivisione di una voce: invito, visualizzazione, modifica, revoca', async () => {
  const drive = { files: {}, identities: {} };
  const utenteA = (await fresh()).be;
  const utenteB = (await fresh()).be;
  assert.equal((await call(utenteA, '/vault', 'POST', { site: 'x', password: 'y' })).status, 201);
  const v = (await call(utenteA, '/vault', 'POST', { site: 'Netflix', username: 'famiglia', password: 'segreta-1' })).data;
  assert.equal((await call(utenteA, `/vault/${v.id}/share`, 'POST', { email: 'b@example.com' })).status, 400); // Drive non collegato
  await syncShares(drive, utenteA, 'a@example.com');
  assert.equal((await call(utenteA, `/vault/${v.id}/share`, 'POST', { email: 'non-valida' })).status, 400);
  const shared = (await call(utenteA, `/vault/${v.id}/share`, 'POST', { email: 'B@Example.com', role: 'reader' })).data;
  assert.deepEqual(shared.share.members, [{ email: 'b@example.com', role: 'reader' }]);

  // primo giro: B non ha ancora pubblicato la chiave -> in attesa
  await syncShares(drive, utenteA, 'a@example.com');
  assert.ok(!JSON.stringify(drive.files).includes('segreta-1'));
  await syncShares(drive, utenteB, 'b@example.com');
  assert.equal((await call(utenteB, '/vault')).data.length, 0);
  // A impara la chiave di B e riscrive il file, B ora la vede
  await syncShares(drive, utenteA, 'a@example.com');
  await syncShares(drive, utenteB, 'b@example.com');
  const [got] = (await call(utenteB, '/vault')).data;
  assert.equal(got.site, 'Netflix');
  assert.equal(got.share.role, 'reader');
  assert.equal(got.share.owner, 'a@example.com');
  assert.equal((await call(utenteB, `/vault/${got.id}/reveal`)).data.password, 'segreta-1');
  assert.equal((await call(utenteB, `/vault/${got.id}`, 'PUT', { password: 'cambiata' })).status, 403);
  assert.equal((await call(utenteB, `/vault/${got.id}/share`, 'POST', { email: 'altro@example.com' })).status, 403);

  // permesso di modifica: B cambia, A riceve
  await call(utenteA, `/vault/${v.id}/share`, 'POST', { email: 'b@example.com', role: 'writer' });
  await syncShares(drive, utenteA, 'a@example.com');
  await syncShares(drive, utenteB, 'b@example.com');
  assert.equal((await call(utenteB, '/vault')).data[0].share.role, 'writer');
  await new Promise((r) => setTimeout(r, 5));
  assert.equal((await call(utenteB, `/vault/${got.id}`, 'PUT', { password: 'cambiata-da-lei' })).status, 200);
  await syncShares(drive, utenteB, 'b@example.com');
  await syncShares(drive, utenteA, 'a@example.com');
  assert.equal((await call(utenteA, `/vault/${v.id}/reveal`)).data.password, 'cambiata-da-lei');

  // revoca: Drive toglie il file a B, la voce sparisce dal suo vault
  await call(utenteA, `/vault/${v.id}/share/b@example.com`, 'DELETE');
  await syncShares(drive, utenteA, 'a@example.com');
  assert.ok(!drive.files[Object.keys(drive.files)[0]].access.includes('b@example.com'));
  await syncShares(drive, utenteB, 'b@example.com');
  assert.equal((await call(utenteB, '/vault')).data.length, 0);
});

test('passaggio di una voce con QR tra due telefoni, senza server', async () => {
  const a = (await fresh()).be;
  const b = (await fresh()).be;
  const c = (await fresh()).be;
  const v = (await call(a, '/vault', 'POST', { site: 'Wi-Fi ufficio', password: 'rete-segreta', totp_secret: 'JBSWY3DPEHPK3PXP', notes: 'piano 2' })).data;
  const qrB = await b.identityQr();
  assert.match(qrB, /^MEMENTO-ID1:/);
  await assert.rejects(a.readIdentityQr('ciao'), /codice di un telefono/);
  const recipient = await a.readIdentityQr(qrB);
  const qrVoce = await a.transferQr(v.id, recipient);
  assert.ok(qrVoce.length < 2600);
  assert.ok(!qrVoce.includes('rete-segreta'));
  await c.identityQr();
  await assert.rejects(c.receiveTransferQr(qrVoce), /altro telefono/);
  const got = await b.receiveTransferQr(qrVoce);
  assert.equal(got.site, 'Wi-Fi ufficio');
  const [entry] = (await call(b, '/vault')).data;
  assert.equal(entry.hasTotp, true);
  assert.equal((await call(b, `/vault/${entry.id}/reveal`)).data.password, 'rete-segreta');
  assert.equal(entry.notes, 'piano 2');
});

test('passaggio di abbonamenti, carte, scadenze e note: QR con il tipo giusto', async () => {
  const a = (await fresh()).be;
  const b = (await fresh()).be;
  const who = await a.readIdentityQr(await b.identityQr('memento-abcdef1234'));
  assert.equal(who.peer, 'memento-abcdef1234');
  const acc = (await call(a, '/accounts', 'POST', { service: 'Palestra', amount: 39.9, billing_frequency: 'mensile', renewal_day: 5, vault_entry_id: null, notes: 'utente A' })).data;
  const card = (await call(a, '/cards', 'POST', { name: 'Negozio', number: '12345', pin: '0000', kind: 'regalo', balance: 20 })).data;
  const rem = (await call(a, '/reminders', 'POST', { label: 'Revisione auto', date: '2027-03-01' })).data;
  const idea = (await call(a, '/ideas', 'POST', { title: 'Lista spesa', checklist: [{ text: 'pane', done: false }] })).data;
  const proj = (await call(a, '/projects', 'POST', { title: 'Cucina', status: 'in_corso', budget: [{ label: 'mobili', amount: 900 }] })).data;
  for (const [type, id] of [['account', acc.id], ['card', card.id], ['reminder', rem.id], ['idea', idea.id], ['project', proj.id]]) {
    const sealed = await a.sealTransfer(type, id, who);
    const qr = a.transferQrText(sealed);
    assert.ok(qr && qr.startsWith('MEMENTO-V2:'));
    const got = await b.receiveTransfer(qr);
    assert.equal(got.type, type);
  }
  const [acc2] = (await call(b, '/accounts')).data;
  assert.equal(acc2.service, 'Palestra');
  assert.equal(acc2.amount, 39.9);
  assert.equal(acc2.vault_entry_id, null);
  const [card2] = (await call(b, '/cards')).data;
  assert.equal(card2.hasPin, true);
  assert.equal((await call(b, `/cards/${card2.id}/pin`)).data.pin, '0000');
  assert.equal((await call(b, '/reminders')).data[0].date, '2027-03-01');
  assert.equal((await call(b, '/ideas')).data[0].checklist[0].text, 'pane');
  assert.equal((await call(b, '/projects')).data[0].status, 'in_corso');
});

test('passaggio di una cartella con un documento: file .memento e campi ripuliti', async () => {
  const a = (await fresh()).be;
  const b = (await fresh()).be;
  const c = (await fresh()).be;
  const who = await a.readIdentityQr(await b.identityQr());
  const fd = new FormData();
  fd.append('file', new Blob([new Uint8Array(200000).fill(7)], { type: 'application/pdf' }), 'contratto.pdf');
  const doc = (await call(a, '/drive', 'POST', fd)).data;
  const d = (await call(a, '/dossiers', 'POST', { title: 'Casa' })).data;
  const nota = (await call(a, '/ideas', 'POST', { title: 'Numeri utili' })).data;
  await call(a, `/dossiers/${d.id}/links`, 'POST', { item_type: 'document', item_id: doc.id });
  await call(a, `/dossiers/${d.id}/links`, 'POST', { item_type: 'idea', item_id: nota.id });
  const sealed = await a.sealTransfer('dossier', d.id, who);
  assert.equal(sealed.items, 3);
  const file = JSON.stringify(sealed);
  assert.ok(!file.includes('Numeri utili'));
  await c.identityQr();
  await assert.rejects(c.receiveTransfer(file), /altro telefono/);
  const got = await b.receiveTransfer(file);
  assert.equal(got.type, 'dossier');
  assert.equal(got.count, 1);
  assert.equal(got.total, 3);
  const d2 = (await call(b, `/dossiers/${got.id}`)).data;
  assert.deepEqual(d2.items.map((x) => x.type).sort(), ['document', 'idea']);
  const doc2 = (await call(b, '/drive')).data[0];
  const { blob } = await b.fileBlob(doc2.id);
  assert.equal(blob.size, 200000);
  // un pacchetto con campi estranei non scrive cio' che non e' previsto
  const odd = await b.importTransfer({ items: [{ type: 'vault', data: { site: 'X', password: 'p', type: 'boh', id: 1, share: { role: 'owner' } } }] }, 'utente A');
  const rec = b.find('vault', odd.id);
  assert.equal(rec.type, 'password');
  assert.equal(rec.share, undefined);
  assert.notEqual(rec.id, 1);
});

test('una sola scansione: QR con la chiave, elemento piccolo dentro, grande dal collegamento', async () => {
  const a = (await fresh()).be;
  const b = (await fresh()).be;
  const nota = (await call(a, '/ideas', 'POST', { title: 'Lista spesa', checklist: [{ text: 'pane', done: false }] })).data;
  const sealed = await a.sealOneScan('idea', nota.id);
  const { text, inline } = a.oneScanQrText(sealed, 'memento-abc123def4');
  assert.equal(inline, true);
  assert.ok(!text.includes('Lista spesa'));
  const got = await b.receiveTransfer(text);
  assert.equal(got.type, 'idea');
  assert.equal((await call(b, '/ideas')).data[0].checklist[0].text, 'pane');
  // documento grande: il QR porta solo chiave e indirizzo, il contenuto arriva a parte
  const fd = new FormData();
  fd.append('file', new Blob([new Uint8Array(50000).map((_, i) => (i * 7) % 256)], { type: 'application/pdf' }), 'grande.pdf');
  const doc = (await call(a, '/drive', 'POST', fd)).data;
  const big = await a.sealOneScan('document', doc.id);
  const qr = a.oneScanQrText(big, 'memento-abc123def4');
  assert.equal(qr.inline, false);
  assert.ok(qr.text.length < 200);
  await assert.rejects(b.receiveTransfer(qr.text), /collegamento diretto/);
  const info = b.readOneScanQr(qr.text);
  assert.equal(info.peer, 'memento-abc123def4');
  const got2 = await b.openOneScan(info, big.ct);
  assert.equal(got2.type, 'document');
  await assert.rejects(b.openOneScan({ ...info, key: btoa('x'.repeat(32)) }, big.ct), /non leggibile/);
});

test('selezione multipla: piu\' elementi in un solo passaggio, cartelle con il loro contenuto', async () => {
  const a = (await fresh()).be;
  const b = (await fresh()).be;
  const v1 = (await call(a, '/vault', 'POST', { site: 'Banca', password: 'p1' })).data;
  const v2 = (await call(a, '/vault', 'POST', { site: 'Posta', password: 'p2' })).data;
  const d = (await call(a, '/dossiers', 'POST', { title: 'Auto' })).data;
  const rem = (await call(a, '/reminders', 'POST', { label: 'Bollo', date: '2027-01-31' })).data;
  await call(a, `/dossiers/${d.id}/links`, 'POST', { item_type: 'reminder', item_id: rem.id });
  const sealed = await a.sealOneScan([{ type: 'vault', id: v1.id }, { type: 'dossier', id: d.id }, { type: 'vault', id: v2.id }]);
  assert.equal(sealed.items, 4);
  const { text, inline } = a.oneScanQrText(sealed, 'memento-abc123def4', { inlineMax: 5000 });
  assert.equal(inline, true);
  const got = await b.receiveTransfer(text);
  assert.equal(got.count, 3);
  assert.equal(got.total, 4);
  assert.deepEqual((await call(b, '/vault')).data.map((x) => x.site).sort(), ['Banca', 'Posta']);
  const [d2] = (await call(b, '/dossiers')).data;
  assert.deepEqual(d2.items.map((x) => x.label), ['Bollo']);
  // anche il file con password porta piu' elementi
  const env = await a.sealTransferFile([{ type: 'vault', id: v1.id }, { type: 'vault', id: v2.id }], undefined, 'gatto');
  const got2 = await b.openTransferFile(env, 'gatto');
  assert.equal(got2.count, 2);
});

test('file da mandare a distanza con password', async () => {
  const a = (await fresh()).be;
  const b = (await fresh()).be;
  const v = (await call(a, '/vault', 'POST', { site: 'Wi-Fi', password: 'segreta-wifi' })).data;
  await assert.rejects(a.sealTransferFile('vault', v.id, 'ab'), /almeno 4/);
  const env = await a.sealTransferFile('vault', v.id, 'gatto');
  assert.ok(!JSON.stringify(env).includes('segreta-wifi'));
  await assert.rejects(b.openTransferFile(env, 'cane'), /Password errata/);
  const got = await b.openTransferFile(env, 'gatto');
  assert.equal(got.label, 'Wi-Fi');
});

test('foto della tessera: al massimo due, solo immagini, non nell\'elenco', async () => {
  const { be } = await fresh();
  const c = (await call(be, '/cards', 'POST', { name: 'Negozio', number: '1' })).data;
  const foto = 'data:image/jpeg;base64,' + btoa('finta');
  const upd = (await call(be, `/cards/${c.id}`, 'PUT', { photos: [foto, 'http://x', foto, foto] })).data;
  assert.equal(upd.photoCount, 2);
  assert.equal((await call(be, '/cards')).data[0].photos, undefined);
  assert.deepEqual((await call(be, `/cards/${c.id}`)).data.photos, [foto, foto]);
});

test('finanziamento: rate salvate e niente scadenze dopo l\'ultima rata', async () => {
  const { be } = await fresh();
  const old = new Date(); old.setFullYear(old.getFullYear() - 2);
  const start = `${old.getFullYear()}-${String(old.getMonth() + 1).padStart(2, '0')}-05`;
  const done = await call(be, '/accounts', 'POST', { service: 'Divano', type: 'finanziamento', billing_frequency: 'mensile', amount: 50, start_date: start, installments: 10 });
  assert.equal(done.data.installments, 10);
  assert.equal(done.data.renewal_day, 5);
  const running = await call(be, '/accounts', 'POST', { service: 'Auto', type: 'finanziamento', billing_frequency: 'mensile', amount: 200, start_date: start, installments: 60 });
  const up = (await call(be, '/search/reminders/upcoming?days=40')).data.filter((x) => x.type === 'account').map((x) => x.id);
  assert.ok(up.includes(running.data.id));
  assert.ok(!up.includes(done.data.id));
});

test('carta d\'imbarco: ora di partenza come sul server', async () => {
  const { be } = await fresh();
  const c = (await call(be, '/cards', 'POST', { kind: 'volo', name: 'CTA → BGY · XZ 2825', flight_time: '14:35' })).data;
  assert.equal(c.flight_time, '14:35');
  assert.equal((await call(be, `/cards/${c.id}`, 'PUT', { flight_time: 'mezzogiorno' })).data.flight_time, '');
  assert.equal((await call(be, `/cards/${c.id}`, 'PUT', { flight_time: '07:05' })).data.flight_time, '07:05');
  assert.equal((await call(be, `/cards/${c.id}`, 'PUT', { name: 'CTA → BGY' })).data.flight_time, '07:05');
});

test('telegram: persone "tg:<id>" e piu\' elementi cifrati per un contatto', async () => {
  const a = (await fresh()).be;
  const b = (await fresh()).be;
  const v = (await call(a, '/vault', 'POST', { site: 'Wi-Fi casa', password: 'rete-1' })).data;
  const n = (await call(a, '/ideas', 'POST', { title: 'Lista', content: 'pane' })).data;
  await a.ensureIdentity('tg:111');
  const pubB = (await b.ensureIdentity('tg:222')).publicJwk;
  // con l'identita' di Telegram si aggiungono contatti, non email
  assert.equal((await call(a, `/vault/${v.id}/share`, 'POST', { email: 'b@example.com' })).status, 400);
  assert.equal((await call(a, `/vault/${v.id}/share`, 'POST', { email: 'tg:111' })).status, 400);
  // solo con le persone fidate (chiave presa dal QR)
  assert.equal((await call(a, `/vault/${v.id}/share`, 'POST', { email: 'tg:222', role: 'reader' })).status, 400);
  await a.trustContact('tg:222', pubB, 'Utente B');
  const shared = (await call(a, `/vault/${v.id}/share`, 'POST', { email: 'tg:222', role: 'reader' })).data;
  assert.deepEqual(shared.share.members, [{ email: 'tg:222', role: 'reader' }]);
  const [o] = await a.shareOutbox();
  assert.deepEqual(o.pending, []);
  assert.equal((await b.applyShareFile(JSON.parse(JSON.stringify(o.file)), 'tg')).status, 'ok');
  assert.equal((await call(b, `/vault/${(await call(b, '/vault')).data[0].id}/reveal`)).data.password, 'rete-1');
  // invio una tantum di due elementi insieme
  const sealed = await a.sealTransfer([{ type: 'vault', id: v.id }, { type: 'idea', id: n.id }], undefined, { publicJwk: pubB });
  assert.ok(!JSON.stringify(sealed).includes('pane'));
  const got = await b.receiveTransfer(JSON.parse(JSON.stringify(sealed)));
  assert.equal(got.total, 2);
});

test('file .mem e persone fidate: QR di 30 minuti, abbinamento, chiave cambiata', async () => {
  const a = (await fresh()).be;
  const b = (await fresh()).be;
  await a.ensureIdentity('tg:111');
  await a.setIdentityName('Utente A');
  await b.ensureIdentity('tg:222');
  const n = (await call(a, '/ideas', 'POST', { title: 'Ricetta', content: 'farina e uova' })).data;
  const sealedMem = await a.sealMem('idea', n.id);
  const file = sealedMem.file;
  assert.equal(file.format, 'memento-mem');
  assert.ok(!JSON.stringify(file).includes('farina'));
  const exp = Date.now() + 30 * 60000;
  const text = await a.memQr({ id: file.id, key: sealedMem.key, exp, pair: 'a1b2c3d4e5f60718', tg: 111 });
  const info = await b.readMemQr(text);
  assert.equal(info.id, file.id);
  assert.equal(info.tg, 111);
  assert.equal(info.name, 'Utente A');
  assert.equal(info.expired, false);
  assert.equal(info.pair, 'a1b2c3d4e5f60718');
  // chiave sbagliata: il file non si apre
  const other = await a.sealMem('idea', n.id);
  await assert.rejects(b.openMem(JSON.parse(JSON.stringify(file)), other.key), /non corrisponde/);
  const got = await b.openMem(JSON.parse(JSON.stringify(file)), info.key, info.name);
  assert.equal(got.label, 'Ricetta');
  assert.equal(got.from, 'Utente A');
  // B si fida di A con la chiave del QR, A di B con la risposta
  assert.equal(b.isTrusted('tg:111'), false);
  await b.trustContact('tg:111', info.publicJwk, info.name);
  assert.equal(b.isTrusted('tg:111'), true);
  assert.deepEqual(b.trustedList().map((t) => t.name), ['Utente A']);
  const pubB = b.state.settings.identity.publicJwk;
  await a.trustContact('tg:222', pubB, 'Utente B');
  // da qui in poi invio diretto, cifrato per B
  const direct = await a.sealTransfer('idea', n.id, { publicJwk: a.state.settings.contacts['tg:222'] });
  assert.equal((await b.receiveTransfer(JSON.parse(JSON.stringify(direct)))).label, 'Ricetta');
  // QR scaduto e QR di solo abbinamento
  assert.equal((await b.readMemQr(await a.memQr({ exp: Date.now() - 1000, pair: 'ffffffffffffffff', tg: 111 }))).expired, true);
  assert.equal((await b.readMemQr(await a.memQr({ exp, pair: 'ffffffffffffffff', tg: 111 }))).id, null);
  assert.equal(await b.readMemQr('MEMENTO-T3:abc'), null);
  // chiave cambiata: non si usa piu' finche' non si rifa' il QR
  await a.markKeyChanged('tg:222');
  assert.equal(a.isTrusted('tg:222'), false);
  assert.equal(a.trustedList()[0].changed, true);
  await a.trustContact('tg:222', pubB, 'Utente B');
  assert.equal(a.isTrusted('tg:222'), true);
  await a.untrust('tg:222');
  assert.equal(a.isTrusted('tg:222'), false);
  assert.equal(a.state.settings.contacts['tg:222'], undefined);
});
