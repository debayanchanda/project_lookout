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
import '../widgets/lookout_header.dart';
import '../widgets/liquid_glass.dart';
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
      maxOnDeviceTokens: widget.config.maxTokensForPlatform(
        defaultTargetPlatform,
      ),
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
      widget.repo
          .fetchHomeName(id)
          .then((name) {
            if (!mounted || name == null) return;
            setState(() => _homeNames[id] = name);
          })
          .catchError((_) {});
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
    final home =
        demo?.home ??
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

    final mq = MediaQuery.of(context);
    final showUrgentBar = openUrgent.isNotEmpty && _tabIndex != 0;
    // GlassScaffold floats the bars above full-bleed content, so each tab
    // receives the bar heights as MediaQuery padding and scrolls underneath.
    final topInset =
        mq.padding.top + LookoutGlassAppBar.height + (showUrgentBar ? 52 : 0);
    final keyboardOpen = mq.viewInsets.bottom > 0;
    final bottomInset = keyboardOpen ? 0.0 : mq.padding.bottom + 100;
    final compactToolbar = mq.size.width < 430 || mq.textScaler.scale(14) > 17;

    return GlassScaffold(
      background: const LookoutGlassBackground(),
      statusBarStyle: GlassStatusBarStyle.auto,
      topEdgeFade: true,
      topEdgeFadeExtent: 12,
      appBar: LookoutGlassAppBar(
        title: HomeTitleSwitcher(
          activeHomeId: home.id,
          activeHomeName: home.name,
          availableHomeIds: widget.isPreview
              ? const []
              : widget.availableHomeIds,
          homeNames: _homeNames,
          onSelectHome: widget.isPreview ? null : widget.onSelectHome,
        ),
        actions: [
          StatusPill(
            home: home,
            hubStatus: hubStatus,
            compact: compactToolbar,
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
            GlassIconButton(
              size: LookoutTheme.touchTarget,
              semanticLabel: 'Live cameras',
              onPressed: _openCameras,
              icon: const Icon(Icons.videocam_outlined),
            ),
          GlassIconButton(
            size: LookoutTheme.touchTarget,
            semanticLabel: 'Settings',
            onPressed: () => _openSettings(
              home: home,
              hubStatus: hubStatus,
              contacts: contacts,
            ),
            icon: const Icon(Icons.settings_outlined),
          ),
        ],
      ),
      bodyOverlays: [
        if (showUrgentBar)
          Positioned(
            top: mq.padding.top + LookoutGlassAppBar.height + 4,
            left: 0,
            right: 0,
            child: _UrgentBar(
              alert: openUrgent.first,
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
            ),
          ),
      ],
      bottomBar: keyboardOpen
          ? null
          : GlassTabBar.bottom(
              selectedIndex: _tabIndex,
              onTabSelected: (idx) => setState(() => _tabIndex = idx),
              // Neutral selection: native iOS tints only the selected glyph, and
              // never fills the lens with the brand colour.
              selectedIconColor: LookoutTheme.ink,
              selectedLabelColor: LookoutTheme.ink,
              selectedLabelStyle: const TextStyle(
                decoration: TextDecoration.none,
              ),
              unselectedIconColor: LookoutTheme.muted,
              unselectedLabelColor: LookoutTheme.muted,
              unselectedLabelStyle: const TextStyle(
                decoration: TextDecoration.none,
              ),
              tabs: [
                GlassTab(
                  icon: _TabIcon(
                    icon: Icons.today_outlined,
                    badge: openUrgent.length,
                  ),
                  activeIcon: _TabIcon(
                    icon: Icons.today_rounded,
                    badge: openUrgent.length,
                  ),
                  label: 'Today',
                ),
                const GlassTab(
                  icon: Icon(Icons.chat_bubble_outline_rounded),
                  activeIcon: Icon(Icons.chat_bubble_rounded),
                  label: 'Assistant',
                ),
                const GlassTab(
                  icon: Icon(Icons.fact_check_outlined),
                  activeIcon: Icon(Icons.fact_check_rounded),
                  label: 'Watching',
                ),
              ],
            ),
      body: Material(
        type: MaterialType.transparency,
        child: MediaQuery(
          data: mq.copyWith(
            padding: mq.padding.copyWith(top: topInset, bottom: bottomInset),
          ),
          child: Column(
            children: [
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
                      onConnectHomeTap: widget.isPreview
                          ? widget.onOpenAccount
                          : null,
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
                      onSaveSyncedRule: widget.isPreview
                          ? null
                          : (compiled, urgent, cooldownMin) async {
                              final nowMs =
                                  DateTime.now().millisecondsSinceEpoch;
                              await widget.repo.upsertRule(
                                homeId: widget.homeId,
                                rule: RuleDoc(
                                  id: 'rule-$nowMs',
                                  text: compiled.originalText,
                                  humanSummary: compiled.humanSummary,
                                  clauses: compiled.clauses,
                                  ambiguities: compiled.ambiguities,
                                  unsupported: compiled.unsupported,
                                  state: 'active',
                                  urgent: urgent,
                                  cooldownMin: cooldownMin,
                                  createdBy: widget.uid,
                                  updatedAtMs: nowMs,
                                  version: 1,
                                ),
                              );
                            },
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
                      onToggleSyncedRule: widget.isPreview
                          ? null
                          : (rule, active) => widget.repo.setRuleActive(
                                homeId: widget.homeId,
                                rule: rule,
                                active: active,
                              ),
                      onDeleteSyncedRule: widget.isPreview
                          ? null
                          : (rule) => widget.repo.deleteRule(
                                homeId: widget.homeId,
                                rule: rule,
                              ),
                      onPromoteDraftToHub: widget.isPreview
                          ? null
                          : (draft) async {
                              final nowMs =
                                  DateTime.now().millisecondsSinceEpoch;
                              await widget.repo.upsertRule(
                                homeId: widget.homeId,
                                rule: RuleDoc(
                                  id: 'rule-$nowMs',
                                  text: draft.compiled.originalText,
                                  humanSummary: draft.compiled.humanSummary,
                                  clauses: draft.compiled.clauses,
                                  ambiguities: draft.compiled.ambiguities,
                                  unsupported: draft.compiled.unsupported,
                                  state: draft.active ? 'active' : 'paused',
                                  urgent: draft.urgent,
                                  cooldownMin: draft.cooldownMin,
                                  createdBy: widget.uid,
                                  updatedAtMs: nowMs,
                                  version: 1,
                                ),
                              );
                            },
                      onEditZonesTap: () {
                        Navigator.of(context).push(
                          MaterialPageRoute(
                            builder: (_) => ZoneEditorScreen(
                              homeName: home.name,
                              initialZones: home.zones,
                              homeSettings: home.settings,
                              privacyUntil: home.privacyUntil,
                              homeStream: widget.isPreview
                                  ? null
                                  : widget.repo.watchHome(widget.homeId),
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
        ),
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
        final home =
            homeSnap.data ??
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

/// Tab glyph with an optional red count badge (native iOS tab-bar badge).
class _TabIcon extends StatelessWidget {
  const _TabIcon({required this.icon, this.badge = 0});

  final IconData icon;
  final int badge;

  @override
  Widget build(BuildContext context) {
    final glyph = Icon(icon);
    if (badge <= 0) return glyph;
    return Stack(
      clipBehavior: Clip.none,
      children: [
        glyph,
        Positioned(
          right: -8,
          top: -5,
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
            decoration: BoxDecoration(
              color: LookoutTheme.urgent,
              borderRadius: BorderRadius.circular(99),
            ),
            child: Text(
              '$badge',
              style: const TextStyle(
                color: Colors.white,
                fontSize: 10,
                fontWeight: FontWeight.w800,
                decoration: TextDecoration.none,
              ),
            ),
          ),
        ),
      ],
    );
  }
}

/// Compact urgent-alert banner shown under the glass app bar on non-Today tabs.
class _UrgentBar extends StatelessWidget {
  const _UrgentBar({required this.alert, required this.onTap});

  final AlertDoc alert;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 2, 16, 6),
      child: Material(
        color: LookoutTheme.urgent,
        borderRadius: BorderRadius.circular(14),
        child: InkWell(
          borderRadius: BorderRadius.circular(14),
          onTap: onTap,
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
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
                    '${alert.title} · Tap to inspect',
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
    );
  }
}
