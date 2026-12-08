package com.fmatsos.cortex;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // A plugin of the app itself: registered before the bridge is built (super.onCreate), as Capacitor asks for local plugins
        registerPlugin(ShareInPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
