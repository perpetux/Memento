package io.github.katergaris.memento;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

// Attivita' principale della versione GitHub (branch main): aggiornamento
// dell'APK dalle Release, niente accesso Google. Lo script patch-android.js
// la copia sopra quella generata da "npx cap add android".
public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Plugin dell'app (non da npm): vanno registrati prima di super.onCreate.
        registerPlugin(ApkUpdaterPlugin.class);
        registerPlugin(MementoDevicePlugin.class);
        registerPlugin(ShareReceiverPlugin.class);
        registerPlugin(TelegramPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
