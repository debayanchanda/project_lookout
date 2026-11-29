import 'package:flutter/material.dart';
import '../../ai/ai_telemetry.dart';
import '../../ai/time_parse.dart';
import '../../config/constants.dart';
import '../../config/remote_config.dart';
import '../../demo/demo_home_data.dart';
import '../../models/home.dart';
import '../../models/timeline.dart';
import '../../services/hybrid_ai_bridge.dart';
import '../../services/pairing_service.dart';
import '../theme.dart';
import '../widgets/family_contacts_card.dart';
import '../widgets/shared_widgets.dart';

/// Pushed Settings screen opened from the AppBar gear button:
/// Account / Connect Home, Family & Escalation Chain, "How Lookout Uses AI"
/// live transparency telemetry, and Developer Smoke Test.
class SettingsScreen extends StatefulWidget {
  const SettingsScreen({
    super.key,
    required this.home,
    required this.hubStatus,
    required this.contacts,
    required this.config,
    required this.bridge,
    required this.telemetry,
    required this.pairingService,
    required this.onSignOut,
    required this.onOpenSmokeTest,
    required this.onSwitchHome,
    this.demoController,
  });

  final HomeDoc home;
  final HubStatusDoc? hubStatus;
  final List<ContactDoc> contacts;
  final AppConfig config;
  final HybridAiPort bridge;
  final AiTelemetryStore telemetry;
  final PairingService pairingService;
  final DemoHomeController? demoController;
  final VoidCallback onSignOut;
  final VoidCallback onOpenSmokeTest;
  final VoidCallback onSwitchHome;

  @override
  State<SettingsScreen> createState() => _SettingsScreenState();
}

class _SettingsScreenState extends State<SettingsScreen> {
  AiAvailability? _avail;

  @override
  void initState() {
    super.initState();
    widget.bridge.checkAvailability().then((a) {
      if (mounted) setState(() => _avail = a);
    });
  }

  @override
  Widget build(BuildContext context) {
    final isPreview = widget.demoController != null;

    return Scaffold(
      appBar: AppBar(title: const Text('Settings')),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 36),
        children: [
          if (isPreview) ...[
            Container(
              padding: const EdgeInsets.all(18),
              decoration: BoxDecoration(
                gradient: const LinearGradient(
                  colors: [LookoutTheme.primaryDark, LookoutTheme.primaryDeep],
                  begin: Alignment.topLeft,
                  end: Alignment.bottomRight,
                ),
                borderRadius: BorderRadius.circular(20),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text(
                    'Connect a real Home Hub',
                    style: TextStyle(
                      color: Colors.white,
                      fontSize: 17,
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    "You're viewing sample data for Mum's Flat while running real on-device AI on this phone. Sign in with Google to pair your home's camera Hub.",
                    style: TextStyle(
                      color: Colors.white.withValues(alpha: 0.84),
                      fontSize: 13.5,
                      height: 1.4,
                    ),
                  ),
                  const SizedBox(height: 14),
                  FilledButton.icon(
                    onPressed: () {
                      Navigator.of(context).pop();
                      widget.onSwitchHome();
                    },
                    style: FilledButton.styleFrom(
                      backgroundColor: Colors.white,
                      foregroundColor: LookoutTheme.primaryDark,
                      minimumSize: const Size(double.infinity, 46),
                    ),
                    icon: const Icon(Icons.login_rounded, size: 18),
                    label: const Text('Sign in & Pair Real Home'),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 14),
          ],

          // Family Contacts & Escalation Chain
          FamilyContactsCard(
            home: widget.home,
            contacts: widget.contacts,
            pairingService: widget.pairingService,
            demoController: widget.demoController,
          ),

          const SizedBox(height: 14),

          // "How Lookout Uses AI" Live Transparency Card
          ListenableBuilder(
            listenable: widget.telemetry,
            builder: (context, _) {
              final recent = widget.telemetry.recent;
              return Container(
                padding: const EdgeInsets.all(18),
                decoration: BoxDecoration(
                  color: LookoutTheme.cardBg,
                  borderRadius: BorderRadius.circular(20),
                  border: Border.all(color: LookoutTheme.border),
                  boxShadow: LookoutTheme.softShadow,
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Container(
                          width: 34,
                          height: 34,
                          decoration: BoxDecoration(
                            color: LookoutTheme.okBg,
                            borderRadius: BorderRadius.circular(10),
                          ),
                          child: const Icon(
                            Icons.memory_rounded,
                            size: 18,
                            color: LookoutTheme.ok,
                          ),
                        ),
                        const SizedBox(width: 10),
                        const Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                'How Lookout Uses AI',
                                style: TextStyle(
                                  fontSize: 16,
                                  fontWeight: FontWeight.w800,
                                ),
                              ),
                              Text(
                                'Live Firebase AI Logic routing on this phone',
                                style: TextStyle(
                                  fontSize: 12,
                                  color: LookoutTheme.muted,
                                ),
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 14),
                    Row(
                      children: [
                        _MetricTile(
                          value: '${widget.telemetry.onDeviceCalls}',
                          label: 'On-device',
                          color: LookoutTheme.ok,
                        ),
                        const SizedBox(width: 8),
                        _MetricTile(
                          value: '${widget.telemetry.cloudCalls}',
                          label: 'Cloud',
                          color: LookoutTheme.info,
                        ),
                        const SizedBox(width: 8),
                        const _MetricTile(
                          value: '0 B',
                          label: 'Video sent',
                          color: LookoutTheme.primaryDark,
                        ),
                      ],
                    ),
                    const SizedBox(height: 14),
                    _SettingsInfoRow(
                      label: 'Phone AI runtime',
                      value: _avail != null
                          ? '${_avail!.platform.toUpperCase()} · ${_avail!.onDeviceStatus}'
                          : 'Checking...',
                    ),
                    _SettingsInfoRow(
                      label: 'Cloud fallback model',
                      value: widget.config.cloudFastModel,
                    ),
                    const SizedBox(height: 6),
                    const Text(
                      'Questions, daily briefs, and alert rules run on-device first via Firebase AI Logic and only fall back to Gemini in the cloud when needed — never uploading raw video.',
                      style: TextStyle(
                        fontSize: 12.5,
                        color: LookoutTheme.muted,
                        height: 1.4,
                      ),
                    ),
                    if (recent.isNotEmpty) ...[
                      const SizedBox(height: 12),
                      const Divider(height: 1),
                      const SizedBox(height: 10),
                      const Text(
                        'Recent AI calls this session',
                        style: TextStyle(
                          fontSize: 12.5,
                          fontWeight: FontWeight.w700,
                          color: LookoutTheme.muted,
                        ),
                      ),
                      const SizedBox(height: 8),
                      for (final entry in recent.take(6))
                        Padding(
                          padding: const EdgeInsets.only(bottom: 8),
                          child: Row(
                            children: [
                              Expanded(
                                child: Text(
                                  '${formatHomeHhMm(entry.at.millisecondsSinceEpoch, widget.home.timezone)} · ${entry.task.replaceAll("_", " ")}',
                                  style: const TextStyle(
                                    fontSize: 13,
                                    fontWeight: FontWeight.w600,
                                    fontFeatures: [
                                      FontFeature.tabularFigures()
                                    ],
                                  ),
                                ),
                              ),
                              RouteBadge(
                                source: entry.source,
                                labelOverride: entry.source == 'on_device'
                                    ? 'On-device'
                                    : (entry.source == 'in_cloud'
                                        ? 'Cloud'
                                        : 'Blocked'),
                                latencyMs: entry.latencyMs,
                              ),
                            ],
                          ),
                        ),
                    ],
                  ],
                ),
              );
            },
          ),

          const SizedBox(height: 14),

          // Developer & Account Section
          Container(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(
              color: LookoutTheme.cardBg,
              borderRadius: BorderRadius.circular(20),
              border: Border.all(color: LookoutTheme.border),
              boxShadow: LookoutTheme.softShadow,
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text(
                  'Developer & Diagnostics',
                  style: TextStyle(fontSize: 15.5, fontWeight: FontWeight.w800),
                ),
                const SizedBox(height: 10),
                SizedBox(
                  width: double.infinity,
                  child: OutlinedButton.icon(
                    onPressed: widget.onOpenSmokeTest,
                    style: OutlinedButton.styleFrom(
                      minimumSize: const Size(0, 44),
                    ),
                    icon: const Icon(Icons.science_outlined, size: 18),
                    label: const Text('Open Hybrid AI Smoke Test'),
                  ),
                ),
                if (!isPreview) ...[
                  const SizedBox(height: 10),
                  Row(
                    children: [
                      Expanded(
                        child: OutlinedButton(
                          onPressed: () {
                            Navigator.of(context).pop();
                            widget.onSwitchHome();
                          },
                          child: const Text('Switch Home'),
                        ),
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        child: OutlinedButton(
                          onPressed: () {
                            Navigator.of(context).pop();
                            widget.onSignOut();
                          },
                          child: const Text('Sign Out'),
                        ),
                      ),
                    ],
                  ),
                ],
              ],
            ),
          ),

          const SizedBox(height: 14),
          Text(
            'Lookout v${AppConstants.appVersion} (min ${widget.config.minAppVersion})',
            textAlign: TextAlign.center,
            style: const TextStyle(fontSize: 12, color: LookoutTheme.muted),
          ),
          const SizedBox(height: 12),
          const DisclaimerFooter(),
        ],
      ),
    );
  }
}

class _MetricTile extends StatelessWidget {
  const _MetricTile({
    required this.value,
    required this.label,
    required this.color,
  });

  final String value;
  final String label;
  final Color color;

  @override
  Widget build(BuildContext context) {
    return Expanded(
      child: Container(
        padding: const EdgeInsets.symmetric(vertical: 12, horizontal: 8),
        decoration: BoxDecoration(
          color: LookoutTheme.surfaceBg,
          borderRadius: BorderRadius.circular(14),
          border: Border.all(color: LookoutTheme.border),
        ),
        child: Column(
          children: [
            Text(
              value,
              style: TextStyle(
                fontSize: 19,
                fontWeight: FontWeight.w800,
                color: color,
                fontFeatures: const [FontFeature.tabularFigures()],
              ),
            ),
            const SizedBox(height: 2),
            Text(
              label,
              style: const TextStyle(
                fontSize: 11.5,
                fontWeight: FontWeight.w600,
                color: LookoutTheme.muted,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _SettingsInfoRow extends StatelessWidget {
  const _SettingsInfoRow({required this.label, required this.value});
  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 7),
      child: Row(
        children: [
          Expanded(
            child: Text(
              label,
              style: const TextStyle(color: LookoutTheme.muted, fontSize: 13.5),
            ),
          ),
          Text(
            value,
            style: const TextStyle(
              fontWeight: FontWeight.w700,
              fontSize: 13.5,
              color: LookoutTheme.ink,
            ),
          ),
        ],
      ),
    );
  }
}
