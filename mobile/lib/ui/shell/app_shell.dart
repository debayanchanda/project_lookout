import 'dart:ui';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import '../../ai/ask_router.dart';
import '../../ai/day_summary.dart';
import '../../config/remote_config.dart';
import '../../demo/demo_home_data.dart';
import '../../models/alert.dart';
import '../../models/home.dart';
import '../../models/timeline.dart';
import '../../rules/rule_compiler.dart';
import '../../services/auth_service.dart';
import '../../services/firestore_repo.dart';
import '../../services/hybrid_ai_bridge.dart';
import '../../services/pairing_service.dart';
import '../../services/push_service.dart';
import '../../services/storage_service.dart';
import '../screens/alert_detail_screen.dart';
import '../screens/alerts_screen.dart';
import '../screens/ask_timeline_screen.dart';
import '../screens/privacy_settings_screen.dart';
import '../screens/rules_screen.dart';
import '../theme.dart';
import '../widgets/daily_brief_sheet.dart';
import '../widgets/shared_widgets.dart';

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
    required this.pairingService,
    required this.pushService,
    required this.authService,
    required this.onOpenSmokeTest,
    required this.onOpenAccount,
    this.demoController,
  });

  final String homeId;
  final String uid;
  final String displayName;
  final AppConfig config;
  final FirestoreRepo repo;
  final AlertStorageService storage;
  final HybridAiPort bridge;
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
  late final AskRouter _askRouter;
  late final RuleCompiler _ruleCompiler;
  late final DaySummariser _daySummariser;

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

    if (!widget.isPreview) {
      widget.pushService.initForHome(
        homeId: widget.homeId,
        uid: widget.uid,
        onAlertTap: _openAlertById,
      );
    }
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
    void openBrief() => showDailyBriefSheet(
          context: context,
          home: home,
          notes: notes,
          rollups: rollups,
          alerts: alerts,
          summariser: _daySummariser,
        );

    return Scaffold(
      extendBody: true,
      appBar: AppBar(
        titleSpacing: 20,
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(home.name),
                if (widget.isPreview) ...[
                  const SizedBox(width: 8),
                  GestureDetector(
                    onTap: widget.onOpenAccount,
                    child: Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 8,
                        vertical: 3,
                      ),
                      decoration: BoxDecoration(
                        color: LookoutTheme.subtleFill,
                        borderRadius: BorderRadius.circular(999),
                        border: Border.all(color: LookoutTheme.border),
                      ),
                      child: const Text(
                        'Preview',
                        style: TextStyle(
                          fontSize: 11,
                          fontWeight: FontWeight.w700,
                          color: LookoutTheme.muted,
                        ),
                      ),
                    ),
                  ),
                ],
              ],
            ),
          ],
        ),
        actions: [
          Padding(
            padding: const EdgeInsets.only(right: 16),
            child: StatusPill(home: home, hubStatus: hubStatus),
          ),
        ],
      ),
      body: Column(
        children: [
          if (openUrgent.isNotEmpty)
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
              child: Material(
                color: LookoutTheme.urgent,
                borderRadius: BorderRadius.circular(16),
                child: InkWell(
                  borderRadius: BorderRadius.circular(16),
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
                      vertical: 12,
                    ),
                    child: Row(
                      children: [
                        Container(
                          width: 32,
                          height: 32,
                          decoration: BoxDecoration(
                            color: Colors.white.withValues(alpha: 0.18),
                            borderRadius: BorderRadius.circular(10),
                          ),
                          child: const Icon(
                            Icons.notification_important_rounded,
                            color: Colors.white,
                            size: 18,
                          ),
                        ),
                        const SizedBox(width: 12),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                openUrgent.first.title,
                                style: const TextStyle(
                                  color: Colors.white,
                                  fontWeight: FontWeight.w700,
                                  fontSize: 14,
                                ),
                              ),
                              Text(
                                'Tap to inspect trace & acknowledge',
                                style: TextStyle(
                                  color: Colors.white.withValues(alpha: 0.85),
                                  fontSize: 12,
                                ),
                              ),
                            ],
                          ),
                        ),
                        const Icon(
                          Icons.arrow_forward_ios_rounded,
                          color: Colors.white,
                          size: 15,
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
                  latestNote: notes.isNotEmpty ? notes.first : null,
                  uid: widget.uid,
                  displayName: widget.displayName,
                  repo: widget.repo,
                  storage: widget.storage,
                  demoController: widget.demoController,
                  onAskTap: () => setState(() => _tabIndex = 1),
                  onDailyBriefTap: openBrief,
                  onConnectHomeTap:
                      widget.isPreview ? widget.onOpenAccount : null,
                ),
                AskTimelineScreen(
                  home: home,
                  hubStatus: hubStatus,
                  notes: notes,
                  rollups: rollups,
                  askRouter: _askRouter,
                  onDailyBriefTap: openBrief,
                ),
                RulesScreen(
                  compiler: _ruleCompiler,
                  home: home,
                  syncedRules: rules,
                ),
                PrivacySettingsScreen(
                  home: home,
                  hubStatus: hubStatus,
                  rules: rules,
                  contacts: contacts,
                  uid: widget.uid,
                  config: widget.config,
                  repo: widget.repo,
                  bridge: widget.bridge,
                  pairingService: widget.pairingService,
                  demoController: widget.demoController,
                  onSignOut: _signOut,
                  onOpenSmokeTest: widget.onOpenSmokeTest,
                  onSwitchHome: widget.onOpenAccount,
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
      stream: widget.repo.watchHome(widget.homeId),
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
          stream: widget.repo.watchHubStatus(widget.homeId),
          builder: (context, statusSnap) {
            return StreamBuilder<List<AlertDoc>>(
              stream: widget.repo.watchAlerts(widget.homeId),
              builder: (context, alertSnap) {
                return StreamBuilder<List<NoteDoc>>(
                  stream: widget.repo.watchNotes(widget.homeId),
                  builder: (context, noteSnap) {
                    return StreamBuilder<List<RollupDoc>>(
                      stream: widget.repo.watchRollups(widget.homeId),
                      builder: (context, rollupSnap) {
                        return StreamBuilder<List<RuleDoc>>(
                          stream: widget.repo.watchRules(widget.homeId),
                          builder: (context, ruleSnap) {
                            return StreamBuilder<List<ContactDoc>>(
                              stream: widget.repo.watchContacts(widget.homeId),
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
      (Icons.notifications_none_rounded, Icons.notifications_rounded, 'Alerts'),
      (Icons.auto_awesome_outlined, Icons.auto_awesome_rounded, 'Ask'),
      (Icons.tune_rounded, Icons.tune_rounded, 'Rules'),
      (Icons.shield_outlined, Icons.shield_rounded, 'Privacy'),
    ];

    return Padding(
      padding: EdgeInsets.fromLTRB(16, 0, 16, bottomInset > 0 ? bottomInset : 14),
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
              height: 66,
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 7),
              decoration: BoxDecoration(
                color: Colors.white.withValues(alpha: 0.90),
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
                                    right: -6,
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
                                fontSize: 11,
                                fontWeight:
                                    selected ? FontWeight.w700 : FontWeight.w600,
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
