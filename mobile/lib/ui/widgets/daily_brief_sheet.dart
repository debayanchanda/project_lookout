import 'package:flutter/material.dart';
import '../../ai/day_summary.dart';
import '../../models/alert.dart';
import '../../models/home.dart';
import '../../models/timeline.dart';
import '../theme.dart';
import 'shared_widgets.dart';

/// Opens the 1-Tap "Summarise Today" Caregiver Brief bottom sheet.
Future<void> showDailyBriefSheet({
  required BuildContext context,
  required HomeDoc home,
  required List<NoteDoc> notes,
  required List<RollupDoc> rollups,
  required List<AlertDoc> alerts,
  required DaySummariser summariser,
}) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: LookoutTheme.surfaceBg,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(top: Radius.circular(28)),
    ),
    builder: (_) => _DailyBriefSheet(
      home: home,
      notes: notes,
      rollups: rollups,
      alerts: alerts,
      summariser: summariser,
    ),
  );
}

class _DailyBriefSheet extends StatefulWidget {
  const _DailyBriefSheet({
    required this.home,
    required this.notes,
    required this.rollups,
    required this.alerts,
    required this.summariser,
  });

  final HomeDoc home;
  final List<NoteDoc> notes;
  final List<RollupDoc> rollups;
  final List<AlertDoc> alerts;
  final DaySummariser summariser;

  @override
  State<_DailyBriefSheet> createState() => _DailyBriefSheetState();
}

class _DailyBriefSheetState extends State<_DailyBriefSheet> {
  bool _loading = true;
  bool _proofMode = false;
  DaySummaryResult? _result;

  @override
  void initState() {
    super.initState();
    _generate();
  }

  Future<void> _generate() async {
    setState(() => _loading = true);
    final res = await widget.summariser.summarise(
      homeName: widget.home.name,
      homeTimezone: widget.home.timezone,
      notes: widget.notes,
      rollups: widget.rollups,
      alerts: widget.alerts,
      proofModeOnDeviceOnly: _proofMode,
    );
    if (!mounted) return;
    setState(() {
      _result = res;
      _loading = false;
    });
  }

  @override
  Widget build(BuildContext context) {
    final res = _result;
    final openAlerts = widget.alerts.where((a) => a.isOpen).length;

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
            Row(
              children: [
                Container(
                  width: 38,
                  height: 38,
                  decoration: BoxDecoration(
                    color: LookoutTheme.primary.withValues(alpha: 0.12),
                    borderRadius: BorderRadius.circular(12),
                  ),
                  child: const Icon(
                    Icons.summarize_rounded,
                    color: LookoutTheme.primary,
                    size: 20,
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        "${widget.home.name} · Today's Brief",
                        style: const TextStyle(
                          fontSize: 18,
                          fontWeight: FontWeight.w800,
                          letterSpacing: -0.3,
                        ),
                      ),
                      Text(
                        '${widget.notes.length} notes · ${widget.alerts.length} alerts ($openAlerts open)',
                        style: const TextStyle(
                          fontSize: 12.5,
                          color: LookoutTheme.muted,
                        ),
                      ),
                    ],
                  ),
                ),
                FilterChip(
                  label: const Text('Offline'),
                  avatar: const Icon(Icons.memory_rounded, size: 14),
                  selected: _proofMode,
                  onSelected: _loading
                      ? null
                      : (v) {
                          setState(() => _proofMode = v);
                          _generate();
                        },
                  visualDensity: VisualDensity.compact,
                ),
              ],
            ),
            const SizedBox(height: 18),
            Container(
              width: double.infinity,
              padding: const EdgeInsets.all(18),
              decoration: BoxDecoration(
                color: LookoutTheme.cardBg,
                borderRadius: BorderRadius.circular(20),
                border: Border.all(color: LookoutTheme.border),
                boxShadow: LookoutTheme.softShadow,
              ),
              child: _loading
                  ? const Padding(
                      padding: EdgeInsets.symmetric(vertical: 18),
                      child: Row(
                        children: [
                          SizedBox(
                            width: 22,
                            height: 22,
                            child: CircularProgressIndicator(strokeWidth: 2.5),
                          ),
                          SizedBox(width: 14),
                          Expanded(
                            child: Text(
                              'Writing calm shift brief on this phone...',
                              style: TextStyle(fontWeight: FontWeight.w600),
                            ),
                          ),
                        ],
                      ),
                    )
                  : Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        if (res != null) ...[
                          Wrap(
                            spacing: 8,
                            runSpacing: 8,
                            children: [
                              RouteBadge(
                                source: res.source,
                                labelOverride: res.sourceLabel,
                                latencyMs: res.latencyMs,
                              ),
                              if (res.escalationReason != null)
                                ReasonChip(reason: res.escalationReason!),
                            ],
                          ),
                          const SizedBox(height: 14),
                          Text(
                            res.summaryText,
                            style: const TextStyle(
                              fontSize: 16,
                              height: 1.5,
                              color: LookoutTheme.ink,
                              fontWeight: FontWeight.w500,
                            ),
                          ),
                          if (res.noteTimes.isNotEmpty) ...[
                            const SizedBox(height: 12),
                            Wrap(
                              spacing: 6,
                              runSpacing: 6,
                              children: res.noteTimes
                                  .map(
                                    (t) => Container(
                                      padding: const EdgeInsets.symmetric(
                                        horizontal: 10,
                                        vertical: 5,
                                      ),
                                      decoration: BoxDecoration(
                                        color: LookoutTheme.surfaceBg,
                                        borderRadius: BorderRadius.circular(999),
                                        border: Border.all(
                                          color: LookoutTheme.border,
                                        ),
                                      ),
                                      child: Text(
                                        t,
                                        style: const TextStyle(
                                          fontSize: 12,
                                          fontWeight: FontWeight.w700,
                                          color: LookoutTheme.primary,
                                          fontFeatures: [
                                            FontFeature.tabularFigures()
                                          ],
                                        ),
                                      ),
                                    ),
                                  )
                                  .toList(),
                            ),
                          ],
                        ],
                      ],
                    ),
            ),
            const SizedBox(height: 16),
            Row(
              children: [
                Expanded(
                  child: OutlinedButton.icon(
                    onPressed: _loading ? null : _generate,
                    icon: const Icon(Icons.refresh_rounded, size: 18),
                    label: const Text('Refresh'),
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: FilledButton(
                    onPressed: () => Navigator.of(context).pop(),
                    child: const Text('Done'),
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}
