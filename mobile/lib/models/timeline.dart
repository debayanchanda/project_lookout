import 'home.dart';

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
    this.builtIn = false,
  });

  final String id;
  final String text;
  final String humanSummary;
  final String state;
  final bool urgent;
  final int cooldownMin;
  final bool builtIn;

  factory RuleDoc.fromMap(String id, Map<String, dynamic> map) {
    return RuleDoc(
      id: id,
      text: (map['text'] as String?) ?? '',
      humanSummary:
          (map['humanSummary'] as String?) ?? (map['text'] as String?) ?? '',
      state: (map['state'] as String?) ?? 'active',
      urgent: (map['urgent'] as bool?) ?? false,
      cooldownMin: dynamicToInt(map['cooldownMin']) ?? 10,
      builtIn: (map['builtIn'] as bool?) ?? false,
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
