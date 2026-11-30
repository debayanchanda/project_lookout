import 'dart:ui';
import 'package:flutter/material.dart';
import '../../ai/time_parse.dart';
import '../../demo/demo_home_data.dart';
import '../../models/home.dart';
import '../../models/timeline.dart';
import '../../services/firestore_repo.dart';
import '../../services/hybrid_ai_bridge.dart';
import '../theme.dart';

/// Opens the Status & Privacy bottom sheet from the header StatusPill.
Future<void> showStatusPrivacySheet({
  required BuildContext context,
  required HomeDoc home,
  required HubStatusDoc? hubStatus,
  required String uid,
  required FirestoreRepo repo,
  required HybridAiPort bridge,
  DemoHomeController? demoController,
}) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: Colors.transparent,
    builder: (_) => ClipRRect(
      borderRadius: const BorderRadius.vertical(top: Radius.circular(28)),
      child: BackdropFilter(
        filter: ImageFilter.blur(sigmaX: 24, sigmaY: 24),
        child: DecoratedBox(
          decoration: BoxDecoration(
            color: LookoutTheme.surfaceBg.withValues(alpha: 0.86),
            borderRadius: const BorderRadius.vertical(top: Radius.circular(28)),
            border: Border(
              top: BorderSide(
                color: Colors.white.withValues(alpha: 0.8),
                width: 1.2,
              ),
            ),
          ),
          child: _StatusPrivacySheet(
            home: home,
            hubStatus: hubStatus,
            uid: uid,
            repo: repo,
            bridge: bridge,
            demoController: demoController,
          ),
        ),
      ),
    ),
  );
}

class _StatusPrivacySheet extends StatefulWidget {
  const _StatusPrivacySheet({
    required this.home,
    required this.hubStatus,
    required this.uid,
    required this.repo,
    required this.bridge,
    this.demoController,
  });

  final HomeDoc home;
  final HubStatusDoc? hubStatus;
  final String uid;
  final FirestoreRepo repo;
  final HybridAiPort bridge;
  final DemoHomeController? demoController;

  @override
  State<_StatusPrivacySheet> createState() => _StatusPrivacySheetState();
}

class _StatusPrivacySheetState extends State<_StatusPrivacySheet> {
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
      if (!mounted) return;
      Navigator.of(context).pop();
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
      Navigator.of(context).pop();
      final msg = hubOnline
          ? (minutes == 0
                ? 'Sent request to end privacy mode.'
                : 'Requested $minutes min privacy mode.')
          : 'Pending: home computer is offline. It will apply when back online.';
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(msg)));
    } catch (e) {
      if (!mounted) return;
      setState(() => _sendingPrivacy = false);
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Could not send privacy command: $e')),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final demo = widget.demoController;
    final home = demo?.home ?? widget.home;
    final hubStatus = demo?.hubStatus ?? widget.hubStatus;
    final now = DateTime.now();
    final privacyActive = home.isPrivacyActive(now);
    final hubOnline = hubStatus?.isOnline(now) ?? false;

    return SafeArea(
      top: false,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(20, 12, 20, 24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Center(
              child: Container(
                width: 40,
                height: 4,
                decoration: BoxDecoration(
                  color: LookoutTheme.border,
                  borderRadius: BorderRadius.circular(99),
                ),
              ),
            ),
            const SizedBox(height: 16),
            const Text(
              'Home Status & Privacy',
              style: TextStyle(
                fontSize: 20,
                fontWeight: FontWeight.w800,
                letterSpacing: -0.3,
              ),
            ),
            const SizedBox(height: 14),

            // Privacy Mode Controls
            Container(
              padding: const EdgeInsets.all(16),
              decoration: BoxDecoration(
                color: LookoutTheme.cardBg,
                borderRadius: BorderRadius.circular(20),
                border: Border.all(
                  color: privacyActive
                      ? LookoutTheme.info
                      : LookoutTheme.border,
                  width: privacyActive ? 1.5 : 1,
                ),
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
                          color: privacyActive
                              ? LookoutTheme.info
                              : LookoutTheme.ok,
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
                                fontSize: 16,
                                fontWeight: FontWeight.w800,
                              ),
                            ),
                            Text(
                              privacyActive
                                  ? 'Active until ${formatHomeHhMm(home.privacyUntil!.millisecondsSinceEpoch, home.timezone)}'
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
                      'Home computer is currently offline — privacy request will queue until it reconnects.',
                      style: TextStyle(
                        color: LookoutTheme.warning,
                        fontWeight: FontWeight.w600,
                        fontSize: 12.5,
                      ),
                    ),
                  ],
                  const SizedBox(height: 14),
                  Row(
                    children: [
                      for (final m in const [15, 30, 60]) ...[
                        Expanded(
                          child: OutlinedButton(
                            onPressed: _sendingPrivacy
                                ? null
                                : () => _sendPrivacy(m),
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
                        onPressed: _sendingPrivacy
                            ? null
                            : () => _sendPrivacy(0),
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

            const SizedBox(height: 12),

            // Home Hub & Phone AI Health
            Container(
              padding: const EdgeInsets.all(16),
              decoration: BoxDecoration(
                color: LookoutTheme.cardBg,
                borderRadius: BorderRadius.circular(20),
                border: Border.all(color: LookoutTheme.border),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text(
                    'System Health',
                    style: TextStyle(fontSize: 15, fontWeight: FontWeight.w800),
                  ),
                  const SizedBox(height: 10),
                  _HealthRow(
                    label: 'Home Hub',
                    value: hubStatus?.effectiveState(now) ?? 'offline',
                  ),
                  _HealthRow(
                    label: 'Camera & pose rate',
                    value: hubStatus != null
                        ? '${hubStatus.camera} · ${hubStatus.fps.toStringAsFixed(0)} fps'
                        : 'Not connected',
                  ),
                  _HealthRow(label: 'Home timezone', value: home.timezone),
                  _HealthRow(
                    label: 'Phone on-device AI',
                    value: _avail != null
                        ? '${_avail!.platform.toUpperCase()} · ${_avail!.onDeviceStatus}'
                        : 'Checking...',
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _HealthRow extends StatelessWidget {
  const _HealthRow({required this.label, required this.value});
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
