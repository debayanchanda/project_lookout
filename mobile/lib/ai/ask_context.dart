import '../models/timeline.dart';
import 'time_parse.dart';

class AskContextResult {
  const AskContextResult({
    required this.prompt,
    required this.estimatedTokens,
    required this.usedRollupsOnly,
    required this.overBudget,
    required this.includedNoteCount,
  });

  final String prompt;
  final int estimatedTokens;
  final bool usedRollupsOnly;
  final bool overBudget;
  final int includedNoteCount;
}

int estimateTokens(String text) => (text.length / 4).ceil();

/// Builds the exact CONTRACT.md §7.1 prompt format shared across Web, Android, and iOS.
AskContextResult buildAskContext({
  required String question,
  required List<NoteDoc> notes,
  required List<RollupDoc> rollups,
  required ParsedTimeRange range,
  required String homeTimezone,
  required int maxTokens,
  required DateTime now,
}) {
  final filteredNotes = notes
      .where((n) => n.untilAtMs >= range.fromMs && n.detectedAtMs <= range.toMs)
      .toList()
    ..sort((a, b) => a.detectedAtMs.compareTo(b.detectedAtMs));

  final filteredRollups = rollups
      .where((r) =>
          r.hourStartMs + 3600000 >= range.fromMs &&
          r.hourStartMs <= range.toMs)
      .toList()
    ..sort((a, b) => a.hourStartMs.compareTo(b.hourStartMs));

  final todayHeader = formatHomeDateHeader(now, homeTimezone);

  String compose({required bool includeNotes}) {
    final buf = StringBuffer()
      ..writeln('Home time zone: $homeTimezone. Today is $todayHeader.');

    if (includeNotes) {
      buf.writeln('Notes (time range | zone | activity | concern):');
      if (filteredNotes.isEmpty) {
        buf.writeln('(No notes recorded in this time range)');
      } else {
        for (final n in filteredNotes) {
          final start = formatHomeHhMm(n.detectedAtMs, homeTimezone);
          final end = formatHomeHhMm(n.untilAtMs, homeTimezone);
          final rangeStr = start == end ? start : '$start–$end';
          final zone = (n.zone == null || n.zone!.isEmpty) ? 'home' : n.zone!;
          final base = n.summary.isNotEmpty ? n.summary : n.activity;
          final extra = n.details?.toContextText() ?? '';
          final who = n.personName == null ? '' : '${n.personName}: ';
          final detail = extra.isEmpty ? '$who$base' : '$who$base ($extra)';
          buf.writeln('$rangeStr | $zone | $detail | ${n.concern}');
        }
      }
    }

    if (filteredRollups.isNotEmpty) {
      buf.writeln('Hourly summaries for earlier periods:');
      for (final r in filteredRollups) {
        final hhmm = formatHomeHhMm(r.hourStartMs, homeTimezone);
        buf.writeln('$hhmm | ${r.text}');
      }
    } else if (!includeNotes) {
      buf.writeln('Hourly summaries for earlier periods:');
      buf.writeln('(No hourly summaries available)');
    }

    buf
      ..writeln()
      ..writeln('Question: $question');
    return buf.toString();
  }

  final fullPrompt = compose(includeNotes: true);
  final fullTokens = estimateTokens(fullPrompt);
  if (fullTokens <= maxTokens) {
    return AskContextResult(
      prompt: fullPrompt,
      estimatedTokens: fullTokens,
      usedRollupsOnly: false,
      overBudget: false,
      includedNoteCount: filteredNotes.length,
    );
  }

  // Over token budget -> switch to rollups only.
  final rollupPrompt = compose(includeNotes: false);
  final rollupTokens = estimateTokens(rollupPrompt);
  return AskContextResult(
    prompt: rollupPrompt,
    estimatedTokens: rollupTokens,
    usedRollupsOnly: true,
    overBudget: rollupTokens > maxTokens,
    includedNoteCount: 0,
  );
}
