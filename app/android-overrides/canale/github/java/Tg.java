package io.github.katergaris.memento;

import android.content.Context;
import android.os.Build;
import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;

import org.drinkless.tdlib.JsonClient;
import org.json.JSONObject;

import java.io.File;
import java.security.SecureRandom;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Telegram con l'account dell'utente, tramite TDLib (libreria ufficiale di Telegram, interfaccia JSON), come in Sintonia.
 * Solo nella versione GitHub: senza TDLib o senza chiave {@link #disponibile()} e' falso e tutto resta spento.
 * Un solo client; un filo legge risposte e aggiornamenti. L'app manda richieste TDLib qualsiasi con {@link #chiedi};
 * la risposta torna alla PluginCall giusta grazie a "@extra". Dati di TDLib (sessione compresa) in files/tg,
 * cifrati con una chiave casuale salvata nelle preferenze private dell'app.
 */
final class Tg {
    interface Ascolto { void evento(String tipo, JSObject dati); }

    private static Tg uno;
    static synchronized Tg di(Context c) { if (uno == null) uno = new Tg(c.getApplicationContext()); return uno; }

    private static Boolean ok;
    static String perche = "";

    /** TDLib e chiave presenti in questa build. */
    static synchronized boolean disponibile() {
        if (ok != null) return ok;
        String id = TgK.k(0);
        if (id == null || id.isEmpty()) { perche = "chiave"; return ok = false; }
        try { JsonClient.execute("{\"@type\":\"setLogVerbosityLevel\",\"new_verbosity_level\":1}"); }
        catch (Throwable t) { perche = "tdlib"; return ok = false; }
        return ok = true;
    }

    private final Context ctx;
    private volatile int client = 0;
    private Thread lettore;
    private final Map<String, PluginCall> attese = new ConcurrentHashMap<>();
    private final AtomicLong conta = new AtomicLong();
    volatile Ascolto ascolto;
    private volatile JSONObject stato;      // ultimo authorizationState
    private volatile String rete = "";      // ultimo connectionState

    private Tg(Context c) { ctx = c; }

    /** Avvia il client (se non c'e'): TDLib chiede i parametri e poi riprende la sessione salvata, se esiste. */
    synchronized void avvia() {
        if (client != 0 || !disponibile()) return;
        client = JsonClient.createClientId();
        if (lettore == null) { lettore = new Thread(this::leggi, "memento-tdlib"); lettore.setDaemon(true); lettore.start(); }
        JsonClient.send(client, "{\"@type\":\"getOption\",\"name\":\"version\"}");
    }

    JSObject statoJs() {
        JSObject r = new JSObject();
        r.put("disponibile", disponibile());
        r.put("perche", perche);
        r.put("avviato", client != 0);
        r.put("rete", rete);
        try { if (stato != null) r.put("stato", stato); } catch (Exception ignorata) { }
        return r;
    }

    /** Richiesta TDLib qualsiasi ({"@type": ...}); la risposta (anche {"@type":"error"}) risolve la chiamata. */
    void chiedi(PluginCall call, JSONObject q) {
        if (!disponibile()) { call.reject("non disponibile"); return; }
        avvia();
        String extra = "m" + conta.incrementAndGet();
        try { q.put("@extra", extra); } catch (Exception e) { call.reject("richiesta"); return; }
        attese.put(extra, call);
        JsonClient.send(client, q.toString());
    }

    private void leggi() {
        while (true) {
            String r;
            try { r = JsonClient.receive(30.0); } catch (Throwable t) { return; }
            if (r == null) continue;
            // dopo l'accesso TDLib manda migliaia di aggiornamenti (chat, messaggi, utenti): si leggono solo quelli utili
            if (!r.contains("\"@extra\"") && !r.startsWith("{\"@type\":\"updateAuthorizationState\"")
                    && !r.startsWith("{\"@type\":\"updateConnectionState\"")) continue;
            try { gestisci(new JSONObject(r)); } catch (Exception ignorata) { }
        }
    }

    private void gestisci(JSONObject o) throws Exception {
        String t = o.optString("@type");
        String extra = o.optString("@extra", "");
        if (!extra.isEmpty()) {
            PluginCall c = attese.remove(extra);
            if (c != null) { o.remove("@extra"); o.remove("@client_id"); JSObject r = new JSObject(); r.put("r", o); c.resolve(r); }
            return;
        }
        if (o.optInt("@client_id", client) != client) return; // client chiuso
        if ("updateAuthorizationState".equals(t)) {
            JSONObject a = o.getJSONObject("authorization_state");
            String s = a.optString("@type");
            if ("authorizationStateWaitTdlibParameters".equals(s)) { parametri(); return; }
            stato = a;
            if ("authorizationStateClosed".equals(s)) { synchronized (this) { client = 0; } }
            emetti("tgStato", statoJs());
        } else if ("updateConnectionState".equals(t)) {
            rete = o.getJSONObject("state").optString("@type");
            emetti("tgStato", statoJs());
        }
    }

    private void parametri() throws Exception {
        JSONObject p = new JSONObject();
        p.put("@type", "setTdlibParameters");
        p.put("use_test_dc", false);
        p.put("database_directory", new File(ctx.getFilesDir(), "tg").getAbsolutePath());
        p.put("files_directory", new File(ctx.getFilesDir(), "tg-file").getAbsolutePath());
        p.put("database_encryption_key", chiaveDb());
        p.put("use_file_database", true);
        p.put("use_chat_info_database", true);
        p.put("use_message_database", true);
        p.put("use_secret_chats", false);
        p.put("api_id", Integer.parseInt(TgK.k(0).trim()));
        p.put("api_hash", TgK.k(1));
        p.put("system_language_code", Locale.getDefault().getLanguage());
        p.put("device_model", (Build.MANUFACTURER + " " + Build.MODEL).trim());
        p.put("system_version", "Android " + Build.VERSION.RELEASE);
        String v = "1";
        try { v = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0).versionName; } catch (Exception ignorata) { }
        p.put("application_version", "Memento " + v);
        JsonClient.send(client, p.toString());
    }

    /** Chiave casuale del database di TDLib (base64), creata la prima volta. */
    private String chiaveDb() {
        android.content.SharedPreferences sp = ctx.getSharedPreferences("memento-tg", 0);
        String k = sp.getString("db", "");
        if (k.isEmpty()) {
            byte[] b = new byte[32]; new SecureRandom().nextBytes(b);
            k = Base64.encodeToString(b, Base64.NO_WRAP);
            sp.edit().putString("db", k).apply();
        }
        return k;
    }

    private void emetti(String tipo, JSObject d) { Ascolto a = ascolto; if (a != null) a.evento(tipo, d); }
}
