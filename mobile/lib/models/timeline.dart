import 'home.dart';
import 'rule.dart';
export 'rule.dart';

/// Optional structured observation data on a note (CONTRACT `NoteDetails`).
/// Unknown keys are ignored so newer hubs stay compatible.
class NoteDetails {
  const NoteDetails({
    this.trigger,
    this.stance,
    this.activityKind,
    this.confidence,
    this.evidence = const [],
    this.objects = const [],
    this.motion,
    this.peopleInView,
    this.postureSec = const {},
    this.updates,
  });

  final String? trigger;
  final String? stance;
  final String? activityKind;
  final String? confidence;
  final List<String> evidence;
  final List<String> objects;
  final String? motion;
  final int? peopleInView;
  final Map<String, int> postureSec;
  final int? updates;

  static NoteDetails? fromMap(Object? raw) {
    if (raw is! Map) return null;
    List<String> strings(Object? v) =>
        v is List ? v.whereType<String>().toList() : const <String>[];
    final posture = <String, int>{};
    final rawPosture = raw['postureSec'];
    if (rawPosture is Map) {
      rawPosture.forEach((k, v) {
        final n = dynamicToInt(v);
        if (k is String && n != null && n > 0) posture[k] = n;
      });
    }
    return NoteDetails(
      trigger: raw['trigger'] as String?,
      stance: raw['stance'] as String?,
      activityKind: raw['activityKind'] as String?,
      confidence: raw['confidence'] as String?,
      evidence: strings(raw['evidence']),
      objects: strings(raw['objects']),
      motion: raw['motion'] as String?,
      peopleInView: dynamicToInt(raw['peopleInView']),
      postureSec: posture,
      updates: dynamicToInt(raw['updates']),
    );
  }

  /// Same suffix as the web hub's `noteDetailText`, e.g.
  /// "cup in hand; sitting 40 min, standing 3 min; very still".
  String toContextText() {
    final parts = <String>[];
    if (evidence.isNotEmpty) parts.add(evidence.take(2).join('; '));
    final spans = postureSec.entries.where((e) => e.value >= 60).toList()
      ..sort((a, b) => b.value.compareTo(a.value));
    if (spans.length >= 2) {
      parts.add(spans
          .take(3)
          .map((e) => '${e.key} ${(e.value / 60).round()} min')
          .join(', '));
    }
    if (motion == 'still') parts.add('very still');
    if ((peopleInView ?? 0) >= 2) parts.add('$peopleInView people in view');
    return parts.join('; ');
  }
}

class NoteDoc {
  const NoteDoc({
    required this.id,
    required this.detectedAtMs,
    required this.untilAtMs,
    required this.activity,
    required this.posture,
    required this.concern,
    required this.summary,
    required this.source,
    this.zone,
    this.serverAt,
    this.latencyMs,
    this.simulated = false,
    this.details,
    this.personName,
  });

  final String id;
  final int detectedAtMs;
  final int untilAtMs;
  final DateTime? serverAt;
  final String activity;
  final String posture;
  final String? zone;
  final String concern;
  final String summary;
  final String source;
  final int? latencyMs;
  final bool simulated;
  final NoteDetails? details;

  /// Enrolled person recognized by face on the hub (e.g. "Mom"), when known.
  final String? personName;

  /// Activity text with observed details for AI contexts.
  String get activityWithDetails {
    final d = details?.toContextText() ?? '';
    final who = personName == null ? '' : '$personName: ';
    return d.isEmpty ? '$who$activity' : '$who$activity ($d)';
  }

  factory NoteDoc.fromMap(String id, Map<String, dynamic> map) {
    final det = dynamicToInt(map['detectedAt']) ?? 0;
    final until = dynamicToInt(map['untilAt']) ?? det;
    return NoteDoc(
      id: id,
      detectedAtMs: det,
      untilAtMs: until >= det ? until : det,
      serverAt: timestampToDateTime(map['serverAt']),
      activity: (map['activity'] as String?) ?? '',
      posture: (map['posture'] as String?) ?? 'unclear',
      zone: map['zone'] as String?,
      concern: (map['concern'] as String?) ?? 'none',
      summary: (map['summary'] as String?) ?? '',
      source: (map['source'] as String?) ?? 'pose_only',
      latencyMs: dynamicToInt(map['latencyMs']),
      simulated: (map['simulated'] as bool?) ?? false,
      details: NoteDetails.fromMap(map['details']),
      personName: (map['personName'] as String?)?.trim().isEmpty == true
          ? null
          : (map['personName'] as String?)?.trim(),
    );
  }
}

class RollupDoc {
  const RollupDoc({
    required this.id,
    required this.hourStartMs,
    required this.text,
    required this.source,
  });

  final String id;
  final int hourStartMs;
  final String text;
  final String source;

  factory RollupDoc.fromMap(String id, Map<String, dynamic> map) {
    return RollupDoc(
      id: id,
      hourStartMs: dynamicToInt(map['hourStart']) ?? 0,
      text: (map['text'] as String?) ?? '',
      source: (map['source'] as String?) ?? 'on_device',
    );
  }
}

class AnswerDoc {
  const AnswerDoc({
    required this.answer,
    required this.noteTimes,
    required this.confidence,
    required this.source,
    required this.latencyMs,
    required this.atMs,
    this.answeredBy = 'phone',
    this.escalationReason,
    this.modelName,
  });

  final String answer;
  final List<String> noteTimes;
  final String confidence;
  final String source;
  final int latencyMs;
  final int atMs;

  /// 'phone' | 'hub' | 'cloud' — used to render the exact CONTRACT §7 label.
  final String answeredBy;
  final String? escalationReason;
  final String? modelName;

  String get sourceLabel {
    switch (answeredBy) {
      case 'phone':
        return 'Answered on this phone';
      case 'hub':
        return 'Answered by the home computer';
      default:
        return 'Answered in the cloud';
    }
  }

  factory AnswerDoc.fromHubMap(Map<String, dynamic> map) {
    final rawTimes = map['noteTimes'];
    return AnswerDoc(
      answer: (map['answer'] as String?) ?? '',
      noteTimes: rawTimes is List
          ? rawTimes.whereType<String>().toList()
          : const <String>[],
      confidence: (map['confidence'] as String?) ?? 'not_found',
      source: (map['source'] as String?) ?? 'on_device',
      latencyMs: dynamicToInt(map['latencyMs']) ?? 0,
      atMs: dynamicToInt(map['at']) ?? DateTime.now().millisecondsSinceEpoch,
      answeredBy: 'hub',
    );
  }
}

class RuleDoc {
  const RuleDoc({
    required this.id,
    required this.text,
    required this.humanSummary,
    required this.state,
    required this.urgent,
    required this.cooldownMin,
    this.clauses = const [],
    this.ambiguities = const [],
    this.unsupported = const [],
    this.builtIn = false,
    this.locked = false,
    this.createdBy = '',
    this.updatedAtMs = 0,
    this.version = 1,
  });

  final String id;
  final String text;
  final String humanSummary;
  final List<RuleClauseDraft> clauses;
  final List<String> ambiguities;
  final List<String> unsupported;
  final String state;
  final bool urgent;
  final int cooldownMin;
  final bool builtIn;
  final bool locked;
  final String createdBy;
  final int updatedAtMs;
  final int version;

  bool get isActive => state == 'active';

  static List<String> _stringList(Object? raw) => raw is List
      ? raw
          .whereType<String>()
          .map((s) => s.trim())
          .where((s) => s.isNotEmpty)
          .toList()
      : const <String>[];

  static List<RuleClauseDraft> _clauseList(Object? raw) => raw is List
      ? raw
          .whereType<Map>()
          .map((m) => RuleClauseDraft.fromMap(Map<String, dynamic>.from(m)))
          .toList()
      : const <RuleClauseDraft>[];

  /// Serializes to the exact schema validated by `firestore.rules` (`validRule`).
  Map<String, dynamic> toFirestoreMap() {
    final safeText = text.trim();
    final clippedText =
        safeText.length > 500 ? safeText.substring(0, 500) : safeText;
    final safeSummary =
        humanSummary.trim().isNotEmpty ? humanSummary.trim() : clippedText;
    final clippedSummary =
        safeSummary.length > 500 ? safeSummary.substring(0, 500) : safeSummary;
    final safeId = id.trim();
    final clippedId = safeId.length > 128 ? safeId.substring(0, 128) : safeId;
    final safeCreatedBy = createdBy.trim();
    final clippedCreatedBy = safeCreatedBy.length > 128
        ? safeCreatedBy.substring(0, 128)
        : safeCreatedBy;

    List<String> clipStrings5(List<String> items) => items
        .map((s) => s.trim())
        .where((s) => s.isNotEmpty)
        .take(5)
        .map((s) => s.length > 200 ? s.substring(0, 200) : s)
        .toList();

    return {
      if (clippedId.isNotEmpty) 'id': clippedId,
      'text': clippedText.isNotEmpty ? clippedText : 'Custom rule',
      'compiled': {
        'clauses': clauses.take(4).map((c) => c.toMap()).toList(),
        'ambiguities': clipStrings5(ambiguities),
        'unsupported': clipStrings5(unsupported),
        'human_summary': clippedSummary,
      },
      'state': const {'draft', 'needs_clarification', 'active', 'paused', 'error'}
              .contains(state)
          ? state
          : 'draft',
      'cooldownMin': cooldownMin.clamp(1, 1440),
      'urgent': urgent,
      'builtIn': builtIn,
      'locked': locked,
      'createdBy': clippedCreatedBy,
      'updatedAt':
          updatedAtMs > 0 ? updatedAtMs : DateTime.now().millisecondsSinceEpoch,
      'version': version.clamp(1, 10000),
    };
  }

  factory RuleDoc.fromMap(String id, Map<String, dynamic> map) {
    final compiledRaw = map['compiled'];
    final compiled =
        compiledRaw is Map ? Map<String, dynamic>.from(compiledRaw) : null;
    final text = (map['text'] as String?) ?? '';
    final compiledSummary = (compiled?['human_summary'] as String?)?.trim();
    final legacySummary = (map['humanSummary'] as String?)?.trim();
    final summary = (compiledSummary != null && compiledSummary.isNotEmpty)
        ? compiledSummary
        : ((legacySummary != null && legacySummary.isNotEmpty)
            ? legacySummary
            : text);
    final clauses = _clauseList(compiled?['clauses'] ?? map['clauses']);
    final ambiguities = _stringList(compiled?['ambiguities']);
    final unsupported = _stringList(compiled?['unsupported']);

    return RuleDoc(
      id: id,
      text: text,
      humanSummary: summary,
      clauses: clauses,
      ambiguities: ambiguities,
      unsupported: unsupported,
      state: (map['state'] as String?) ?? 'active',
      urgent: (map['urgent'] as bool?) ?? false,
      cooldownMin: dynamicToInt(map['cooldownMin']) ?? 10,
      builtIn: (map['builtIn'] as bool?) ?? false,
      locked: (map['locked'] as bool?) ?? false,
      createdBy: (map['createdBy'] as String?) ?? '',
      updatedAtMs: dynamicToInt(map['updatedAt']) ??
          timestampToDateTime(map['updatedAt'])?.millisecondsSinceEpoch ??
          0,
      version: dynamicToInt(map['version']) ?? 1,
    );
  }
}

class AiAvailability {
  const AiAvailability({
    required this.platform,
    required this.onDeviceStatus,
    required this.reason,
    required this.maxTokens,
  });

  final String platform;
  final String onDeviceStatus;
  final String reason;
  final int maxTokens;

  bool get isReady => onDeviceStatus == 'ready';
}

class HybridBridgeResult {
  const HybridBridgeResult({
    required this.ok,
    required this.answer,
    required this.noteTimes,
    required this.confidence,
    required this.source,
    required this.latencyMs,
    this.modelName,
    this.escalationReason,
    this.error,
  });

  final bool ok;
  final String answer;
  final List<String> noteTimes;
  final String confidence;
  final String source;
  final int latencyMs;
  final String? modelName;
  final String? escalationReason;
  final String? error;
}
