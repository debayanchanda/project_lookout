import 'dart:typed_data';
import 'package:flutter/material.dart';
import '../../ai/time_parse.dart';
import '../../config/constants.dart';
import '../../demo/demo_home_data.dart';
import '../../models/alert.dart';
import '../../models/home.dart';
import '../../services/firestore_repo.dart';
import '../../services/storage_service.dart';
import '../theme.dart';
import '../widgets/shared_widgets.dart';

class AlertDetailScreen extends StatefulWidget {
  const AlertDetailScreen({
    super.key,
    required this.home,
    required this.alertId,
    required this.uid,
    required this.displayName,
    required this.repo,
    required this.storage,
    this.initialAlert,
    this.demoController,
  });

  final HomeDoc home;
  final String alertId;
  final AlertDoc? initialAlert;
  final String uid;
  final String displayName;
  final FirestoreRepo repo;
  final AlertStorageService storage;
  final DemoHomeController? demoController;

  @override
  State<AlertDetailScreen> createState() => _AlertDetailScreenState();
}

class _AlertDetailScreenState extends State<AlertDetailScreen> {
  Future<Uint8List?>? _imageFuture;
  Stream<AlertDoc?>? _alertStream;

  @override
  void initState() {
    super.initState();
    _initStream();
  }

  @override
  void didUpdateWidget(covariant AlertDetailScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.home.id != widget.home.id ||
        oldWidget.alertId != widget.alertId ||
        oldWidget.demoController != widget.demoController) {
      _imageFuture = null;
      _initStream();
    }
  }

  void _initStream() {
    _alertStream = widget.demoController == null
        ? widget.repo.watchAlert(widget.home.id, widget.alertId)
        : null;
  }

  void _maybeLoadImage(AlertDoc alert) {
    if (_imageFuture != null) return;
    if (alert.hasImage) {
      _imageFuture = widget.storage.fetchAlertImage(widget.home.id, alert.id);
    }
  }

  @override
  Widget build(BuildContext context) {
    final demo = widget.demoController;
    if (demo != null) {
      return ListenableBuilder(
        listenable: demo,
        builder: (context, _) {
          final alert = demo.alertById(widget.alertId) ?? widget.initialAlert;
          if (alert == null) {
            return Scaffold(
              appBar: AppBar(title: const Text('Alert Details')),
              body: const Center(child: Text('Alert not found.')),
            );
          }
          return _buildBody(context, alert);
        },
      );
    }

    return StreamBuilder<AlertDoc?>(
      stream: _alertStream,
      initialData: widget.initialAlert,
      builder: (context, snapshot) {
        final alert = snapshot.data;
        if (alert == null) {
          return Scaffold(
            appBar: AppBar(title: const Text('Alert Details')),
            body: const Center(child: CircularProgressIndicator()),
          );
        }
        return _buildBody(context, alert);
      },
    );
  }

  Widget _buildBody(BuildContext context, AlertDoc alert) {
        _maybeLoadImage(alert);
        final timeStr = formatHomeTime(
          alert.detectedAtMs,
          widget.home.timezone,
          includeDate: true,
        );
        final decisionText = alert.decision != null
            ? (AppConstants.decisionLabels[alert.decision!] ?? alert.decision!)
            : null;

        return Scaffold(
          appBar: AppBar(title: const Text('Alert Details')),
          body: ListView(
            padding: const EdgeInsets.all(16),
            children: [
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        alert.title,
                        style: const TextStyle(
                          fontSize: 20,
                          fontWeight: FontWeight.w800,
                        ),
                      ),
                      const SizedBox(height: 6),
                      Text(
                        timeStr,
                        style: const TextStyle(
                          color: LookoutTheme.muted,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                      if (alert.cameraName case final cameraName?)
                        Padding(
                          padding: const EdgeInsets.only(top: 6),
                          child: Text(
                            cameraName,
                            style: const TextStyle(
                              color: LookoutTheme.muted,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                        ),
                      if (alert.contextLine.isNotEmpty) ...[
                        const SizedBox(height: 10),
                        Text(
                          alert.contextLine,
                          style: const TextStyle(fontSize: 15, height: 1.4),
                        ),
                      ],
                      if (decisionText != null) ...[
                        const SizedBox(height: 12),
                        RouteBadge(
                          source: alert.decision == 'confirmed_on_device'
                              ? 'on_device'
                              : (alert.decision == 'confirmed_in_cloud'
                                  ? 'in_cloud'
                                  : 'pose_only'),
                          labelOverride: decisionText,
                        ),
                      ],
                      if (alert.isEffectivelySentLate) ...[
                        const SizedBox(height: 8),
                        const RouteBadge(
                          source: 'blocked',
                          labelOverride: 'Sent late: Home Hub was offline',
                        ),
                      ],
                    ],
                  ),
                ),
              ),
              const SizedBox(height: 14),
              if (alert.hasImage && _imageFuture != null)
                FutureBuilder<Uint8List?>(
                  future: _imageFuture,
                  builder: (context, imgSnap) {
                    if (imgSnap.connectionState == ConnectionState.waiting) {
                      return const Card(
                        child: Padding(
                          padding: EdgeInsets.all(24),
                          child: Center(child: CircularProgressIndicator()),
                        ),
                      );
                    }
                    final bytes = imgSnap.data;
                    if (bytes == null) {
                      return const Card(
                        child: Padding(
                          padding: EdgeInsets.all(14),
                          child: Text(
                            'Alert photo expired (deleted after 24 h) or unavailable.',
                            style: TextStyle(color: LookoutTheme.muted),
                          ),
                        ),
                      );
                    }
                    return ClipRRect(
                      borderRadius: BorderRadius.circular(16),
                      child: Image.memory(bytes, fit: BoxFit.cover),
                    );
                  },
                )
              else
                const Card(
                  child: Padding(
                    padding: EdgeInsets.all(14),
                    child: Text(
                      'No photo attached (alert photos to phones are off or privacy mode was active).',
                      style: TextStyle(color: LookoutTheme.muted),
                    ),
                  ),
                ),
              const SizedBox(height: 14),
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Text(
                        'How it was decided',
                        style: TextStyle(
                          fontSize: 16,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                      const SizedBox(height: 10),
                      if (alert.routeSteps.isEmpty)
                        const Text(
                          'Movement detection only (no AI calls required).',
                          style: TextStyle(color: LookoutTheme.muted),
                        )
                      else
                        ...alert.routeSteps.map(
                          (step) => Padding(
                            padding: const EdgeInsets.only(bottom: 10),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Wrap(
                                  spacing: 6,
                                  runSpacing: 6,
                                  children: [
                                    RouteBadge(
                                      source: step.route,
                                      labelOverride:
                                          '${step.task.replaceAll("_", " ")} · ${step.route.replaceAll("_", " ")}',
                                      latencyMs: step.latencyMs,
                                    ),
                                    if (step.reason != null)
                                      ReasonChip(reason: step.reason!),
                                  ],
                                ),
                                if (step.result != null &&
                                    step.result!.isNotEmpty) ...[
                                  const SizedBox(height: 4),
                                  Text(
                                    'Result: ${step.result}',
                                    style: const TextStyle(
                                      fontSize: 13,
                                      color: LookoutTheme.muted,
                                    ),
                                  ),
                                ],
                              ],
                            ),
                          ),
                        ),
                    ],
                  ),
                ),
              ),
              const SizedBox(height: 14),
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Text(
                        'Acknowledgement',
                        style: TextStyle(
                          fontSize: 16,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                      const SizedBox(height: 8),
                      if (alert.isAcknowledged) ...[
                        Text(
                          'Handled by ${alert.ackByName ?? "family"}${alert.ackAt != null ? " at ${formatHomeTime(alert.ackAt!.millisecondsSinceEpoch, widget.home.timezone)}" : ""}',
                          style: const TextStyle(
                            color: LookoutTheme.ok,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                        if (alert.ackOutcome != null) ...[
                          const SizedBox(height: 4),
                          Text(
                              'Outcome: ${alert.ackOutcome!.replaceAll("_", " ")}'),
                        ],
                        if (alert.ackNote != null &&
                            alert.ackNote!.isNotEmpty) ...[
                          const SizedBox(height: 4),
                          Text('Note: ${alert.ackNote}'),
                        ],
                        if (alert.alsoSeenBy.isNotEmpty) ...[
                          const SizedBox(height: 8),
                          Text(
                            'Also seen by: ${alert.alsoSeenBy.map((e) => e.name).join(", ")}',
                            style: const TextStyle(
                              fontSize: 13,
                              color: LookoutTheme.muted,
                            ),
                          ),
                        ],
                      ] else
                        const Text(
                          'Not acknowledged yet.',
                          style: TextStyle(color: LookoutTheme.urgent),
                        ),
                      const SizedBox(height: 14),
                      SizedBox(
                        width: double.infinity,
                        child: FilledButton.icon(
                          onPressed: () => showAckSheet(
                            context: context,
                            home: widget.home,
                            alert: alert,
                            uid: widget.uid,
                            displayName: widget.displayName,
                            repo: widget.repo,
                            demoController: widget.demoController,
                          ),
                          icon: const Icon(Icons.check_circle_outline),
                          label: Text(
                            alert.isAcknowledged
                                ? (alert.ackBy == widget.uid
                                    ? 'Update Outcome / Note'
                                    : 'Mark Seen')
                                : 'Acknowledge Alert',
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
              const SizedBox(height: 16),
              const DisclaimerFooter(),
            ],
          ),
        );
  }
}

Future<void> showAckSheet({
  required BuildContext context,
  required HomeDoc home,
  required AlertDoc alert,
  required String uid,
  required String displayName,
  required FirestoreRepo repo,
  DemoHomeController? demoController,
}) async {
  String selectedOutcome = alert.ackOutcome ?? 'real';
  final noteCtrl = TextEditingController(text: alert.ackNote ?? '');
  bool busy = false;
  String? errorMessage;
  final isOwnEdit = alert.ackBy == uid;
  final alreadyHandledByOther = alert.isAcknowledged && !isOwnEdit;

  await showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    showDragHandle: true,
    builder: (sheetCtx) {
      return StatefulBuilder(
        builder: (ctx, setModalState) {
          return Padding(
            padding: EdgeInsets.fromLTRB(
              20,
              8,
              20,
              MediaQuery.of(ctx).viewInsets.bottom + 24,
            ),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  alreadyHandledByOther
                      ? 'Already handled by ${alert.ackByName ?? "family"}'
                      : (isOwnEdit ? 'Update Outcome' : 'Acknowledge Alert'),
                  style: const TextStyle(
                    fontSize: 18,
                    fontWeight: FontWeight.w700,
                  ),
                ),
                const SizedBox(height: 10),
                if (alreadyHandledByOther)
                  const Text(
                    'Recording that you have also seen this alert.',
                    style: TextStyle(color: LookoutTheme.muted),
                  )
                else ...[
                  SegmentedButton<String>(
                    segments: const [
                      ButtonSegment(value: 'real', label: Text('Real')),
                      ButtonSegment(
                          value: 'false_alarm', label: Text('False alarm')),
                      ButtonSegment(value: 'other', label: Text('Other')),
                    ],
                    selected: {selectedOutcome},
                    onSelectionChanged: (set) {
                      setModalState(() => selectedOutcome = set.first);
                    },
                  ),
                  const SizedBox(height: 12),
                  TextField(
                    controller: noteCtrl,
                    maxLength: 280,
                    maxLines: 2,
                    decoration: const InputDecoration(
                      labelText: 'Optional note for family',
                      hintText: 'Spoke on phone, she is okay.',
                    ),
                  ),
                ],
                const SizedBox(height: 14),
                if (errorMessage != null) ...[
                  Container(
                    width: double.infinity,
                    padding: const EdgeInsets.all(10),
                    decoration: BoxDecoration(
                      color: LookoutTheme.urgentBg,
                      borderRadius: BorderRadius.circular(12),
                      border: Border.all(
                        color: LookoutTheme.urgent.withValues(alpha: 0.3),
                      ),
                    ),
                    child: Text(
                      errorMessage!,
                      style: const TextStyle(
                        color: LookoutTheme.urgent,
                        fontSize: 12.5,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                  const SizedBox(height: 10),
                ],
                SizedBox(
                  width: double.infinity,
                  child: FilledButton(
                    onPressed: busy
                        ? null
                        : () async {
                            setModalState(() {
                              busy = true;
                              errorMessage = null;
                            });
                            try {
                              final res = demoController != null
                                  ? demoController.acknowledge(
                                      alertId: alert.id,
                                      uid: uid,
                                      displayName: displayName,
                                      outcome: alreadyHandledByOther
                                          ? null
                                          : selectedOutcome,
                                      note: alreadyHandledByOther
                                          ? null
                                          : noteCtrl.text,
                                    )
                                  : await repo
                                      .acknowledgeAlert(
                                        homeId: home.id,
                                        alertId: alert.id,
                                        uid: uid,
                                        displayName: displayName,
                                        outcome: alreadyHandledByOther
                                            ? null
                                            : selectedOutcome,
                                        note: alreadyHandledByOther
                                            ? null
                                            : noteCtrl.text,
                                      )
                                      .timeout(const Duration(seconds: 12));
                              if (!ctx.mounted) return;
                              Navigator.of(ctx).pop();
                              final msg = res.wasFirstAck
                                  ? 'Alert acknowledged.'
                                  : (res.updatedOwnOutcome
                                      ? 'Outcome updated.'
                                      : 'Already handled by ${res.alreadyHandledBy ?? "family"}. Marked seen.');
                              if (context.mounted) {
                                ScaffoldMessenger.of(context).showSnackBar(
                                  SnackBar(content: Text(msg)),
                                );
                              }
                            } catch (e) {
                              if (!ctx.mounted) return;
                              final raw = e.toString();
                              final friendly = raw.contains('permission-denied')
                                  ? 'Permission denied — make sure this account has Owner or Caregiver role (not Hub-only) in this home.'
                                  : 'Could not save: $raw';
                              setModalState(() {
                                busy = false;
                                errorMessage = friendly;
                              });
                            }
                          },
                    child: Text(busy
                        ? 'Saving...'
                        : (alreadyHandledByOther ? 'Mark as Seen' : 'Save')),
                  ),
                ),
              ],
            ),
          );
        },
      );
    },
  );
  noteCtrl.dispose();
}
