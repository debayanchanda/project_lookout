import 'package:flutter/material.dart';
import '../../ai/time_parse.dart';
import '../../config/constants.dart';
import '../../demo/demo_home_data.dart';
import '../../models/alert.dart';
import '../../models/home.dart';
import '../../models/timeline.dart';
import '../../services/firestore_repo.dart';
import '../../services/storage_service.dart';
import '../theme.dart';
import '../widgets/shared_widgets.dart';
import 'alert_detail_screen.dart';

class AlertsScreen extends StatelessWidget {
  const AlertsScreen({
    super.key,
    required this.home,
    required this.hubStatus,
    required this.alerts,
    required this.uid,
    required this.displayName,
    required this.repo,
    required this.storage,
    this.latestNote,
    this.demoController,
    this.onAskTap,
    this.onDailyBriefTap,
    this.onConnectHomeTap,
  });

  final HomeDoc home;
  final HubStatusDoc? hubStatus;
  final List<AlertDoc> alerts;
  final NoteDoc? latestNote;
  final String uid;
  final String displayName;
  final FirestoreRepo repo;
  final AlertStorageService storage;
  final DemoHomeController? demoController;
  final VoidCallback? onAskTap;
  final VoidCallback? onDailyBriefTap;
  final VoidCallback? onConnectHomeTap;

  @override
  Widget build(BuildContext context) {
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 112),
      children: [
        _HomePulseHero(
          home: home,
          hubStatus: hubStatus,
          latestNote: latestNote,
          onAskTap: onAskTap,
          onDailyBriefTap: onDailyBriefTap,
          onConnectHomeTap: onConnectHomeTap,
        ),
        const SizedBox(height: 22),
        Row(
          children: [
            const Text(
              'Safety Alerts',
              style: TextStyle(
                fontSize: 16,
                fontWeight: FontWeight.w800,
                letterSpacing: -0.2,
                color: LookoutTheme.ink,
              ),
            ),
            const Spacer(),
            Text(
              '${alerts.length} today',
              style: const TextStyle(
                fontSize: 13,
                fontWeight: FontWeight.w600,
                color: LookoutTheme.muted,
              ),
            ),
          ],
        ),
        const SizedBox(height: 10),
        if (alerts.isEmpty)
          const EmptyStateCard(
            icon: Icons.verified_user_outlined,
            title: 'All quiet today',
            subtitle:
                'Safety alerts from the Home Hub will appear here in real time.',
          )
        else
          for (final alert in alerts) ...[
            _AlertCard(
              alert: alert,
              home: home,
              onTap: () {
                Navigator.of(context).push(
                  MaterialPageRoute<void>(
                    builder: (_) => AlertDetailScreen(
                      home: home,
                      alertId: alert.id,
                      initialAlert: alert,
                      uid: uid,
                      displayName: displayName,
                      repo: repo,
                      storage: storage,
                      demoController: demoController,
                    ),
                  ),
                );
              },
              onQuickAck: alert.isOpen
                  ? () => showAckSheet(
                        context: context,
                        home: home,
                        alert: alert,
                        uid: uid,
                        displayName: displayName,
                        repo: repo,
                        demoController: demoController,
                      )
                  : null,
            ),
            const SizedBox(height: 12),
          ],
      ],
    );
  }
}

class _HomePulseHero extends StatelessWidget {
  const _HomePulseHero({
    required this.home,
    required this.hubStatus,
    required this.latestNote,
    this.onAskTap,
    this.onDailyBriefTap,
    this.onConnectHomeTap,
  });

  final HomeDoc home;
  final HubStatusDoc? hubStatus;
  final NoteDoc? latestNote;
  final VoidCallback? onAskTap;
  final VoidCallback? onDailyBriefTap;
  final VoidCallback? onConnectHomeTap;

  @override
  Widget build(BuildContext context) {
    final now = DateTime.now();
    final online = hubStatus?.isOnline(now) ?? false;
    final privacyOn = home.isPrivacyActive(now);
    final lastSeenZone = latestNote?.zone ?? 'living room';
    final lastSeenTime = latestNote != null
        ? formatHomeHhMm(latestNote!.untilAtMs, home.timezone)
        : 'Just now';

    return Container(
      padding: const EdgeInsets.all(20),
      decoration: BoxDecoration(
        gradient: const LinearGradient(
          colors: [LookoutTheme.primaryDark, LookoutTheme.primaryDeep],
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
        ),
        borderRadius: BorderRadius.circular(24),
        boxShadow: LookoutTheme.softShadow,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Container(
                width: 9,
                height: 9,
                decoration: BoxDecoration(
                  color: privacyOn
                      ? Colors.lightBlueAccent
                      : (online
                          ? LookoutTheme.accentMint
                          : Colors.redAccent),
                  shape: BoxShape.circle,
                ),
              ),
              const SizedBox(width: 8),
              Text(
                privacyOn
                    ? 'Privacy mode active · Safety still on'
                    : (online
                        ? 'Home Hub monitoring privately'
                        : 'Home Hub offline'),
                style: TextStyle(
                  color: Colors.white.withValues(alpha: 0.88),
                  fontSize: 12.5,
                  fontWeight: FontWeight.w600,
                ),
              ),
            ],
          ),
          const SizedBox(height: 14),
          Text(
            latestNote != null
                ? 'Last seen in $lastSeenZone · $lastSeenTime'
                : 'Monitoring ${home.name}',
            style: const TextStyle(
              color: Colors.white,
              fontSize: 21,
              fontWeight: FontWeight.w800,
              letterSpacing: -0.4,
            ),
          ),
          if (latestNote != null) ...[
            const SizedBox(height: 4),
            Text(
              latestNote!.summary.isNotEmpty
                  ? latestNote!.summary
                  : latestNote!.activity,
              style: TextStyle(
                color: Colors.white.withValues(alpha: 0.78),
                fontSize: 14,
                height: 1.35,
              ),
            ),
          ],
          const SizedBox(height: 16),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              const _GlassMetric(
                icon: Icons.videocam_off_outlined,
                label: '0 B video uploaded',
              ),
              _GlassMetric(
                icon: Icons.speed_rounded,
                label:
                    '${(hubStatus?.fps ?? 15).toStringAsFixed(0)} fps local pose',
              ),
            ],
          ),
          const SizedBox(height: 16),
          Row(
            children: [
              if (onDailyBriefTap != null)
                Expanded(
                  child: FilledButton.icon(
                    onPressed: onDailyBriefTap,
                    style: FilledButton.styleFrom(
                      backgroundColor: Colors.white,
                      foregroundColor: LookoutTheme.primaryDark,
                      minimumSize: const Size(0, 44),
                    ),
                    icon: const Icon(Icons.summarize_rounded, size: 17),
                    label: const Text('Summarise Today'),
                  ),
                ),
              if (onAskTap != null) ...[
                const SizedBox(width: 8),
                OutlinedButton.icon(
                  onPressed: onAskTap,
                  style: OutlinedButton.styleFrom(
                    foregroundColor: Colors.white,
                    backgroundColor: Colors.white.withValues(alpha: 0.10),
                    side: BorderSide(
                      color: Colors.white.withValues(alpha: 0.25),
                    ),
                    minimumSize: const Size(0, 44),
                  ),
                  icon: const Icon(Icons.auto_awesome_rounded, size: 16),
                  label: const Text('Ask'),
                ),
              ],
            ],
          ),
        ],
      ),
    );
  }
}

class _GlassMetric extends StatelessWidget {
  const _GlassMetric({required this.icon, required this.label});
  final IconData icon;
  final String label;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(999),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 14, color: Colors.white.withValues(alpha: 0.9)),
          const SizedBox(width: 6),
          Text(
            label,
            style: const TextStyle(
              color: Colors.white,
              fontSize: 12,
              fontWeight: FontWeight.w600,
            ),
          ),
        ],
      ),
    );
  }
}

class _AlertCard extends StatelessWidget {
  const _AlertCard({
    required this.alert,
    required this.home,
    required this.onTap,
    this.onQuickAck,
  });

  final AlertDoc alert;
  final HomeDoc home;
  final VoidCallback onTap;
  final VoidCallback? onQuickAck;

  @override
  Widget build(BuildContext context) {
    final isUrgentOpen = alert.isOpen && alert.isUrgent;
    final decisionText = alert.decision != null
        ? (AppConstants.decisionLabels[alert.decision!] ?? alert.decision!)
        : null;
    final timeStr = formatHomeTime(alert.detectedAtMs, home.timezone);

    return Container(
      decoration: BoxDecoration(
        color: LookoutTheme.cardBg,
        borderRadius: BorderRadius.circular(20),
        border: Border.all(
          color: isUrgentOpen
              ? LookoutTheme.urgent.withValues(alpha: 0.55)
              : LookoutTheme.border,
          width: isUrgentOpen ? 1.5 : 1,
        ),
        boxShadow: LookoutTheme.softShadow,
      ),
      child: InkWell(
        borderRadius: BorderRadius.circular(20),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  _SeverityChip(severity: alert.severity, status: alert.status),
                  const Spacer(),
                  Text(
                    timeStr,
                    style: const TextStyle(
                      fontSize: 13,
                      fontWeight: FontWeight.w700,
                      color: LookoutTheme.muted,
                      fontFeatures: [FontFeature.tabularFigures()],
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 10),
              Text(
                alert.title,
                style: const TextStyle(
                  fontSize: 17.5,
                  fontWeight: FontWeight.w800,
                  letterSpacing: -0.2,
                  color: LookoutTheme.ink,
                ),
              ),
              if (alert.contextLine.isNotEmpty) ...[
                const SizedBox(height: 4),
                Text(
                  alert.contextLine,
                  style: const TextStyle(
                    fontSize: 14,
                    color: LookoutTheme.muted,
                    height: 1.4,
                  ),
                ),
              ],
              if (decisionText != null || alert.isEffectivelySentLate) ...[
                const SizedBox(height: 10),
                Wrap(
                  spacing: 6,
                  runSpacing: 6,
                  children: [
                    if (decisionText != null)
                      RouteBadge(
                        source: alert.decision == 'confirmed_on_device'
                            ? 'on_device'
                            : (alert.decision == 'confirmed_in_cloud'
                                ? 'in_cloud'
                                : 'pose_only'),
                        labelOverride: decisionText,
                      ),
                    if (alert.isEffectivelySentLate)
                      const RouteBadge(
                        source: 'blocked',
                        labelOverride: 'Sent late (Hub was offline)',
                      ),
                  ],
                ),
              ],
              if (alert.isAcknowledged) ...[
                const SizedBox(height: 10),
                Row(
                  children: [
                    const Icon(Icons.check_circle_rounded,
                        size: 16, color: LookoutTheme.ok),
                    const SizedBox(width: 6),
                    Expanded(
                      child: Text(
                        'Handled by ${alert.ackByName ?? "family"}${alert.ackNote != null ? " · ${alert.ackNote}" : ""}',
                        style: const TextStyle(
                          fontSize: 13,
                          fontWeight: FontWeight.w600,
                          color: LookoutTheme.ok,
                        ),
                      ),
                    ),
                  ],
                ),
              ],
              if (onQuickAck != null) ...[
                const SizedBox(height: 14),
                Row(
                  children: [
                    Expanded(
                      child: FilledButton.icon(
                        onPressed: onQuickAck,
                        style: alert.isUrgent
                            ? FilledButton.styleFrom(
                                backgroundColor: LookoutTheme.urgent,
                                minimumSize: const Size(0, 44),
                              )
                            : FilledButton.styleFrom(
                                minimumSize: const Size(0, 44),
                              ),
                        icon: const Icon(Icons.check_circle_outline, size: 18),
                        label: const Text('Acknowledge'),
                      ),
                    ),
                    const SizedBox(width: 8),
                    OutlinedButton(
                      onPressed: onTap,
                      style: OutlinedButton.styleFrom(
                        minimumSize: const Size(0, 44),
                      ),
                      child: const Text('AI Trace'),
                    ),
                  ],
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

class _SeverityChip extends StatelessWidget {
  const _SeverityChip({required this.severity, required this.status});

  final String severity;
  final String status;

  @override
  Widget build(BuildContext context) {
    final (label, icon, fg, bg) = switch (status) {
      'acknowledged' => (
          'Acknowledged',
          Icons.check_circle_outline,
          LookoutTheme.ok,
          LookoutTheme.okBg,
        ),
      'resolved' || 'auto_resolved' => (
          status == 'auto_resolved' ? 'Auto-resolved' : 'Resolved',
          Icons.task_alt_rounded,
          LookoutTheme.muted,
          LookoutTheme.subtleFill,
        ),
      'unanswered' => (
          'Unanswered',
          Icons.priority_high_rounded,
          LookoutTheme.urgent,
          LookoutTheme.urgentBg,
        ),
      _ => switch (severity) {
          'urgent' => (
              'Urgent · Open',
              Icons.notification_important_rounded,
              LookoutTheme.urgent,
              LookoutTheme.urgentBg,
            ),
          'info' => (
              'Info',
              Icons.info_outline_rounded,
              LookoutTheme.info,
              LookoutTheme.infoBg,
            ),
          _ => (
              'Check-in · Open',
              Icons.warning_amber_rounded,
              LookoutTheme.warning,
              LookoutTheme.warningBg,
            ),
        },
    };

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
      decoration: BoxDecoration(
        color: bg,
        borderRadius: BorderRadius.circular(999),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 14, color: fg),
          const SizedBox(width: 5),
          Text(
            label,
            style: TextStyle(
              fontSize: 12,
              fontWeight: FontWeight.w700,
              color: fg,
            ),
          ),
        ],
      ),
    );
  }
}
