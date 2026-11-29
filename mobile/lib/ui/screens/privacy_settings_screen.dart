import 'package:flutter/material.dart';
import '../../ai/time_parse.dart';
import '../../config/constants.dart';
import '../../config/remote_config.dart';
import '../../demo/demo_home_data.dart';
import '../../models/home.dart';
import '../../models/timeline.dart';
import '../../services/firestore_repo.dart';
import '../../services/hybrid_ai_bridge.dart';
import '../../services/pairing_service.dart';
import '../theme.dart';
import '../widgets/family_contacts_card.dart';
import '../widgets/shared_widgets.dart';

class PrivacySettingsScreen extends StatefulWidget {
  const PrivacySettingsScreen({
    super.key,
    required this.home,
    required this.hubStatus,
    required this.rules,
    required this.contacts,
    required this.uid,
    required this.config,
    required this.repo,
    required this.bridge,
    required this.pairingService,
    required this.onSignOut,
    required this.onOpenSmokeTest,
    required this.onSwitchHome,
    this.demoController,
  });

  final HomeDoc home;
  final HubStatusDoc? hubStatus;
  final List<RuleDoc> rules;
  final List<ContactDoc> contacts;
  final String uid;
  final AppConfig config;
  final FirestoreRepo repo;
  final HybridAiPort bridge;
  final PairingService pairingService;
  final DemoHomeController? demoController;
  final VoidCallback onSignOut;
  final VoidCallback onOpenSmokeTest;
  final VoidCallback onSwitchHome;

  @override
  State<PrivacySettingsScreen> createState() => _PrivacySettingsScreenState();
}

class _PrivacySettingsScreenState extends State<PrivacySettingsScreen> {
  AiAvailability? _avail;
  bool _sendingPrivacy = false;

  @override
  void initState() {
    super.initState();
    widget.bridge.checkAvailability().then((a) {
      if (mounted) setState(() => _avail = a);
    });
  }

  Future<void> _sendPrivacy(int minutes) async {
    final demo = widget.demoController;
    if (demo != null) {
      demo.setPrivacyMinutes(minutes);
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            minutes == 0
                ? 'Privacy mode ended.'
                : 'Privacy mode active for $minutes min (video hidden, safety alerts on).',
          ),
        ),
      );
      return;
    }

    setState(() => _sendingPrivacy = true);
    try {
      await widget.repo.sendPrivacyCommand(
        homeId: widget.home.id,
        uid: widget.uid,
        minutes: minutes,
      );
      if (!mounted) return;
      final hubOnline = widget.hubStatus?.isOnline() ?? false;
      final msg = hubOnline
          ? (minutes == 0
              ? 'Sent request to end privacy mode.'
              : 'Requested $minutes min privacy mode.')
          : 'Pending: home computer is offline. It will apply when back online.';
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(msg)));
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Could not send privacy command: $e')),
      );
    } finally {
      if (mounted) setState(() => _sendingPrivacy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final now = DateTime.now();
    final privacyActive = widget.home.isPrivacyActive(now);
    final hubOnline = widget.hubStatus?.isOnline(now) ?? false;
    final isPreview = widget.demoController != null;

    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 112),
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
                  "You're exploring Mum's Flat preview with live on-device AI. Sign in with Google to pair with your home's camera Hub.",
                  style: TextStyle(
                    color: Colors.white.withValues(alpha: 0.82),
                    fontSize: 13.5,
                    height: 1.4,
                  ),
                ),
                const SizedBox(height: 14),
                FilledButton.icon(
                  onPressed: widget.onSwitchHome,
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

        // Privacy Mode Card
        Container(
          padding: const EdgeInsets.all(18),
          decoration: BoxDecoration(
            color: LookoutTheme.cardBg,
            borderRadius: BorderRadius.circular(20),
            border: Border.all(
              color: privacyActive ? LookoutTheme.info : LookoutTheme.border,
              width: privacyActive ? 1.5 : 1,
            ),
            boxShadow: LookoutTheme.softShadow,
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Container(
                    width: 36,
                    height: 36,
                    decoration: BoxDecoration(
                      color: privacyActive
                          ? LookoutTheme.infoBg
                          : LookoutTheme.okBg,
                      borderRadius: BorderRadius.circular(10),
                    ),
                    child: Icon(
                      privacyActive
                          ? Icons.visibility_off_rounded
                          : Icons.shield_outlined,
                      size: 20,
                      color:
                          privacyActive ? LookoutTheme.info : LookoutTheme.ok,
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Text(
                          'Privacy Mode',
                          style: TextStyle(
                            fontSize: 17,
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                        Text(
                          privacyActive
                              ? 'Active until ${formatHomeHhMm(widget.home.privacyUntil!.millisecondsSinceEpoch, widget.home.timezone)}'
                              : 'Pauses camera viewing; fall & help alerts stay on',
                          style: const TextStyle(
                            fontSize: 12.5,
                            color: LookoutTheme.muted,
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
              if (!hubOnline) ...[
                const SizedBox(height: 10),
                const Text(
                  'Pending: home computer is currently offline.',
                  style: TextStyle(
                    color: LookoutTheme.warning,
                    fontWeight: FontWeight.w600,
                    fontSize: 13,
                  ),
                ),
              ],
              const SizedBox(height: 14),
              Row(
                children: [
                  for (final m in const [15, 30, 60]) ...[
                    Expanded(
                      child: OutlinedButton(
                        onPressed:
                            _sendingPrivacy ? null : () => _sendPrivacy(m),
                        style: OutlinedButton.styleFrom(
                          minimumSize: const Size(0, 44),
                          padding: EdgeInsets.zero,
                        ),
                        child: Text('$m min'),
                      ),
                    ),
                    if (m != 60) const SizedBox(width: 8),
                  ],
                ],
              ),
              if (privacyActive) ...[
                const SizedBox(height: 10),
                SizedBox(
                  width: double.infinity,
                  child: FilledButton(
                    onPressed: _sendingPrivacy ? null : () => _sendPrivacy(0),
                    style: FilledButton.styleFrom(
                      minimumSize: const Size(0, 44),
                    ),
                    child: const Text('End Privacy Mode Now'),
                  ),
                ),
              ],
            ],
          ),
        ),

        const SizedBox(height: 14),

        // Family Contacts & Escalation Chain Card
        FamilyContactsCard(
          home: widget.home,
          contacts: widget.contacts,
          pairingService: widget.pairingService,
          demoController: widget.demoController,
        ),

        const SizedBox(height: 14),

        // Diagnostics Card
        Container(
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
              const Text(
                'Hybrid AI & Hub Diagnostics',
                style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800),
              ),
              const SizedBox(height: 12),
              _InfoRow(label: 'Home timezone', value: widget.home.timezone),
              _InfoRow(
                label: 'Hub status',
                value: widget.hubStatus?.effectiveState(now) ?? 'offline',
              ),
              _InfoRow(
                label: 'Hub camera / FPS',
                value: widget.hubStatus != null
                    ? '${widget.hubStatus!.camera} · ${widget.hubStatus!.fps.toStringAsFixed(0)} fps'
                    : 'unknown',
              ),
              _InfoRow(
                label: 'Phone on-device AI',
                value: _avail != null
                    ? '${_avail!.platform.toUpperCase()} · ${_avail!.onDeviceStatus}'
                    : 'checking...',
              ),
              _InfoRow(
                label: 'Cloud fallback model',
                value: widget.config.cloudFastModel,
              ),
              const SizedBox(height: 12),
              SizedBox(
                width: double.infinity,
                child: OutlinedButton.icon(
                  onPressed: widget.onOpenSmokeTest,
                  style: OutlinedButton.styleFrom(
                    minimumSize: const Size(0, 44),
                  ),
                  icon: const Icon(Icons.memory_rounded, size: 18),
                  label: const Text('Open Hybrid AI Smoke Test'),
                ),
              ),
            ],
          ),
        ),

        if (!isPreview) ...[
          const SizedBox(height: 14),
          Row(
            children: [
              Expanded(
                child: OutlinedButton(
                  onPressed: widget.onSwitchHome,
                  child: const Text('Switch Home'),
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: OutlinedButton(
                  onPressed: widget.onSignOut,
                  child: const Text('Sign Out'),
                ),
              ),
            ],
          ),
        ],

        const SizedBox(height: 14),
        Text(
          'Lookout v${AppConstants.appVersion} (min ${widget.config.minAppVersion})',
          textAlign: TextAlign.center,
          style: const TextStyle(fontSize: 12, color: LookoutTheme.muted),
        ),
        const SizedBox(height: 12),
        const DisclaimerFooter(),
      ],
    );
  }
}

class _InfoRow extends StatelessWidget {
  const _InfoRow({required this.label, required this.value});
  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Row(
        children: [
          Expanded(
            child: Text(label,
                style: const TextStyle(color: LookoutTheme.muted, fontSize: 14)),
          ),
          Text(
            value,
            style: const TextStyle(
              fontWeight: FontWeight.w700,
              fontSize: 14,
              color: LookoutTheme.ink,
            ),
          ),
        ],
      ),
    );
  }
}
