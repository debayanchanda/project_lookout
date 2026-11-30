import 'home.dart';

class RouteStep {
  const RouteStep({
    required this.task,
    required this.route,
    required this.atMs,
    this.reason,
    this.result,
    this.latencyMs,
    this.imageBytes,
  });

  final String task;
  final String route;
  final int atMs;
  final String? reason;
  final String? result;
  final int? latencyMs;
  final int? imageBytes;

  factory RouteStep.fromMap(Map<String, dynamic> map) {
    return RouteStep(
      task: (map['task'] as String?) ?? 'unknown',
      route: (map['route'] as String?) ?? 'pose_only',
      atMs: dynamicToInt(map['at']) ?? 0,
      reason: map['reason'] as String?,
      result: map['result'] as String?,
      latencyMs: dynamicToInt(map['latencyMs']),
      imageBytes: dynamicToInt(map['imageBytes']),
    );
  }
}

class SeenEntry {
  const SeenEntry({
    required this.uid,
    required this.name,
    required this.atMs,
  });

  final String uid;
  final String name;
  final int atMs;

  factory SeenEntry.fromMap(Map<String, dynamic> map) {
    return SeenEntry(
      uid: (map['uid'] as String?) ?? '',
      name: (map['name'] as String?) ?? 'Family member',
      atMs: dynamicToInt(map['at']) ?? 0,
    );
  }
}

class AlertDoc {
  const AlertDoc({
    required this.id,
    required this.type,
    required this.severity,
    required this.status,
    required this.title,
    required this.contextLine,
    required this.detectedAtMs,
    required this.hasImage,
    required this.escalationLevel,
    this.zone,
    this.cameraId,
    this.cameraName,
    this.serverAt,
    this.decision,
    this.routeSteps = const [],
    this.ackBy,
    this.ackByName,
    this.ackAt,
    this.ackOutcome,
    this.ackNote,
    this.alsoSeenBy = const [],
    this.resolvedAtMs,
    this.resolvedReason,
    this.sentLate = false,
  });

  final String id;
  final String type;
  final String severity;
  final String status;
  final String title;
  final String contextLine;
  final String? zone;
  final String? cameraId;
  final String? cameraName;
  final int detectedAtMs;
  final DateTime? serverAt;
  final String? decision;
  final List<RouteStep> routeSteps;
  final bool hasImage;
  final int escalationLevel;
  final String? ackBy;
  final String? ackByName;
  final DateTime? ackAt;
  final String? ackOutcome;
  final String? ackNote;
  final List<SeenEntry> alsoSeenBy;
  final int? resolvedAtMs;
  final String? resolvedReason;
  final bool sentLate;

  bool get isOpen => status == 'open';
  bool get isUrgent => severity == 'urgent';
  bool get isAcknowledged => ackBy != null && ackBy!.isNotEmpty;

  /// True if flagged sentLate or serverAt lagged > 2 min behind detectedAt.
  bool get isEffectivelySentLate {
    if (sentLate) return true;
    final srv = serverAt;
    if (srv == null) return false;
    return srv.millisecondsSinceEpoch - detectedAtMs > 120000;
  }

  factory AlertDoc.fromMap(String id, Map<String, dynamic> map) {
    final routeRaw = map['route'];
    final stepsRaw = routeRaw is Map ? routeRaw['steps'] : null;
    final steps = stepsRaw is List
        ? stepsRaw
            .whereType<Map>()
            .map((s) => RouteStep.fromMap(Map<String, dynamic>.from(s)))
            .toList()
        : const <RouteStep>[];

    final seenRaw = map['alsoSeenBy'];
    final seen = seenRaw is List
        ? seenRaw
            .whereType<Map>()
            .map((s) => SeenEntry.fromMap(Map<String, dynamic>.from(s)))
            .toList()
        : const <SeenEntry>[];

    return AlertDoc(
      id: id,
      type: (map['type'] as String?) ?? 'rule',
      severity: (map['severity'] as String?) ?? 'check_in',
      status: (map['status'] as String?) ?? 'open',
      title: (map['title'] as String?) ?? 'Safety alert',
      contextLine: (map['contextLine'] as String?) ?? '',
      zone: map['zone'] as String?,
      cameraId: map['cameraId'] as String?,
      cameraName: map['cameraName'] as String?,
      detectedAtMs: dynamicToInt(map['detectedAt']) ?? 0,
      serverAt: timestampToDateTime(map['serverAt']),
      decision: map['decision'] as String?,
      routeSteps: steps,
      hasImage: (map['hasImage'] as bool?) ?? false,
      escalationLevel: dynamicToInt(map['escalationLevel']) ?? 0,
      ackBy: map['ackBy'] as String?,
      ackByName: map['ackByName'] as String?,
      ackAt: timestampToDateTime(map['ackAt']),
      ackOutcome: map['ackOutcome'] as String?,
      ackNote: map['ackNote'] as String?,
      alsoSeenBy: seen,
      resolvedAtMs: dynamicToInt(map['resolvedAt']),
      resolvedReason: map['resolvedReason'] as String?,
      sentLate: (map['sentLate'] as bool?) ?? false,
    );
  }
}

class AckResult {
  const AckResult({
    required this.wasFirstAck,
    required this.updatedOwnOutcome,
    this.alreadyHandledBy,
    this.alreadyHandledAt,
  });

  final bool wasFirstAck;
  final bool updatedOwnOutcome;
  final String? alreadyHandledBy;
  final DateTime? alreadyHandledAt;
}
