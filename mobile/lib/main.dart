import 'package:firebase_app_check/firebase_app_check.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'ai/ai_telemetry.dart';
import 'ai/time_parse.dart';
import 'config/constants.dart';
import 'config/remote_config.dart';
import 'demo/demo_home_data.dart';
import 'models/home.dart';
import 'rules/local_rules_store.dart';
import 'rules/rule_compiler.dart';
import 'services/auth_service.dart';
import 'services/firestore_repo.dart';
import 'services/hybrid_ai_bridge.dart';
import 'services/pairing_service.dart';
import 'services/push_service.dart';
import 'services/storage_service.dart';
import 'ui/screens/join_home_screen.dart';
import 'ui/screens/rules_screen.dart';
import 'ui/screens/sign_in_screen.dart';
import 'ui/screens/smoke_test_screen.dart';
import 'ui/shell/app_shell.dart';
import 'ui/theme.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  ensureTimeZonesInitialized();

  await Firebase.initializeApp();

  // App Check must be activated BEFORE Firestore, Storage, Functions, or AI Logic.
  try {
    await FirebaseAppCheck.instance.activate(
      providerAndroid: kReleaseMode
          ? const AndroidPlayIntegrityProvider()
          : const AndroidDebugProvider(),
      providerApple: kReleaseMode
          ? const AppleAppAttestWithDeviceCheckFallbackProvider()
          : const AppleDebugProvider(),
    );
  } catch (e) {
    debugPrint('AppCheck activate note: $e');
  }

  final config = await AppConfig.load();
  final localRulesStore = LocalRulesStore();
  await localRulesStore.load();

  runApp(
    LookoutApp(
      config: config,
      localRulesStore: localRulesStore,
    ),
  );
}

class LookoutApp extends StatefulWidget {
  const LookoutApp({
    super.key,
    required this.config,
    required this.localRulesStore,
  });

  final AppConfig config;
  final LocalRulesStore localRulesStore;

  @override
  State<LookoutApp> createState() => _LookoutAppState();
}

class _LookoutAppState extends State<LookoutApp> {
  final _authService = AuthService();
  final _pairingService = PairingService();
  final _repo = FirestoreRepo();
  final _storage = AlertStorageService();
  final _telemetry = AiTelemetryStore();
  late final _bridge = MethodChannelHybridAiBridge(telemetry: _telemetry);
  final _demoController = DemoHomeController();
  late final PushService _pushService = PushService(repo: _repo);

  String? _selectedHomeId;

  @override
  void dispose() {
    _demoController.dispose();
    _telemetry.dispose();
    super.dispose();
  }

  void _openSmokeTest(BuildContext navCtx) {
    Navigator.of(navCtx).push(
      MaterialPageRoute<void>(
        builder: (_) => SmokeTestScreen(
          bridge: _bridge,
          config: widget.config,
        ),
      ),
    );
  }

  void _openRulesPreview(BuildContext navCtx) {
    Navigator.of(navCtx).push(
      MaterialPageRoute<void>(
        builder: (_) => RulesScreen(
          compiler: RuleCompiler(
            bridge: _bridge,
            cloudModel: widget.config.cloudFastModel,
          ),
          localRulesStore: widget.localRulesStore,
          standalonePreview: true,
        ),
      ),
    );
  }

  void _openAccountConnect(BuildContext navCtx, User? currentUser) {
    Navigator.of(navCtx).push(
      MaterialPageRoute<void>(
        builder: (routeCtx) {
          if (currentUser == null) {
            return SignInScreen(
              authService: _authService,
              onOpenSmokeTest: () => _openSmokeTest(routeCtx),
              onOpenRulesPreview: () => _openRulesPreview(routeCtx),
            );
          }
          return JoinHomeScreen(
            uid: currentUser.uid,
            pairingService: _pairingService,
            authService: _authService,
            onJoinedHome: (id) {
              setState(() => _selectedHomeId = id);
              Navigator.of(routeCtx).pop();
            },
            onOpenSmokeTest: () => _openSmokeTest(routeCtx),
          );
        },
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: AppConstants.appName,
      theme: LookoutTheme.build(),
      debugShowCheckedModeBanner: false,
      home: Builder(
        builder: (navCtx) {
          return StreamBuilder<User?>(
            stream: _authService.authStateChanges,
            builder: (context, authSnap) {
              final user = authSnap.data;

              // Signed in -> check for real provisioned homes; fall back to
              // interactive Preview Shell so user always gets the full 3-tab app.
              if (user != null) {
                return StreamBuilder<UserDoc?>(
                  stream: _repo.watchUser(user.uid),
                  builder: (context, userDocSnap) {
                    final homes = userDocSnap.data?.homes ?? const <String>[];
                    final activeHomeId = _selectedHomeId ??
                        (homes.isNotEmpty ? homes.first : null);
                    final name = (userDocSnap.data?.displayName ??
                            user.displayName ??
                            user.email ??
                            'Caregiver')
                        .trim();

                    if (activeHomeId != null) {
                      return HomeShell(
                        key: ValueKey('live_$activeHomeId'),
                        homeId: activeHomeId,
                        uid: user.uid,
                        displayName: name.isEmpty ? 'Caregiver' : name,
                        config: widget.config,
                        repo: _repo,
                        storage: _storage,
                        bridge: _bridge,
                        telemetry: _telemetry,
                        localRulesStore: widget.localRulesStore,
                        pairingService: _pairingService,
                        pushService: _pushService,
                        authService: _authService,
                        onOpenSmokeTest: () => _openSmokeTest(navCtx),
                        onOpenAccount: () => _openAccountConnect(navCtx, user),
                      );
                    }

                    return HomeShell(
                      key: const ValueKey('preview_signed_in'),
                      homeId: _demoController.home.id,
                      uid: user.uid,
                      displayName: name.isEmpty ? 'You' : name,
                      config: widget.config,
                      repo: _repo,
                      storage: _storage,
                      bridge: _bridge,
                      telemetry: _telemetry,
                      localRulesStore: widget.localRulesStore,
                      pairingService: _pairingService,
                      pushService: _pushService,
                      authService: _authService,
                      demoController: _demoController,
                      onOpenSmokeTest: () => _openSmokeTest(navCtx),
                      onOpenAccount: () => _openAccountConnect(navCtx, user),
                    );
                  },
                );
              }

              // Not signed in yet -> launch straight into the 3-tab interactive
              // Preview Shell ("Mum's Flat") with real on-device AI.
              return HomeShell(
                key: const ValueKey('preview_guest'),
                homeId: _demoController.home.id,
                uid: 'preview_caregiver',
                displayName: 'You',
                config: widget.config,
                repo: _repo,
                storage: _storage,
                bridge: _bridge,
                telemetry: _telemetry,
                localRulesStore: widget.localRulesStore,
                pairingService: _pairingService,
                pushService: _pushService,
                authService: _authService,
                demoController: _demoController,
                onOpenSmokeTest: () => _openSmokeTest(navCtx),
                onOpenAccount: () => _openAccountConnect(navCtx, null),
              );
            },
          );
        },
      ),
    );
  }
}
