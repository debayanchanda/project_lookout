import 'package:flutter/material.dart';
import '../../ai/day_summary.dart';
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

/// Unified "Today" tab:
/// 1. Clear Sample-Home banner in Preview Mode
/// 2. State-aware Hero (Urgent Alert Hero when an urgent alert is open; otherwise calm Home Pulse)
/// 3. Inline 1-tap "Summarise Today" brief card (on-device AI)
/// 4. Unified chronological feed combining alerts and activity timeline notes
class AlertsScreen extends StatefulWidget {
  const AlertsScreen({
    super.key,
    required this.home,
    required this.hubStatus,
    required this.alerts,
    required this.notes,
    required this.rollups,
    required this.daySummariser,
    required this.uid,
    required this.displayName,
    required this.repo,
    required this.storage,
    this.demoController,
    this.onAskTap,
    this.onConnectHomeTap,
    this.highlightedTime,
  });

  final HomeDoc home;
  final HubStatusDoc? hubStatus;
  final List<AlertDoc> alerts;
  final List<NoteDoc> notes;
  final List<RollupDoc> rollups;
  final DaySummariser daySummariser;
  final String uid;
  final String displayName;
  final FirestoreRepo repo;
  final AlertStorageService storage;
  final DemoHomeController? demoController;
  final VoidCallback? onAskTap;
  final VoidCallback? onConnectHomeTap;
  final String? highlightedTime;

  @override
  State<AlertsScreen> createState() => _AlertsScreenState();
}

class _AlertsScreenState extends State<AlertsScreen> {
  bool _summarising = false;
  bool _proofMode = false;
  DaySummaryResult? _summary;
  String? _localHighlightTime;

  String? get _effectiveHighlight => _localHighlightTime ?? widget.highlightedTime;

  Future<void> _generateBrief() async {
    if (_summarising) return;
    setState(() => _summarising = true);
    final res = await widget.daySummariser.summarise(
      homeName: widget.home.name,
      homeTimezone: widget.home.timezone,
      notes: widget.notes,
      rollups: widget.rollups,
      alerts: widget.alerts,
      proofModeOnDeviceOnly: _proofMode,
    );
    if (!mounted) return;
    setState(() {
      _summary = res;
      _summarising = false;
    });
  }

  void _openAlert(AlertDoc alert) {
    Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => AlertDetailScreen(
          home: widget.home,
          alertId: alert.id,
          initialAlert: alert,
          uid: widget.uid,
          displayName: widget.displayName,
          repo: widget.repo,
          storage: widget.storage,
          demoController: widget.demoController,
        ),
      ),
    );
  }

  void _quickAck(AlertDoc alert) {
    showAckSheet(
      context: context,
      home: widget.home,
      alert: alert,
      uid: widget.uid,
      displayName: widget.displayName,
      repo: widget.repo,
      demoController: widget.demoController,
    );
  }

  @override
  Widget build(BuildContext context) {
    final openUrgent =
        widget.alerts.where((a) => a.isOpen && a.isUrgent).toList();
    final heroAlert = openUrgent.isNotEmpty ? openUrgent.first : null;
    final latestNote = widget.notes.isNotEmpty ? widget.notes.first : null;

    // Build unified chronological feed (alerts except heroAlert + activity notes)
    final feedItems = <_FeedItem>[
      for (final a in widget.alerts)
        if (heroAlert == null || a.id != heroAlert.id)
          _FeedItem.alert(a),
      for (final n in widget.notes) _FeedItem.note(n),
    ]..sort((a, b) => b.timestampMs.compareTo(a.timestampMs));

    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 6, 16, 112),
      children: [
        if (widget.onConnectHomeTap != null) ...[
          _SampleHomeBanner(onConnect: widget.onConnectHomeTap!),
          const SizedBox(height: 12),
        ],

        // State-Aware Hero: Urgent Alert Hero OR Calm Home Pulse Hero
        if (heroAlert != null)
          _UrgentHeroCard(
            alert: heroAlert,
            home: widget.home,
            onAcknowledge: () => _quickAck(heroAlert),
            onInspectTrace: () => _openAlert(heroAlert),
          )
        else
          _HomePulseHero(
            home: widget.home,
            hubStatus: widget.hubStatus,
            latestNote: latestNote,
            onAskTap: widget.onAskTap,
          ),

        const SizedBox(height: 14),

        // Inline 1-Tap Daily Brief Card
        _InlineDailyBriefCard(
          summary: _summary,
          loading: _summarising,
          proofMode: _proofMode,
          notesCount: widget.notes.length,
          alertsCount: widget.alerts.length,
          onGenerate: _generateBrief,
          onToggleProof: (v) {
            setState(() => _proofMode = v);
            if (_summary != null) _generateBrief();
          },
          onTapTime: (t) => setState(() => _localHighlightTime = t),
        ),

        const SizedBox(height: 20),

        // Unified Feed Header
        Row(
          children: [
            const Text(
              "Today's Activity & Alerts",
              style: TextStyle(
                fontSize: 16,
                fontWeight: FontWeight.w800,
                letterSpacing: -0.2,
                color: LookoutTheme.ink,
              ),
            ),
            const Spacer(),
            Text(
              '${widget.alerts.length} alerts · ${widget.notes.length} notes',
              style: const TextStyle(
                fontSize: 12.5,
                fontWeight: FontWeight.w600,
                color: LookoutTheme.muted,
              ),
            ),
          ],
        ),
        const SizedBox(height: 10),

        if (feedItems.isEmpty)
          const EmptyStateCard(
            icon: Icons.verified_user_outlined,
            title: 'All quiet today',
            subtitle:
                'Safety alerts and text-only activity notes from your Home Hub will stream here.',
          )
        else
          for (var i = 0; i < feedItems.length; i++) ...[
            if (feedItems[i].alert != null)
              Padding(
                padding: const EdgeInsets.only(bottom: 10),
                child: _AlertFeedCard(
                  alert: feedItems[i].alert!,
                  home: widget.home,
                  onTap: () => _openAlert(feedItems[i].alert!),
                  onQuickAck: feedItems[i].alert!.isOpen
                      ? () => _quickAck(feedItems[i].alert!)
                      : null,
                ),
              )
            else
              _NoteFeedRow(
                note: feedItems[i].note!,
                timezone: widget.home.timezone,
                highlighted: _effectiveHighlight != null &&
                    _noteMatchesTime(
                      feedItems[i].note!,
                      widget.home.timezone,
                      _effectiveHighlight!,
                    ),
                isLast: i == feedItems.length - 1 ||
                    feedItems[i + 1].alert != null,
              ),
          ],
      ],
    );
  }

  bool _noteMatchesTime(NoteDoc note, String tz, String target) {
    final s = formatHomeHhMm(note.detectedAtMs, tz);
    final e = formatHomeHhMm(note.untilAtMs, tz);
    return s == target || e == target || '$s–$e'.contains(target);
  }
}

class _FeedItem {
  const _FeedItem._({this.alert, this.note, required this.timestampMs});
  factory _FeedItem.alert(AlertDoc a) =>
      _FeedItem._(alert: a, timestampMs: a.detectedAtMs);
  factory _FeedItem.note(NoteDoc n) =>
      _FeedItem._(note: n, timestampMs: n.untilAtMs);

  final AlertDoc? alert;
  final NoteDoc? note;
  final int timestampMs;
}

class _SampleHomeBanner extends StatelessWidget {
  const _SampleHomeBanner({required this.onConnect});
  final VoidCallback onConnect;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
      decoration: BoxDecoration(
        color: LookoutTheme.subtleFill,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: LookoutTheme.border),
      ),
      child: Row(
        children: [
          const Icon(
            Icons.auto_awesome_outlined,
            size: 17,
            color: LookoutTheme.primary,
          ),
          const SizedBox(width: 10),
          const Expanded(
            child: Text(
              'Sample home · Running real on-device AI',
              style: TextStyle(
                fontSize: 13,
                fontWeight: FontWeight.w600,
                color: LookoutTheme.ink,
              ),
            ),
          ),
          TextButton(
            onPressed: onConnect,
            style: TextButton.styleFrom(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
              minimumSize: const Size(0, 34),
              tapTargetSize: MaterialTapTargetSize.shrinkWrap,
            ),
            child: const Text(
              'Connect yours',
              style: TextStyle(fontWeight: FontWeight.w700, fontSize: 13),
            ),
          ),
        ],
      ),
    );
  }
}

class _UrgentHeroCard extends StatelessWidget {
  const _UrgentHeroCard({
    required this.alert,
    required this.home,
    required this.onAcknowledge,
    required this.onInspectTrace,
  });

  final AlertDoc alert;
  final HomeDoc home;
  final VoidCallback onAcknowledge;
  final VoidCallback onInspectTrace;

  @override
  Widget build(BuildContext context) {
    final timeStr = formatHomeTime(alert.detectedAtMs, home.timezone);
    final decisionText = alert.decision != null
        ? (AppConstants.decisionLabels[alert.decision!] ?? alert.decision!)
        : null;

    return Container(
      padding: const EdgeInsets.all(20),
      decoration: BoxDecoration(
        gradient: const LinearGradient(
          colors: [Color(0xFFB91C1C), Color(0xFF991B1B)],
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
                padding:
                    const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                decoration: BoxDecoration(
                  color: Colors.white.withValues(alpha: 0.18),
                  borderRadius: BorderRadius.circular(999),
                ),
                child: const Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(
                      Icons.notification_important_rounded,
                      size: 14,
                      color: Colors.white,
                    ),
                    SizedBox(width: 5),
                    Text(
                      'URGENT · OPEN',
                      style: TextStyle(
                        color: Colors.white,
                        fontSize: 11.5,
                        fontWeight: FontWeight.w800,
                        letterSpacing: 0.3,
                      ),
                    ),
                  ],
                ),
              ),
              const Spacer(),
              Text(
                timeStr,
                style: TextStyle(
                  color: Colors.white.withValues(alpha: 0.9),
                  fontSize: 13,
                  fontWeight: FontWeight.w700,
                  fontFeatures: const [FontFeature.tabularFigures()],
                ),
              ),
            ],
          ),
          const SizedBox(height: 12),
          Text(
            alert.title,
            style: const TextStyle(
              color: Colors.white,
              fontSize: 22,
              fontWeight: FontWeight.w800,
              letterSpacing: -0.4,
            ),
          ),
          if (alert.contextLine.isNotEmpty) ...[
            const SizedBox(height: 6),
            Text(
              alert.contextLine,
              style: TextStyle(
                color: Colors.white.withValues(alpha: 0.9),
                fontSize: 14.5,
                height: 1.4,
              ),
            ),
          ],
          if (decisionText != null) ...[
            const SizedBox(height: 12),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
              decoration: BoxDecoration(
                color: Colors.white.withValues(alpha: 0.15),
                borderRadius: BorderRadius.circular(999),
              ),
              child: Text(
                decisionText,
                style: const TextStyle(
                  color: Colors.white,
                  fontSize: 12,
                  fontWeight: FontWeight.w600,
                ),
              ),
            ),
          ],
          const SizedBox(height: 16),
          Row(
            children: [
              Expanded(
                child: FilledButton.icon(
                  onPressed: onAcknowledge,
                  style: FilledButton.styleFrom(
                    backgroundColor: Colors.white,
                    foregroundColor: const Color(0xFF991B1B),
                    minimumSize: const Size(0, 46),
                  ),
                  icon: const Icon(Icons.check_circle_outline, size: 18),
                  label: const Text('Acknowledge'),
                ),
              ),
              const SizedBox(width: 10),
              OutlinedButton(
                onPressed: onInspectTrace,
                style: OutlinedButton.styleFrom(
                  foregroundColor: Colors.white,
                  backgroundColor: Colors.white.withValues(alpha: 0.12),
                  side: BorderSide(
                    color: Colors.white.withValues(alpha: 0.3),
                  ),
                  minimumSize: const Size(0, 46),
                ),
                child: const Text('AI Trace'),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class _HomePulseHero extends StatelessWidget {
  const _HomePulseHero({
    required this.home,
    required this.hubStatus,
    required this.latestNote,
    this.onAskTap,
  });

  final HomeDoc home;
  final HubStatusDoc? hubStatus;
  final NoteDoc? latestNote;
  final VoidCallback? onAskTap;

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
                      : (online ? LookoutTheme.accentMint : Colors.redAccent),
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
          const SizedBox(height: 12),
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
                color: Colors.white.withValues(alpha: 0.8),
                fontSize: 14,
                height: 1.35,
              ),
            ),
          ],
          const SizedBox(height: 14),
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
          if (onAskTap != null) ...[
            const SizedBox(height: 14),
            SizedBox(
              width: double.infinity,
              child: FilledButton.icon(
                onPressed: onAskTap,
                style: FilledButton.styleFrom(
                  backgroundColor: Colors.white,
                  foregroundColor: LookoutTheme.primaryDark,
                  minimumSize: const Size(0, 44),
                ),
                icon: const Icon(Icons.auto_awesome_rounded, size: 17),
                label: const Text('Ask Lookout about today'),
              ),
            ),
          ],
        ],
      ),
    );
  }
}

class _InlineDailyBriefCard extends StatelessWidget {
  const _InlineDailyBriefCard({
    required this.summary,
    required this.loading,
    required this.proofMode,
    required this.notesCount,
    required this.alertsCount,
    required this.onGenerate,
    required this.onToggleProof,
    required this.onTapTime,
  });

  final DaySummaryResult? summary;
  final bool loading;
  final bool proofMode;
  final int notesCount;
  final int alertsCount;
  final VoidCallback onGenerate;
  final ValueChanged<bool> onToggleProof;
  final ValueChanged<String> onTapTime;

  @override
  Widget build(BuildContext context) {
    return Container(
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
          Row(
            children: [
              Container(
                width: 34,
                height: 34,
                decoration: BoxDecoration(
                  color: LookoutTheme.primary.withValues(alpha: 0.10),
                  borderRadius: BorderRadius.circular(10),
                ),
                child: const Icon(
                  Icons.summarize_rounded,
                  size: 18,
                  color: LookoutTheme.primary,
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Text(
                      "Today's Brief",
                      style: TextStyle(
                        fontSize: 15.5,
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                    Text(
                      summary == null
                          ? '1-tap calm caregiver summary · On-device AI'
                          : '$notesCount notes · $alertsCount alerts',
                      style: const TextStyle(
                        fontSize: 12,
                        color: LookoutTheme.muted,
                      ),
                    ),
                  ],
                ),
              ),
              if (summary == null && !loading)
                FilledButton(
                  onPressed: onGenerate,
                  style: FilledButton.styleFrom(
                    minimumSize: const Size(0, 38),
                    padding: const EdgeInsets.symmetric(horizontal: 14),
                  ),
                  child: const Text('Summarise'),
                )
              else if (!loading)
                Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    FilterChip(
                      label: const Text('Offline'),
                      selected: proofMode,
                      onSelected: onToggleProof,
                      visualDensity: VisualDensity.compact,
                    ),
                    IconButton(
                      tooltip: 'Refresh brief',
                      onPressed: onGenerate,
                      icon: const Icon(Icons.refresh_rounded, size: 19),
                    ),
                  ],
                ),
            ],
          ),
          if (loading) ...[
            const SizedBox(height: 14),
            const Row(
              children: [
                SizedBox(
                  width: 16,
                  height: 16,
                  child: CircularProgressIndicator(strokeWidth: 2),
                ),
                SizedBox(width: 10),
                Text(
                  'Writing calm daily summary on this phone...',
                  style: TextStyle(
                    fontSize: 13.5,
                    fontWeight: FontWeight.w600,
                    color: LookoutTheme.muted,
                  ),
                ),
              ],
            ),
          ] else if (summary != null) ...[
            const SizedBox(height: 12),
            Text(
              summary!.summaryText,
              style: const TextStyle(
                fontSize: 14.5,
                height: 1.48,
                color: LookoutTheme.ink,
              ),
            ),
            const SizedBox(height: 10),
            Wrap(
              spacing: 6,
              runSpacing: 6,
              children: [
                RouteBadge(
                  source: summary!.source,
                  labelOverride: summary!.sourceLabel,
                  latencyMs: summary!.latencyMs,
                ),
                if (summary!.escalationReason != null)
                  ReasonChip(reason: summary!.escalationReason!),
                for (final t in summary!.noteTimes)
                  ActionChip(
                    label: Text(t),
                    visualDensity: VisualDensity.compact,
                    onPressed: () => onTapTime(t),
                  ),
              ],
            ),
          ],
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

class _AlertFeedCard extends StatelessWidget {
  const _AlertFeedCard({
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
          padding: const EdgeInsets.all(15),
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
                      fontSize: 12.5,
                      fontWeight: FontWeight.w700,
                      color: LookoutTheme.muted,
                      fontFeatures: [FontFeature.tabularFigures()],
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 8),
              Text(
                alert.title,
                style: const TextStyle(
                  fontSize: 16.5,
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
                    fontSize: 13.5,
                    color: LookoutTheme.muted,
                    height: 1.4,
                  ),
                ),
              ],
              if (decisionText != null || alert.isEffectivelySentLate) ...[
                const SizedBox(height: 8),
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
                const SizedBox(height: 8),
                Row(
                  children: [
                    const Icon(Icons.check_circle_rounded,
                        size: 15, color: LookoutTheme.ok),
                    const SizedBox(width: 6),
                    Expanded(
                      child: Text(
                        'Handled by ${alert.ackByName ?? "family"}${alert.ackNote != null ? " · ${alert.ackNote}" : ""}',
                        style: const TextStyle(
                          fontSize: 12.5,
                          fontWeight: FontWeight.w600,
                          color: LookoutTheme.ok,
                        ),
                      ),
                    ),
                  ],
                ),
              ],
              if (onQuickAck != null) ...[
                const SizedBox(height: 12),
                Row(
                  children: [
                    Expanded(
                      child: FilledButton.icon(
                        onPressed: onQuickAck,
                        style: FilledButton.styleFrom(
                          minimumSize: const Size(0, 42),
                        ),
                        icon: const Icon(Icons.check_circle_outline, size: 17),
                        label: const Text('Acknowledge'),
                      ),
                    ),
                    const SizedBox(width: 8),
                    OutlinedButton(
                      onPressed: onTap,
                      style: OutlinedButton.styleFrom(
                        minimumSize: const Size(0, 42),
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

class _NoteFeedRow extends StatelessWidget {
  const _NoteFeedRow({
    required this.note,
    required this.timezone,
    required this.highlighted,
    required this.isLast,
  });

  final NoteDoc note;
  final String timezone;
  final bool highlighted;
  final bool isLast;

  @override
  Widget build(BuildContext context) {
    final start = formatHomeHhMm(note.detectedAtMs, timezone);
    final end = formatHomeHhMm(note.untilAtMs, timezone);
    final rangeStr = start == end ? start : '$start–$end';
    final dotColor = note.concern == 'high'
        ? LookoutTheme.urgent
        : (note.concern == 'low' ? LookoutTheme.warning : LookoutTheme.primary);

    return AnimatedContainer(
      duration: const Duration(milliseconds: 220),
      margin: const EdgeInsets.only(bottom: 4),
      padding: EdgeInsets.symmetric(
        horizontal: highlighted ? 12 : 8,
        vertical: 8,
      ),
      decoration: BoxDecoration(
        color: highlighted ? LookoutTheme.okBg : Colors.transparent,
        borderRadius: BorderRadius.circular(14),
      ),
      child: IntrinsicHeight(
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            SizedBox(
              width: 22,
              child: Column(
                children: [
                  const SizedBox(height: 5),
                  Container(
                    width: 10,
                    height: 10,
                    decoration: BoxDecoration(
                      color: dotColor,
                      shape: BoxShape.circle,
                    ),
                  ),
                  if (!isLast)
                    Expanded(
                      child: Container(
                        width: 1.5,
                        margin: const EdgeInsets.only(top: 4),
                        color: LookoutTheme.border,
                      ),
                    ),
                ],
              ),
            ),
            const SizedBox(width: 8),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Text(
                        rangeStr,
                        style: const TextStyle(
                          fontSize: 12.5,
                          fontWeight: FontWeight.w700,
                          color: LookoutTheme.primary,
                          fontFeatures: [FontFeature.tabularFigures()],
                        ),
                      ),
                      const SizedBox(width: 8),
                      Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 7,
                          vertical: 2,
                        ),
                        decoration: BoxDecoration(
                          color: LookoutTheme.cardBg,
                          borderRadius: BorderRadius.circular(6),
                          border: Border.all(color: LookoutTheme.border),
                        ),
                        child: Text(
                          note.zone ?? 'home',
                          style: const TextStyle(
                            fontSize: 11.5,
                            fontWeight: FontWeight.w600,
                            color: LookoutTheme.muted,
                          ),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 3),
                  Text(
                    note.personName == null
                        ? note.activity
                        : '${note.personName} · ${note.activity}',
                    style: const TextStyle(
                      fontSize: 15,
                      fontWeight: FontWeight.w700,
                      color: LookoutTheme.ink,
                    ),
                  ),
                  if (note.summary.isNotEmpty &&
                      note.summary != note.activity) ...[
                    const SizedBox(height: 2),
                    Text(
                      note.summary,
                      style: const TextStyle(
                        fontSize: 13.5,
                        color: LookoutTheme.muted,
                        height: 1.35,
                      ),
                    ),
                  ],
                  if ((note.details?.toContextText() ?? '').isNotEmpty) ...[
                    const SizedBox(height: 4),
                    Text(
                      note.details!.toContextText(),
                      style: const TextStyle(
                        fontSize: 12.5,
                        color: LookoutTheme.muted,
                        fontStyle: FontStyle.italic,
                      ),
                    ),
                  ],
                ],
              ),
            ),
          ],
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
