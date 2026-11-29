package com.lookout.family

import android.os.Bundle
import com.google.firebase.FirebaseApp
import com.google.firebase.appcheck.FirebaseAppCheck
import com.google.firebase.appcheck.playintegrity.PlayIntegrityAppCheckProviderFactory
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine

class MainActivity : FlutterActivity() {
    private var hybridAiBridge: HybridAIBridge? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        // Initialize Firebase and App Check before any Firebase SDK calls.
        if (FirebaseApp.getApps(this).isEmpty()) {
            FirebaseApp.initializeApp(this)
        }
        installAppCheck()
        LookoutMessagingService.ensureChannels(this)
        super.onCreate(savedInstanceState)
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        hybridAiBridge = HybridAIBridge(this).also { bridge ->
            bridge.register(flutterEngine.dartExecutor.binaryMessenger)
        }
    }

    override fun onDestroy() {
        hybridAiBridge?.dispose()
        super.onDestroy()
    }

    private fun installAppCheck() {
        val appCheck = FirebaseAppCheck.getInstance()
        val debugFactoryClass = runCatching {
            Class.forName("com.google.firebase.appcheck.debug.DebugAppCheckProviderFactory")
        }.getOrNull()

        val isDebuggable = (applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0
        if (isDebuggable && debugFactoryClass != null) {
            val getInstance = debugFactoryClass.getMethod("getInstance")
            val factory = getInstance.invoke(null) as com.google.firebase.appcheck.AppCheckProviderFactory
            appCheck.installAppCheckProviderFactory(factory)
        } else {
            appCheck.installAppCheckProviderFactory(PlayIntegrityAppCheckProviderFactory.getInstance())
        }
    }
}
