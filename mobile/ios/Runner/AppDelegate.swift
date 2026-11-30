import FirebaseAppCheck
import FirebaseCore
import Flutter
import UIKit
import UserNotifications

@main
@objc class AppDelegate: FlutterAppDelegate, FlutterImplicitEngineDelegate {
  private var hybridAiBridge: HybridAIBridge?

  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    // Initialize App Check BEFORE FirebaseApp.configure() (CONTRACT & design.md §29).
    // Uses Debug provider for local/hackathon dev builds (embedded.mobileprovision present)
    // and App Attest for App Store release builds.
    #if DEBUG
    AppCheck.setAppCheckProviderFactory(AppCheckDebugProviderFactory())
    #else
    if Bundle.main.path(forResource: "embedded", ofType: "mobileprovision") != nil {
      AppCheck.setAppCheckProviderFactory(AppCheckDebugProviderFactory())
    } else {
      AppCheck.setAppCheckProviderFactory(AppAttestProviderFactory())
    }
    #endif

    if FirebaseApp.app() == nil {
      FirebaseApp.configure()
    }

    #if DEBUG
    if let app = FirebaseApp.app(),
       let debugProvider = AppCheckDebugProvider(app: app) {
      NSLog("LOOKOUT_APPCHECK_DEBUG_TOKEN: %@", debugProvider.localDebugToken())
    }
    #endif

    UNUserNotificationCenter.current().delegate = self
    application.registerForRemoteNotifications()

    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  func didInitializeImplicitFlutterEngine(_ engineBridge: FlutterImplicitEngineBridge) {
    GeneratedPluginRegistrant.register(with: engineBridge.pluginRegistry)
    hybridAiBridge = HybridAIBridge(messenger: engineBridge.applicationRegistrar.messenger())
  }
}

final class AppAttestProviderFactory: NSObject, AppCheckProviderFactory {
  func createProvider(with app: FirebaseApp) -> AppCheckProvider? {
    return AppAttestProvider(app: app)
  }
}
