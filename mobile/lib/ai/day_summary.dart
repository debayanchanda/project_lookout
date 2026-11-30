import '../models/alert.dart';
import '../models/timeline.dart';
import '../services/hybrid_ai_bridge.dart';
import 'time_parse.dart';

class DaySummaryResult {
  const DaySummaryResult({
    required this.summaryText,
    required this.noteTimes,
    required this.source,
    required this.latencyMs,
    required this.alertCount,
    required this.openAlertCount,
    required this.noteCount,
    this.modelName,
    this.escalationReason,
    this.error,
  });

  final String summaryText;
  final List<String> noteTimes;
  final String source;
  final int latencyMs;
  final int alertCount;
  final int openAlertCount;
  final int noteCount;
  final String? modelName;
  final String? escalationReason;
  final String? error;

  String get sourceLabel => source == 'on_device'
      ? 'Summarised on this phone'
      : (source == 'in_cloud'
          ? 'Summarised in the cloud'
          : 'Summary unavailable');
}

/// 1-Tap Daily Caregiver Brief generator (design.md §9.4).
/// Runs on-device first via HybridAIBridge (Apple Foundation Models / Gemini Nano 4)
/// with automatic Cloud Gemini fallback via Firebase AI Logic.
class DaySummariser {
  DaySummariser({
    required this.bridge,
    required this.cloudModel,
    DateTime Function()? clock,
  }) : _clock = clock ?? DateTime.now;

  final HybridAiPort bridge;
  final String cloudModel;
  final DateTime Function() _clock;

  static const String systemInstruction =
      "You write a brief, calm caregiver shift summary of an older parent's day using ONLY the provided notes and alerts. "
      'Mention key routine highlights (meals, rest, movement), any gaps when no one was seen, and any alerts with their status. '
      'Never guess medical facts, diagnoses, or emotions. Be warm, concise (<= 60 words), and factual. Answer in English. '
      'Respond with JSON: {"answer":"<=60 words","noteTimes":["HH:MM"],"confidence":"found|partial|not_found"}.';

  static String buildSummaryPrompt({
    required String homeName,
    required String homeTimezone,
    required List<NoteDoc> notes,
    required List<RollupDoc> rollups,
    required List<AlertDoc> alerts,
    required DateTime now,
  }) {
    final sortedNotes = [...notes]
      ..sort((a, b) => a.detectedAtMs.compareTo(b.detectedAtMs));
    final dateStr = formatHomeDateHeader(now, homeTimezone);

    final buf = StringBuffer()
      ..writeln('Home: $homeName ($homeTimezone). Date: $dateStr.')
      ..writeln('Alerts today:');
    if (alerts.isEmpty) {
      buf.writeln('- None');
    } else {
      for (final a in alerts.take(8)) {
        final hhmm = formatHomeHhMm(a.detectedAtMs, homeTimezone);
        final outcome = a.ackOutcome != null ? ', outcome: ${a.ackOutcome}' : '';
        buf.writeln('- $hhmm | ${a.title} | status: ${a.status}$outcome');
      }
    }

    buf.writeln('Activity notes:');
    if (sortedNotes.isEmpty && rollups.isEmpty) {
      buf.writeln('- No notes recorded yet today.');
    } else if (sortedNotes.length <= 25) {
      for (final n in sortedNotes) {
        final s = formatHomeHhMm(n.detectedAtMs, homeTimezone);
        final e = formatHomeHhMm(n.untilAtMs, homeTimezone);
        final range = s == e ? s : '$s–$e';
        buf.writeln('- $range | ${n.zone ?? "home"} | ${n.activityWithDetails} | concern: ${n.concern}');
      }
    } else {
      for (final r in rollups) {
        final hhmm = formatHomeHhMm(r.hourStartMs, homeTimezone);
        buf.writeln('- $hhmm | ${r.text}');
      }
    }

    buf
      ..writeln()
      ..writeln('Write a brief, reassuring daily caregiver summary.');
    return buf.toString();
  }

  Future<DaySummaryResult> summarise({
    required String homeName,
    required String homeTimezone,
    required List<NoteDoc> notes,
    required List<RollupDoc> rollups,
    required List<AlertDoc> alerts,
    bool proofModeOnDeviceOnly = false,
  }) async {
    final prompt = buildSummaryPrompt(
      homeName: homeName,
      homeTimezone: homeTimezone,
      notes: notes,
      rollups: rollups,
      alerts: alerts,
      now: _clock(),
    );

    final openCount = alerts.where((a) => a.isOpen).length;
    final res = await bridge.generateAsk(
      mode: proofModeOnDeviceOnly ? 'only_on_device' : 'prefer_on_device',
      systemInstruction: systemInstruction,
      prompt: prompt,
      cloudModel: cloudModel,
    );

    if (res.ok && res.answer.isNotEmpty) {
      return DaySummaryResult(
        summaryText: res.answer,
        noteTimes: res.noteTimes,
        source: res.source,
        latencyMs: res.latencyMs,
        alertCount: alerts.length,
        openAlertCount: openCount,
        noteCount: notes.length,
        modelName: res.modelName,
        escalationReason: res.escalationReason,
      );
    }

    return DaySummaryResult(
      summaryText:
          'Could not generate summary right now (${res.error ?? "unavailable"}).',
      noteTimes: const [],
      source: 'blocked',
      latencyMs: res.latencyMs,
      alertCount: alerts.length,
      openAlertCount: openCount,
      noteCount: notes.length,
      escalationReason: res.escalationReason ?? 'no_on_device',
      error: res.error,
    );
  }
}
