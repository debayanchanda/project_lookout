import 'dart:ui';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import '../../ai/ai_telemetry.dart';
import '../../ai/ask_router.dart';
import '../../ai/day_summary.dart';
import '../../config/remote_config.dart';
import '../../demo/demo_home_data.dart';
import '../../models/alert.dart';
import '../../models/home.dart';
import '../../models/timeline.dart';
import '../../rules/local_rules_store.dart';
import '../../rules/rule_compiler.dart';
import '../../services/auth_service.dart';
import '../../services/firestore_repo.dart';
import '../../services/hybrid_ai_bridge.dart';
import '../../services/pairing_service.dart';
import '../../services/push_service.dart';
import '../../services/storage_service.dart';
import '../screens/alert_detail_screen.dart';
import '../screens/alerts_screen.dart';
import '../screens/assistant_screen.dart';
import '../screens/cameras_screen.dart';
import '../screens/rules_screen.dart';
import '../screens/settings_screen.dart';
import '../screens/zone_editor_screen.dart';
import '../theme.dart';
import '../widgets/home_title_switcher.dart';
import '../widgets/shared_widgets.dart';
import '../widgets/status_privacy_sheet.dart';

class HomeShell extends StatefulWidget {
  const HomeShell({
    super.key,
    required this.homeId,
    required this.uid,
    required this.displayName,
    required this.config,
    required this.repo,
    required this.storage,
    required this.bridge,
    required this.telemetry,
    required this.localRulesStore,
    required this.pairingService,
    required this.pushService,
    required this.authService,
    required this.onOpenSmokeTest,
    required this.onOpenAccount,
    this.userEmail,
    this.availableHomeIds = const [],
    this.onSelectHome,
    this.demoController,
  });

  final String homeId;
  final String uid;
  final String displayName;
  final String? userEmail;
  final List<String> availableHomeIds;
  final ValueChanged<String>? onSelectHome;
  final AppConfig config;
  final FirestoreRepo repo;
  final AlertStorageService storage;
  final HybridAiPort bridge;
  final AiTelemetryStore telemetry;
  final LocalRulesStore localRulesStore;
  final PairingService pairingService;
  final PushService pushService;
  final AuthService authService;
  final VoidCallback onOpenSmokeTest;
  final VoidCallback onOpenAccount;

  /// When non-null, runs in instant interactive Preview Mode ("Mum's Flat")
  /// while still using REAL native on-device + cloud AI inference.
  final DemoHomeController? demoController;

  bool get isPreview => demoController != null;

  @override
  State<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<HomeShell> {
  int _tabIndex = 0;
  String? _highlightedTime;
  MaterialPageRoute<void>? _cameraRoute;
  final ValueNotifier<AssistantMode> _assistantMode =
      ValueNotifier<AssistantMode>(AssistantMode.ask);

  late final AskRouter _askRouter;
  late final RuleCompiler _ruleCompiler;
  late final DaySummariser _daySummariser;

  // Cached Firestore streams (P0-4: never recreated inside build()).
  Stream<HomeDoc?>? _homeStream;
  Stream<HubStatusDoc?>? _hubStatusStream;
  Stream<List<AlertDoc>>? _alertsStream;
  Stream<List<NoteDoc>>? _notesStream;
  Stream<List<RollupDoc>>? _rollupsStream;
  Stream<List<RuleDoc>>? _rulesStream;
  Stream<List<ContactDoc>>? _contactsStream;
  final Map<String, String> _homeNames = <String, String>{};

  @override
  void initState() {
    super.initState();
    _ruleCompiler = RuleCompiler(
      bridge: widget.bridge,
      cloudModel: widget.config.cloudFastModel,
    );
    _daySummariser = DaySummariser(
      bridge: widget.bridge,
      cloudModel: widget.config.cloudFastModel,
    );
    _askRouter = AskRouter(
      bridge: widget.bridge,
      cloudModel: widget.config.cloudFastModel,
      maxOnDeviceTokens:
          widget.config.maxTokensForPlatform(defaultTargetPlatform),
      hubTimeoutSec: widget.config.askHubTimeoutSec,
      sendHubAsk: widget.isPreview
          ? null
          : ({
              required question,
              required rangeStartMs,
              required rangeEndMs,
              required timeout,
            }) {
              return widget.repo.sendAskCommand(
                homeId: widget.homeId,
                uid: widget.uid,
                question: question,
                rangeStartMs: rangeStartMs,
                rangeEndMs: rangeEndMs,
                timeout: timeout,
              );
            },
    );

    _initStreams();
    _loadHomeNames();

    if (!widget.isPreview) {
      widget.pushService.initForHome(
        homeId: widget.homeId,
        uid: widget.uid,
        onAlertTap: _openAlertById,
      );
    }
  }

  @override
  void didUpdateWidget(covariant HomeShell oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.homeId != widget.homeId ||
        oldWidget.demoController != widget.demoController) {
      _closeCameras();
      _initStreams();
    }
    if (!listEquals(oldWidget.availableHomeIds, widget.availableHomeIds) ||
        oldWidget.demoController != widget.demoController) {
      _loadHomeNames();
    }
  }

  void _loadHomeNames() {
    if (widget.isPreview || widget.availableHomeIds.length <= 1) return;
    for (final id in widget.availableHomeIds) {
      if (id == widget.homeId || _homeNames.containsKey(id)) continue;
      widget.repo.fetchHomeName(id).then((name) {
        if (!mounted || name == null) return;
        setState(() => _homeNames[id] = name);
      }).catchError((_) {});
    }
  }

  void _initStreams() {
    if (widget.isPreview) {
      _homeStream = null;
      _hubStatusStream = null;
      _alertsStream = null;
      _notesStream = null;
      _rollupsStream = null;
      _rulesStream = null;
      _contactsStream = null;
      return;
    }
    _homeStream = widget.repo.watchHome(widget.homeId);
    _hubStatusStream = widget.repo.watchHubStatus(widget.homeId);
    _alertsStream = widget.repo.watchAlerts(widget.homeId);
    _notesStream = widget.repo.watchNotes(widget.homeId);
    _rollupsStream = widget.repo.watchRollups(widget.homeId);
    _rulesStream = widget.repo.watchRules(widget.homeId);
    _contactsStream = widget.repo.watchContacts(widget.homeId);
  }

  @override
  void dispose() {
    _closeCameras();
    _assistantMode.dispose();
    super.dispose();
  }

  void _openCameras() {
    if (_cameraRoute != null) return;
    final homeId = widget.homeId;
    final repo = widget.repo;
    final route = MaterialPageRoute<void>(
      builder: (_) => CamerasScreen(
        home: repo.watchHome(homeId),
        cameras: repo.watchHomeCameras(homeId),
        cameraHealth: repo.watchCameraHealth(homeId),
        remoteAccess: repo.watchRemoteCameraAccess(homeId),
        openRemote: (cameraId) => repo.openRemoteCameraView(homeId, cameraId),
      ),
    );
    _cameraRoute = route;
    Navigator.of(context).push(route).whenComplete(() {
      if (_cameraRoute == route) _cameraRoute = null;
    });
  }

  void _closeCameras() {
    final route = _cameraRoute;
    _cameraRoute = null;
    if (route == null) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (route.isActive) route.navigator?.removeRoute(route);
    });
  }

  void _openAlertById(String alertId) {
    if (!mounted) return;
    final demo = widget.demoController;
    final home = demo?.home ??
        HomeDoc(
          id: widget.homeId,
          name: 'Home',
          timezone: 'Asia/Kolkata',
          ownerUid: '',
          demo: false,
          settings: const HomeSettings(),
        );
    Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => AlertDetailScreen(
          home: home,
          alertId: alertId,
          initialAlert: demo?.alertById(alertId),
          uid: widget.uid,
          displayName: widget.displayName,
          repo: widget.repo,
          storage: widget.storage,
          demoController: demo,
        ),
      ),
    );
  }

  Future<void> _signOut() async {
    if (widget.isPreview) {
      widget.onOpenAccount();
      return;
    }
    await widget.pushService.cleanupOnSignOut();
    await widget.authService.signOut();
  }

  void _openSettings({
    required HomeDoc home,
    required HubStatusDoc? hubStatus,
    required List<ContactDoc> contacts,
  }) {
    Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => SettingsScreen(
          home: home,
          hubStatus: hubStatus,
          contacts: contacts,
          config: widget.config,
          bridge: widget.bridge,
          telemetry: widget.telemetry,
          pairingService: widget.pairingService,
          userDisplayName: widget.displayName,
          userEmail: widget.userEmail,
          pushService: widget.pushService,
          demoController: widget.demoController,
          onSignOut: _signOut,
          onOpenSmokeTest: widget.onOpenSmokeTest,
          onSwitchHome: widget.onOpenAccount,
        ),
      ),
    );
  }

  Widget _buildScaffold({
    required HomeDoc home,
    required HubStatusDoc? hubStatus,
    required List<AlertDoc> alerts,
    required List<NoteDoc> notes,
    required List<RollupDoc> rollups,
    required List<RuleDoc> rules,
    required List<ContactDoc> contacts,
  }) {
    final openUrgent = alerts.where((a) => a.isOpen && a.isUrgent).toList();

    return Scaffold(
      extendBody: true,
      appBar: AppBar(
        titleSpacing: 18,
        title: HomeTitleSwitcher(
          activeHomeId: home.id,
          activeHomeName: home.name,
          availableHomeIds:
              widget.isPreview ? const [] : widget.availableHomeIds,
          homeNames: _homeNames,
          onSelectHome: widget.isPreview ? null : widget.onSelectHome,
        ),
        actions: [
          StatusPill(
            home: home,
            hubStatus: hubStatus,
            onTap: () => showStatusPrivacySheet(
              context: context,
              home: home,
              hubStatus: hubStatus,
              uid: widget.uid,
              repo: widget.repo,
              bridge: widget.bridge,
              demoController: widget.demoController,
            ),
          ),
          if (!widget.isPreview)
            IconButton(
              tooltip: 'Live cameras',
              onPressed: _openCameras,
              icon: const Icon(Icons.videocam_outlined),
            ),
          const SizedBox(width: 4),
          IconButton(
            tooltip: 'Settings',
            onPressed: () => _openSettings(
              home: home,
              hubStatus: hubStatus,
              contacts: contacts,
            ),
            icon: const Icon(Icons.settings_outlined),
          ),
          const SizedBox(width: 6),
        ],
      ),
      body: Column(
        children: [
          // Show compact urgent bar ONLY when viewing Assistant or Watching tabs
          // (Today tab promotes the open urgent alert directly into its Hero card).
          if (openUrgent.isNotEmpty && _tabIndex != 0)
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 2, 16, 6),
              child: Material(
                color: LookoutTheme.urgent,
                borderRadius: BorderRadius.circular(14),
                child: InkWell(
                  borderRadius: BorderRadius.circular(14),
                  onTap: () {
                    Navigator.of(context).push(
                      MaterialPageRoute<void>(
                        builder: (_) => AlertDetailScreen(
                          home: home,
                          alertId: openUrgent.first.id,
                          initialAlert: openUrgent.first,
                          uid: widget.uid,
                          displayName: widget.displayName,
                          repo: widget.repo,
                          storage: widget.storage,
                          demoController: widget.demoController,
                        ),
                      ),
                    );
                  },
                  child: Padding(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 14,
                      vertical: 10,
                    ),
                    child: Row(
                      children: [
                        const Icon(
                          Icons.notification_important_rounded,
                          color: Colors.white,
                          size: 18,
                        ),
                        const SizedBox(width: 10),
                        Expanded(
                          child: Text(
                            '${openUrgent.first.title} · Tap to inspect',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              color: Colors.white,
                              fontWeight: FontWeight.w700,
                              fontSize: 13.5,
                            ),
                          ),
                        ),
                        const Icon(
                          Icons.arrow_forward_ios_rounded,
                          color: Colors.white,
                          size: 14,
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
          Expanded(
            child: IndexedStack(
              index: _tabIndex,
              children: [
                AlertsScreen(
                  home: home,
                  hubStatus: hubStatus,
                  alerts: alerts,
                  notes: notes,
                  rollups: rollups,
                  daySummariser: _daySummariser,
                  uid: widget.uid,
                  displayName: widget.displayName,
                  repo: widget.repo,
                  storage: widget.storage,
                  demoController: widget.demoController,
                  highlightedTime: _highlightedTime,
                  onAskTap: () {
                    _assistantMode.value = AssistantMode.ask;
                    setState(() => _tabIndex = 1);
                  },
                  onConnectHomeTap:
                      widget.isPreview ? widget.onOpenAccount : null,
                ),
                AssistantScreen(
                  home: home,
                  hubStatus: hubStatus,
                  notes: notes,
                  rollups: rollups,
                  askRouter: _askRouter,
                  ruleCompiler: _ruleCompiler,
                  localRulesStore: widget.localRulesStore,
                  modeNotifier: _assistantMode,
                  onJumpToTime: (t) {
                    setState(() {
                      _highlightedTime = t;
                      _tabIndex = 0;
                    });
                  },
                  onOpenWatching: () => setState(() => _tabIndex = 2),
                ),
                RulesScreen(
                  compiler: _ruleCompiler,
                  localRulesStore: widget.localRulesStore,
                  home: home,
                  syncedRules: rules,
                  onCreateRuleTap: () {
                    _assistantMode.value = AssistantMode.rule;
                    setState(() => _tabIndex = 1);
                  },
                  onEditZonesTap: () {
                    Navigator.of(context).push(
                      MaterialPageRoute(
                        builder: (_) => ZoneEditorScreen(
                          homeName: home.name,
                          initialZones: home.zones,
                          cameras: widget.isPreview
                              ? null
                              : widget.repo.watchHomeCameras(widget.homeId),
                          bridge: widget.bridge,
                          cloudModel: widget.config.cloudFastModel,
                          canSaveToHome: !widget.isPreview,
                          onSaveZones: (zones, cameraId) async {
                            if (widget.isPreview) return;
                            await widget.repo.updateZones(
                              homeId: widget.homeId,
                              zones: zones,
                              cameraId: cameraId,
                            );
                          },
                        ),
                      ),
                    );
                  },
                ),
              ],
            ),
          ),
        ],
      ),
      bottomNavigationBar: _FloatingFrostedNavBar(
        currentIndex: _tabIndex,
        urgentCount: openUrgent.length,
        onTap: (idx) => setState(() => _tabIndex = idx),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final demo = widget.demoController;
    if (demo != null) {
      return ListenableBuilder(
        listenable: demo,
        builder: (context, _) => _buildScaffold(
          home: demo.home,
          hubStatus: demo.hubStatus,
          alerts: demo.alerts,
          notes: demo.notes,
          rollups: demo.rollups,
          rules: demo.rules,
          contacts: demo.contacts,
        ),
      );
    }

    return StreamBuilder<HomeDoc?>(
      stream: _homeStream,
      builder: (context, homeSnap) {
        final home = homeSnap.data ??
            HomeDoc(
              id: widget.homeId,
              name: 'Lookout Home',
              timezone: 'Asia/Kolkata',
              ownerUid: '',
              demo: false,
              settings: const HomeSettings(),
            );
        return StreamBuilder<HubStatusDoc?>(
          stream: _hubStatusStream,
          builder: (context, statusSnap) {
            return StreamBuilder<List<AlertDoc>>(
              stream: _alertsStream,
              builder: (context, alertSnap) {
                return StreamBuilder<List<NoteDoc>>(
                  stream: _notesStream,
                  builder: (context, noteSnap) {
                    return StreamBuilder<List<RollupDoc>>(
                      stream: _rollupsStream,
                      builder: (context, rollupSnap) {
                        return StreamBuilder<List<RuleDoc>>(
                          stream: _rulesStream,
                          builder: (context, ruleSnap) {
                            return StreamBuilder<List<ContactDoc>>(
                              stream: _contactsStream,
                              builder: (context, contactSnap) {
                                return _buildScaffold(
                                  home: home,
                                  hubStatus: statusSnap.data,
                                  alerts: alertSnap.data ?? const <AlertDoc>[],
                                  notes: noteSnap.data ?? const <NoteDoc>[],
                                  rollups:
                                      rollupSnap.data ?? const <RollupDoc>[],
                                  rules: ruleSnap.data ?? const <RuleDoc>[],
                                  contacts:
                                      contactSnap.data ?? const <ContactDoc>[],
                                );
                              },
                            );
                          },
                        );
                      },
                    );
                  },
                );
              },
            );
          },
        );
      },
    );
  }
}

class _FloatingFrostedNavBar extends StatelessWidget {
  const _FloatingFrostedNavBar({
    required this.currentIndex,
    required this.urgentCount,
    required this.onTap,
  });

  final int currentIndex;
  final int urgentCount;
  final void Function(int index) onTap;

  @override
  Widget build(BuildContext context) {
    final bottomInset = MediaQuery.of(context).padding.bottom;
    const items = [
      (Icons.today_outlined, Icons.today_rounded, 'Today'),
      (Icons.auto_awesome_outlined, Icons.auto_awesome_rounded, 'Assistant'),
      (Icons.shield_outlined, Icons.shield_rounded, 'Watching'),
    ];

    return Padding(
      padding: EdgeInsets.fromLTRB(
        20,
        0,
        20,
        bottomInset > 0 ? bottomInset : 14,
      ),
      child: Container(
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(28),
          boxShadow: LookoutTheme.dockShadow,
        ),
        child: ClipRRect(
          borderRadius: BorderRadius.circular(28),
          child: BackdropFilter(
            filter: ImageFilter.blur(sigmaX: 18, sigmaY: 18),
            child: Container(
              height: 64,
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
              decoration: BoxDecoration(
                color: Colors.white.withValues(alpha: 0.92),
                borderRadius: BorderRadius.circular(28),
                border: Border.all(
                  color: LookoutTheme.border.withValues(alpha: 0.9),
                ),
              ),
              child: Row(
                children: List.generate(items.length, (i) {
                  final selected = i == currentIndex;
                  final (iconOff, iconOn, label) = items[i];
                  return Expanded(
                    child: GestureDetector(
                      behavior: HitTestBehavior.opaque,
                      onTap: () => onTap(i),
                      child: AnimatedContainer(
                        duration: const Duration(milliseconds: 220),
                        curve: Curves.easeOutCubic,
                        decoration: BoxDecoration(
                          color: selected
                              ? LookoutTheme.primaryDark
                              : Colors.transparent,
                          borderRadius: BorderRadius.circular(22),
                        ),
                        child: Column(
                          mainAxisAlignment: MainAxisAlignment.center,
                          children: [
                            Stack(
                              clipBehavior: Clip.none,
                              children: [
                                Icon(
                                  selected ? iconOn : iconOff,
                                  size: 21,
                                  color: selected
                                      ? Colors.white
                                      : LookoutTheme.muted,
                                ),
                                if (i == 0 && urgentCount > 0)
                                  Positioned(
                                    right: -7,
                                    top: -4,
                                    child: Container(
                                      padding: const EdgeInsets.symmetric(
                                        horizontal: 5,
                                        vertical: 1,
                                      ),
                                      decoration: BoxDecoration(
                                        color: LookoutTheme.urgent,
                                        borderRadius: BorderRadius.circular(99),
                                      ),
                                      child: Text(
                                        '$urgentCount',
                                        style: const TextStyle(
                                          color: Colors.white,
                                          fontSize: 10,
                                          fontWeight: FontWeight.w800,
                                        ),
                                      ),
                                    ),
                                  ),
                              ],
                            ),
                            const SizedBox(height: 2),
                            Text(
                              label,
                              style: TextStyle(
                                fontSize: 11.5,
                                fontWeight: selected
                                    ? FontWeight.w700
                                    : FontWeight.w600,
                                color: selected
                                    ? Colors.white
                                    : LookoutTheme.muted,
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                  );
                }),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
