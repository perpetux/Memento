'use strict';
// Modifica il progetto Android generato da "npx cap add android" (in CI):
// permessi, indirizzi memento://, scorciatoie, widget, icona a tema, file
// sostitutivi in android-overrides/. Idempotente.
const fs = require('fs');
const path = require('path');

const APP = path.join(__dirname, '..');
const AND = path.join(APP, 'android', 'app', 'src', 'main');
const OVR = path.join(APP, 'android-overrides');
const PKG_DIR = path.join(AND, 'java', 'io', 'github', 'katergaris', 'memento');

// Versione: 'github' (branch main) o 'play' (branch play), da canale.json.
const CANALE = require('../canale.json');
const PLAY = CANALE.canale === 'play';

// 1. Java: widget e plugin comuni, poi quelli del canale (GitHub:
// aggiornamento dell'APK; Play: mance e accesso Google) con la sua MainActivity.
for (const dir of [path.join(OVR, 'java'), path.join(OVR, 'canale', PLAY ? 'play' : 'github', 'java')]) {
  for (const f of fs.readdirSync(dir)) fs.copyFileSync(path.join(dir, f), path.join(PKG_DIR, f));
}
// 1b. Telegram (solo GitHub): classe Java di TDLib e chiave dell'app (api_id e
// api_hash dai segreti TG_API_ID/TG_API_HASH di Actions) scritta non in chiaro:
// byte in ordine casuale coperti da una maschera casuale, diversi a ogni build
// (come Sintonia). Non e' una cifratura vera: l'app deve poterla leggere.
// Senza segreti la chiave resta vuota e Telegram spento.
if (!PLAY) {
  const TD = path.join(AND, 'java', 'org', 'drinkless', 'tdlib');
  fs.mkdirSync(TD, { recursive: true });
  fs.copyFileSync(path.join(OVR, 'canale', 'github', 'tdlib', 'org', 'drinkless', 'tdlib', 'JsonClient.java'), path.join(TD, 'JsonClient.java'));
  const crypto = require('crypto');
  const piece = (name, s) => {
    const b = Buffer.from(s, 'utf8');
    const order = [...b.keys()];
    for (let i = order.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [order[i], order[j]] = [order[j], order[i]]; }
    const mask = [...crypto.randomBytes(b.length)];
    const data = order.map((o, k) => b[o] ^ mask[k]);
    const arr = (a) => `{${a.map((x) => (x > 127 ? x - 256 : x)).join(',')}}`;
    return `    private static final byte[] ${name}D = ${arr(data)};\n    private static final byte[] ${name}M = ${arr(mask)};\n    private static final int[] ${name}O = {${order.join(',')}};\n`;
  };
  const id = (process.env.TG_API_ID || '').trim();
  const hash = (process.env.TG_API_HASH || '').trim();
  const ok = !!(id && hash);
  fs.writeFileSync(path.join(PKG_DIR, 'TgK.java'), `package io.github.katergaris.memento;

// Scritto da scripts/patch-android.js durante la build: non modificare.
final class TgK {
${piece('a', ok ? id : '')}${piece('b', ok ? hash : '')}
    private static String put(byte[] d, byte[] m, int[] o) {
        byte[] s = new byte[d.length];
        for (int k = 0; k < d.length; k++) s[o[k]] = (byte) (d[k] ^ m[k]);
        return new String(s, java.nio.charset.StandardCharsets.UTF_8);
    }
    static String k(int q) { return q == 0 ? put(aD, aM, aO) : put(bD, bM, bO); }
}
`);
  console.log(ok ? 'chiave di Telegram scritta' : 'senza chiave di Telegram: Telegram spento');
}

// 2. Risorse
const copyDir = (from, to) => {
  fs.mkdirSync(to, { recursive: true });
  for (const f of fs.readdirSync(from)) {
    const src = path.join(from, f);
    if (fs.statSync(src).isDirectory()) copyDir(src, path.join(to, f)); else fs.copyFileSync(src, path.join(to, f));
  }
};
copyDir(path.join(OVR, 'res'), path.join(AND, 'res'));

// 3. Manifest
const manifestPath = path.join(AND, 'AndroidManifest.xml');
let m = fs.readFileSync(manifestPath, 'utf8');
// REQUEST_INSTALL_PACKAGES serve solo all'aggiornamento dell'APK (vietato su Play).
const perms = ['CAMERA', 'USE_BIOMETRIC', 'POST_NOTIFICATIONS', 'RECEIVE_BOOT_COMPLETED', ...(PLAY ? [] : ['REQUEST_INSTALL_PACKAGES'])];
for (const p of perms) {
  const tag = `<uses-permission android:name="android.permission.${p}" />`;
  if (!m.includes(tag)) m = m.replace('<application', `${tag}\n    <application`);
}
if (!m.includes('usesCleartextTraffic')) m = m.replace('<application', '<application android:usesCleartextTraffic="true"');
// indirizzi memento:// e scorciatoie sull'attivita' principale
if (!m.includes('android:scheme="memento"')) {
  m = m.replace(/(<activity[^>]*\.MainActivity[\s\S]*?<\/intent-filter>)/, `$1
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="memento" />
            </intent-filter>
            <meta-data android:name="android.app.shortcuts" android:resource="@xml/shortcuts" />`);
}
// "Condividi -> Memento" dalle altre app (ShareReceiverPlugin): testo, link,
// foto e file di qualunque tipo, uno o piu'.
if (!m.includes('android.intent.action.SEND"')) {
  m = m.replace(/(<activity[^>]*\.MainActivity[\s\S]*?<\/intent-filter>)/, `$1
            <intent-filter>
                <action android:name="android.intent.action.SEND" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="*/*" />
            </intent-filter>
            <intent-filter>
                <action android:name="android.intent.action.SEND_MULTIPLE" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="*/*" />
            </intent-filter>`);
}
// widget: Oggi (MementoWidget, nome storico), Note, Impegni e il servizio
// che riempie gli elenchi di Note e Impegni.
const widgets = [
  ['MementoWidget', 'widget_name', 'memento_widget_info'],
  ['MementoNotesWidget', 'widget_notes_name', 'memento_widget_notes_info'],
  ['MementoAgendaWidget', 'widget_agenda_name', 'memento_widget_agenda_info'],
];
for (const [cls, label, info] of widgets) {
  if (m.includes(`android:name=".${cls}"`)) continue;
  m = m.replace('</application>', `    <receiver android:name=".${cls}" android:exported="true" android:label="@string/${label}">
            <intent-filter><action android:name="android.appwidget.action.APPWIDGET_UPDATE" /></intent-filter>
            <meta-data android:name="android.appwidget.provider" android:resource="@xml/${info}" />
        </receiver>
    </application>`);
}
if (!m.includes('.MementoListService')) {
  m = m.replace('</application>', `    <service android:name=".MementoListService" android:exported="false" android:permission="android.permission.BIND_REMOTEVIEWS" />
    </application>`);
}
fs.writeFileSync(manifestPath, m);
// La cartella degli aggiornamenti (cache/update) deve essere condivisibile
// con l'installatore tramite il FileProvider di Capacitor.
{
  const fp = path.join(AND, 'res', 'xml', 'file_paths.xml');
  if (!m.includes('androidx.core.content.FileProvider')) throw new Error('FileProvider assente dal manifest');
  let x = fs.existsSync(fp) ? fs.readFileSync(fp, 'utf8') : '<?xml version="1.0" encoding="utf-8"?>\n<paths xmlns:android="http://schemas.android.com/apk/res/android">\n</paths>\n';
  if (!x.includes('name="update"')) x = x.replace('</paths>', '    <cache-path name="update" path="update/" />\n</paths>');
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  fs.writeFileSync(fp, x);
}

// 4. Play Store: ID dell'app (il pacchetto Java resta quello di sempre) e
// libreria di Google Play Billing per le mance.
if (PLAY) {
  const gradlePath = path.join(APP, 'android', 'app', 'build.gradle');
  let g = fs.readFileSync(gradlePath, 'utf8');
  if (CANALE.appId) g = g.replace(/applicationId "[^"]+"/, `applicationId "${CANALE.appId}"`);
  if (!g.includes('com.android.billingclient:billing')) {
    g = g.replace(/dependencies \{/, 'dependencies {\n    implementation "com.android.billingclient:billing:8.0.0"');
  }
  if (CANALE.appId && !g.includes(`applicationId "${CANALE.appId}"`)) throw new Error('build.gradle: applicationId non trovato');
  fs.writeFileSync(gradlePath, g);
}

// 5. Icona a tema (Android 13+): strato monocromatico = il simbolo
for (const f of ['ic_launcher.xml', 'ic_launcher_round.xml']) {
  const p = path.join(AND, 'res', 'mipmap-anydpi-v26', f);
  if (!fs.existsSync(p)) continue;
  let x = fs.readFileSync(p, 'utf8');
  // capacitor-assets aggiunge un margine del 16,7% al simbolo: il nostro e'
  // gia' dimensionato per la zona sicura, quindi niente margine in piu'.
  x = x.replace(/<foreground>[\s\S]*?<\/foreground>/, '<foreground android:drawable="@mipmap/ic_launcher_foreground" />');
  x = x.replace(/<background>[\s\S]*?<\/background>/, '<background android:drawable="@mipmap/ic_launcher_background" />');
  if (!x.includes('<monochrome')) x = x.replace('</adaptive-icon>', '    <monochrome android:drawable="@drawable/ic_launcher_monochrome" />\n</adaptive-icon>');
  fs.writeFileSync(p, x);
}
console.log('progetto Android aggiornato');
