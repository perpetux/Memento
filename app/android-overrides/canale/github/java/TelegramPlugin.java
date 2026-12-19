package io.github.katergaris.memento;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.io.ByteArrayOutputStream;
import java.io.FileInputStream;
import java.io.InputStream;

/**
 * Ponte tra l'app e Telegram (Tg.java). Solo nella versione GitHub.
 * I file che passano di qui sono gia' cifrati dall'app (copia, voci condivise, elementi mandati):
 * TDLib manda e riceve solo buste illeggibili per Telegram.
 */
@CapacitorPlugin(name = "MementoTelegram")
public class TelegramPlugin extends Plugin {

    @Override
    public void load() {
        Tg.di(getContext()).ascolto = (tipo, o) -> notifyListeners(tipo, o);
    }

    /** Stato: disponibile in questa build, client avviato, ultimo stato d'accesso. "avvia" = avvia il client. */
    @PluginMethod
    public void stato(PluginCall call) {
        Tg t = Tg.di(getContext());
        if (call.getBoolean("avvia", false) && Tg.disponibile()) t.avvia();
        call.resolve(t.statoJs());
    }

    /** Richiesta TDLib qualsiasi: {q: {"@type": ...}} -> {r: risposta}. */
    @PluginMethod
    public void chiedi(PluginCall call) {
        JSObject q = call.getObject("q", null);
        if (q == null) { call.reject("richiesta vuota"); return; }
        Tg.di(getContext()).chiedi(call, q);
    }

    /** Testo in un file nuovo da mandare (una cartella per file, le vecchie di piu' di 6 ore si tolgono). */
    @PluginMethod
    public void scriviFile(PluginCall call) {
        String nome = new File(call.getString("nome", "memento.json")).getName();
        try {
            File base = new File(getContext().getCacheDir(), "tg-invio");
            File[] vecchie = base.listFiles();
            long ora = System.currentTimeMillis();
            if (vecchie != null) for (File v : vecchie) if (ora - v.lastModified() > 6 * 3600_000L) cancella(v);
            File dir = new File(base, ora + "-" + (int) (Math.random() * 1e6));
            if (!dir.mkdirs() && !dir.isDirectory()) throw new Exception("cartella non creata");
            File f = new File(dir, nome);
            try (FileOutputStream o = new FileOutputStream(f)) { o.write(call.getString("testo", "").getBytes(StandardCharsets.UTF_8)); }
            JSObject r = new JSObject();
            r.put("path", f.getAbsolutePath());
            call.resolve(r);
        } catch (Exception e) { call.reject(e.getMessage()); }
    }

    /**
     * Testo di un file di TDLib. Solo dalle cartelle di Telegram dell'app: i file scaricati (files/tg-file) e, per i
     * messaggi mandati da questo telefono, l'originale che TDLib ricorda (cache/tg-invio). File sparito = "mancante".
     */
    @PluginMethod
    public void leggiFile(PluginCall call) {
        try {
            File f = new File(call.getString("path", "")).getCanonicalFile();
            File[] basi = { new File(getContext().getFilesDir(), "tg-file").getCanonicalFile(), new File(getContext().getCacheDir(), "tg-invio").getCanonicalFile() };
            boolean ok = false;
            for (File b : basi) if (f.getPath().startsWith(b.getPath() + File.separator)) ok = true;
            if (!ok) throw new Exception("percorso non valido");
            if (!f.isFile()) { call.reject("mancante"); return; }
            JSObject r = new JSObject();
            ByteArrayOutputStream b = new ByteArrayOutputStream();
            try (InputStream in = new FileInputStream(f)) { byte[] buf = new byte[65536]; int n; while ((n = in.read(buf)) > 0) b.write(buf, 0, n); }
            r.put("testo", new String(b.toByteArray(), StandardCharsets.UTF_8));
            call.resolve(r);
        } catch (Exception e) { call.reject(e.getMessage()); }
    }

    private static void cancella(File f) {
        File[] dentro = f.listFiles();
        if (dentro != null) for (File x : dentro) cancella(x);
        f.delete();
    }
}
