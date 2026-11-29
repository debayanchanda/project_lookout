import 'package:flutter/material.dart';
import '../../ai/time_parse.dart';
import '../../config/constants.dart';
import '../../models/home.dart';
import '../theme.dart';

class StatusPill extends StatelessWidget {
  const StatusPill({
    super.key,
    required this.home,
    required this.hubStatus,
  });

  final HomeDoc? home;
  final HubStatusDoc? hubStatus;

  @override
  Widget build(BuildContext context) {
    final now = DateTime.now();
    if (home != null && home!.isPrivacyActive(now)) {
      final untilStr = formatHomeHhMm(
        home!.privacyUntil!.millisecondsSinceEpoch,
        home!.timezone,
      );
      return _Badge(
        icon: Icons.visibility_off_outlined,
        label: 'Privacy until $untilStr',
        fg: LookoutTheme.info,
        bg: LookoutTheme.infoBg,
      );
    }

    final state = hubStatus?.effectiveState(now) ?? 'offline';
    switch (state) {
      case 'monitoring':
        return const _Badge(
          icon: Icons.shield_outlined,
          label: 'Monitoring',
          fg: LookoutTheme.ok,
          bg: LookoutTheme.okBg,
        );
      case 'limited':
        return const _Badge(
          icon: Icons.warning_amber_rounded,
          label: 'Coverage limited',
          fg: LookoutTheme.warning,
          bg: LookoutTheme.warningBg,
        );
      case 'privacy':
        return const _Badge(
          icon: Icons.visibility_off_outlined,
          label: 'Privacy mode',
          fg: LookoutTheme.info,
          bg: LookoutTheme.infoBg,
        );
      default:
        return const _Badge(
          icon: Icons.cloud_off_outlined,
          label: 'Hub offline',
          fg: LookoutTheme.urgent,
          bg: LookoutTheme.urgentBg,
        );
    }
  }
}

class RouteBadge extends StatelessWidget {
  const RouteBadge({
    super.key,
    required this.source,
    this.labelOverride,
    this.latencyMs,
  });

  final String source;
  final String? labelOverride;
  final int? latencyMs;

  @override
  Widget build(BuildContext context) {
    final (icon, defaultLabel, fg, bg) = switch (source) {
      'on_device' => (
          Icons.memory_rounded,
          'On-device AI',
          LookoutTheme.ok,
          LookoutTheme.okBg,
        ),
      'in_cloud' => (
          Icons.cloud_outlined,
          'Cloud · Gemini',
          LookoutTheme.info,
          LookoutTheme.infoBg,
        ),
      'blocked' => (
          Icons.block_rounded,
          'Blocked / Unavailable',
          LookoutTheme.urgent,
          LookoutTheme.urgentBg,
        ),
      _ => (
          Icons.directions_walk_rounded,
          'Movement only',
          LookoutTheme.muted,
          const Color(0xFFF4F4F5),
        ),
    };

    final base = labelOverride ?? defaultLabel;
    final timing = (latencyMs != null && latencyMs! > 0)
        ? ' · ${(latencyMs! / 1000).toStringAsFixed(1)} s'
        : '';

    return _Badge(
      icon: icon,
      label: '$base$timing',
      fg: fg,
      bg: bg,
    );
  }
}

class ReasonChip extends StatelessWidget {
  const ReasonChip({super.key, required this.reason});

  final String reason;

  @override
  Widget build(BuildContext context) {
    final tooltip = AppConstants.escalationTooltips[reason] ?? reason;
    return Tooltip(
      message: tooltip,
      child: _Badge(
        icon: Icons.info_outline_rounded,
        label: reason.replaceAll('_', ' '),
        fg: LookoutTheme.warning,
        bg: LookoutTheme.warningBg,
      ),
    );
  }
}

class _Badge extends StatelessWidget {
  const _Badge({
    required this.icon,
    required this.label,
    required this.fg,
    required this.bg,
  });

  final IconData icon;
  final String label;
  final Color fg;
  final Color bg;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
      decoration: BoxDecoration(
        color: bg,
        borderRadius: BorderRadius.circular(999),
        border: Border.all(color: fg.withValues(alpha: 0.25)),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 15, color: fg),
          const SizedBox(width: 6),
          Flexible(
            child: Text(
              label,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                color: fg,
                fontSize: 12.5,
                fontWeight: FontWeight.w600,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class DisclaimerFooter extends StatelessWidget {
  const DisclaimerFooter({super.key});

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: const Color(0xFFF4F4F5),
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: LookoutTheme.border),
      ),
      child: const Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(Icons.health_and_safety_outlined,
              size: 18, color: LookoutTheme.muted),
          SizedBox(width: 10),
          Expanded(
            child: Text(
              AppConstants.disclaimer,
              style: TextStyle(
                fontSize: 12,
                color: LookoutTheme.muted,
                height: 1.4,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class EmptyStateCard extends StatelessWidget {
  const EmptyStateCard({
    super.key,
    required this.icon,
    required this.title,
    required this.subtitle,
  });

  final IconData icon;
  final String title;
  final String subtitle;

  @override
  Widget build(BuildContext context) {
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, size: 36, color: LookoutTheme.primary),
            const SizedBox(height: 12),
            Text(
              title,
              textAlign: TextAlign.center,
              style: const TextStyle(
                fontSize: 16,
                fontWeight: FontWeight.w700,
                color: LookoutTheme.ink,
              ),
            ),
            const SizedBox(height: 6),
            Text(
              subtitle,
              textAlign: TextAlign.center,
              style: const TextStyle(
                fontSize: 14,
                color: LookoutTheme.muted,
                height: 1.4,
              ),
            ),
          ],
        ),
      ),
    );
  }
}
