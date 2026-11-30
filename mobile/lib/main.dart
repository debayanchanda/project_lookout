import 'package:firebase_app_check/firebase_app_check.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:liquid_glass_widgets/liquid_glass_widgets.dart';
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
import 'ui/widgets/shared_widgets.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  ensureTimeZonesInitialized();

  await Firebase.initializeApp();

  // App Check must be activated BEFORE Firestore, Storage, Functions, or AI Logic.
  // On iOS, AppDelegate.swift already configures AppCheckProviderFactory before
  // FirebaseApp.configure() (Debug provider for dev-signed builds with
  // embedded.mobileprovision, App Attest for App Store builds); calling
  // activate() here in release mode would overwrite it with App Attest.
  if (defaultTargetPlatform != TargetPlatform.iOS) {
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
  }

  final config = await AppConfig.load();
  final localRulesStore = LocalRulesStore();
  await localRulesStore.load();

  // Preload the Liquid Glass fragment shaders so the first frame doesn't jank.
  await LiquidGlassWidgets.initialize();

  runApp(
    LiquidGlassWidgets.wrap(
      // MaterialApp: honour the app's ThemeData brightness for glass.
      brightnessResolver: Theme.maybeBrightnessOf,
      child: LookoutApp(config: config, localRulesStore: localRulesStore),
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

  ({String uid, String homeId})? _selectedHome;
  bool _selectedHomeConfirmed = false;
  late final Stream<User?> _authStream = _authService.authStateChanges;
  String? _watchedUid;
  Stream<UserDoc?>? _userStream;

  Stream<UserDoc?> _userStreamFor(String uid) {
    if (_watchedUid != uid || _userStream == null) {
      _watchedUid = uid;
      _userStream = _repo.watchUser(uid);
    }
    return _userStream!;
  }

  @override
  void dispose() {
    _demoController.dispose();
    _telemetry.dispose();
    super.dispose();
  }

  void _openSmokeTest(BuildContext navCtx) {
    Navigator.of(navCtx).push(
      MaterialPageRoute<void>(
        builder: (_) => SmokeTestScreen(bridge: _bridge, config: widget.config),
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

  Future<void> _openAccountConnect(
    BuildContext navCtx,
    User? currentUser,
  ) async {
    if (currentUser == null) {
      final signedIn = await Navigator.of(navCtx).push<bool>(
        MaterialPageRoute<bool>(
          builder: (routeCtx) => SignInScreen(
            authService: _authService,
            onOpenSmokeTest: () => _openSmokeTest(routeCtx),
            onOpenRulesPreview: () => _openRulesPreview(routeCtx),
          ),
        ),
      );
      if (signedIn != true || !navCtx.mounted) return;
      currentUser = _authService.currentUser;
      if (currentUser == null) return;

      try {
        final profile = await _repo
            .watchUser(currentUser.uid)
            .timeout(const Duration(seconds: 10))
            .first;
        if (profile != null && profile.homes.isNotEmpty) return;
      } catch (error) {
        debugPrint('Could not check home membership after sign-in: $error');
        return;
      }
      if (!navCtx.mounted || _authService.currentUser?.uid != currentUser.uid) {
        return;
      }
    }

    final uid = currentUser.uid;
    await Navigator.of(navCtx).push(
      MaterialPageRoute<void>(
        builder: (routeCtx) {
          return JoinHomeScreen(
            uid: uid,
            pairingService: _pairingService,
            authService: _authService,
            onJoinedHome: (id) {
              setState(() {
                _selectedHomeConfirmed = false;
                _selectedHome = (uid: uid, homeId: id);
              });
              Navigator.of(routeCtx).pop();
            },
            onOpenSmokeTest: () => _openSmokeTest(routeCtx),
          );
        },
      ),
    );
  }

  Widget _homeSyncStatus(Object? error) {
    final code = error is FirebaseException ? error.code : null;
    return Scaffold(
      appBar: AppBar(
        title: const Text('Your homes'),
        actions: [
          TextButton(
            onPressed: () async {
              await _pushService.cleanupOnSignOut();
              await _authService.signOut();
            },
            child: const Text('Sign out'),
          ),
        ],
      ),
      body: Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(24),
          child: Column(
            children: [
              if (error == null) ...[
                const CircularProgressIndicator(),
                const SizedBox(height: 16),
                const Text('Syncing your homes…'),
              ] else ...[
                EmptyStateCard(
                  icon: Icons.cloud_off_outlined,
                  title: 'Couldn’t sync your homes',
                  subtitle: code == 'permission-denied'
                      ? 'Firebase denied access to your home list. Check this build’s App Check registration and retry.'
                      : 'Check your connection and try again.',
                ),
                const SizedBox(height: 12),
                FilledButton(
                  onPressed: () => setState(() => _userStream = null),
                  child: const Text('Retry'),
                ),
              ],
            ],
          ),
        ),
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
            stream: _authStream,
            builder: (context, authSnap) {
              final user = authSnap.data;

              if (user == null) {
                _selectedHome = null;
                _selectedHomeConfirmed = false;
                _watchedUid = null;
                _userStream = null;
              }

              if (user != null) {
                final userStream = _userStreamFor(user.uid);
                return StreamBuilder<UserDoc?>(
                  key: ObjectKey(userStream),
                  stream: userStream,
                  builder: (context, userDocSnap) {
                    if (userDocSnap.hasError ||
                        userDocSnap.connectionState ==
                            ConnectionState.waiting) {
                      return _homeSyncStatus(userDocSnap.error);
                    }
                    final homes = userDocSnap.data?.homes ?? const <String>[];
                    final selected = _selectedHome;
                    String? activeHomeId;
                    if (selected != null && selected.uid == user.uid) {
                      if (homes.contains(selected.homeId)) {
                        _selectedHomeConfirmed = true;
                        activeHomeId = selected.homeId;
                      } else if (userDocSnap.hasData &&
                          _selectedHomeConfirmed) {
                        // Previously confirmed home was deleted or membership revoked.
                        _selectedHome = null;
                        _selectedHomeConfirmed = false;
                        activeHomeId = homes.isNotEmpty ? homes.last : null;
                      } else {
                        // Just joined/entered via JoinHomeScreen; allow while user doc syncs.
                        activeHomeId = selected.homeId;
                      }
                    } else {
                      // Default to the most recently added/created home.
                      activeHomeId = homes.isNotEmpty ? homes.last : null;
                    }
                    final name =
                        (userDocSnap.data?.displayName ??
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
                        userEmail: user.email,
                        availableHomeIds: homes,
                        onSelectHome: (id) {
                          setState(() {
                            _selectedHomeConfirmed = homes.contains(id);
                            _selectedHome = (uid: user.uid, homeId: id);
                          });
                        },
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
                      userEmail: user.email,
                      availableHomeIds: homes,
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
