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
    this.onTap,
  });

  final HomeDoc? home;
  final HubStatusDoc? hubStatus;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final now = DateTime.now();
    late final Widget badge;

    if (home != null && home!.isPrivacyActive(now)) {
      final untilStr = formatHomeHhMm(
        home!.privacyUntil!.millisecondsSinceEpoch,
        home!.timezone,
      );
      badge = _Badge(
        icon: Icons.visibility_off_outlined,
        label: 'Privacy $untilStr',
        fg: LookoutTheme.info,
        bg: LookoutTheme.infoBg,
        showChevron: onTap != null,
      );
    } else {
      final state = hubStatus?.effectiveState(now) ?? 'offline';
      badge = switch (state) {
        'monitoring' => _Badge(
            icon: Icons.shield_outlined,
            label: 'Monitoring',
            fg: LookoutTheme.ok,
            bg: LookoutTheme.okBg,
            showChevron: onTap != null,
          ),
        'limited' => _Badge(
            icon: Icons.warning_amber_rounded,
            label: 'Limited',
            fg: LookoutTheme.warning,
            bg: LookoutTheme.warningBg,
            showChevron: onTap != null,
          ),
        'privacy' => _Badge(
            icon: Icons.visibility_off_outlined,
            label: 'Privacy',
            fg: LookoutTheme.info,
            bg: LookoutTheme.infoBg,
            showChevron: onTap != null,
          ),
        _ => _Badge(
            icon: Icons.cloud_off_outlined,
            label: 'Hub offline',
            fg: LookoutTheme.urgent,
            bg: LookoutTheme.urgentBg,
            showChevron: onTap != null,
          ),
      };
    }

    if (onTap == null) return badge;
    return Material(
      color: Colors.transparent,
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(999),
        child: badge,
      ),
    );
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
    this.showChevron = false,
  });

  final IconData icon;
  final String label;
  final Color fg;
  final Color bg;
  final bool showChevron;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: EdgeInsets.fromLTRB(10, 6, showChevron ? 6 : 10, 6),
      decoration: BoxDecoration(
        color: bg,
        borderRadius: BorderRadius.circular(999),
        border: Border.all(color: fg.withValues(alpha: 0.25)),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 15, color: fg),
          const SizedBox(width: 5),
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
          if (showChevron) ...[
            const SizedBox(width: 2),
            Icon(Icons.keyboard_arrow_down_rounded, size: 16, color: fg),
          ],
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
