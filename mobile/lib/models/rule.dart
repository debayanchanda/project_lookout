/// Shared rule schedule and clause models matching `contract/types.ts` and
/// `firestore.rules` (`validCompiled` / `validClause`).
class RuleScheduleDraft {
  const RuleScheduleDraft({
    required this.allDay,
    this.startHhMm,
    this.endHhMm,
    this.days = const ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'],
  });

  final bool allDay;
  final String? startHhMm;
  final String? endHhMm;
  final List<String> days;

  static const Set<String> validDays = {
    'mon',
    'tue',
    'wed',
    'thu',
    'fri',
    'sat',
    'sun',
  };

  bool get wrapsMidnight {
    if (allDay || startHhMm == null || endHhMm == null) return false;
    return startHhMm!.compareTo(endHhMm!) > 0;
  }

  String get displayLabel {
    if (allDay) return 'All day · ${_daysLabel(days)}';
    final s = startHhMm ?? '00:00';
    final e = endHhMm ?? '23:59';
    return '$s – $e · ${_daysLabel(days)}';
  }

  static String _daysLabel(List<String> days) {
    if (days.isEmpty || days.length >= 7) return 'Every day';
    const weekdays = {'mon', 'tue', 'wed', 'thu', 'fri'};
    const weekend = {'sat', 'sun'};
    final set = days.map((d) => d.toLowerCase()).toSet();
    if (set.length == 5 && set.containsAll(weekdays)) return 'Weekdays';
    if (set.length == 2 && set.containsAll(weekend)) return 'Weekends';
    return days
        .map((d) => d.substring(0, 1).toUpperCase() + d.substring(1))
        .join(', ');
  }

  Map<String, dynamic> toMap() {
    final cleanDays = days
        .map((d) => d.trim().toLowerCase())
        .where(validDays.contains)
        .toSet()
        .toList();
    final safeDays = cleanDays.isEmpty
        ? const ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
        : cleanDays.take(7).toList();
    return {
      'all_day': allDay,
      'start_hhmm': !allDay ? _clipNullable(startHhMm, 8) : null,
      'end_hhmm': !allDay ? _clipNullable(endHhMm, 8) : null,
      'days': safeDays,
    };
  }

  factory RuleScheduleDraft.fromMap(Map<String, dynamic>? map) {
    if (map == null) return const RuleScheduleDraft(allDay: true);
    final rawDays = map['days'];
    final days = rawDays is List && rawDays.isNotEmpty
        ? rawDays
            .whereType<String>()
            .map((d) => d.trim().toLowerCase())
            .where(validDays.contains)
            .toList()
        : const ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
    final start = (map['start_hhmm'] as String?)?.trim();
    final end = (map['end_hhmm'] as String?)?.trim();
    final cleanStart = (start != null && start.isNotEmpty) ? start : null;
    final cleanEnd = (end != null && end.isNotEmpty) ? end : null;
    final allDay =
        (map['all_day'] as bool?) ?? (cleanStart == null && cleanEnd == null);
    return RuleScheduleDraft(
      allDay: allDay,
      startHhMm: cleanStart,
      endHhMm: cleanEnd,
      days: days.isEmpty
          ? const ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
          : days,
    );
  }
}

class RuleClauseDraft {
  const RuleClauseDraft({
    required this.eventType,
    this.zoneName,
    required this.schedule,
    this.durationMin,
    this.visualQuestion,
    this.activityKind,
    this.posture,
    this.countOp,
    this.countN,
    this.person,
  });

  final String eventType;

  /// Only for this enrolled person (face recognition name); null = anyone.
  final String? person;
  final String? zoneName;
  final RuleScheduleDraft schedule;
  final int? durationMin;
  final String? visualQuestion;

  /// For event_type 'activity' or 'visual_check', e.g. 'eating_or_drinking'.
  final String? activityKind;

  /// For event_type 'posture', e.g. 'lying', 'reclining'.
  final String? posture;

  /// Counting: 'track' | 'more_than' | 'at_least' | 'fewer_than' (null = alert on each match).
  final String? countOp;
  final int? countN;

  String get eventDisplayLabel => switch (eventType) {
        'person_present' => 'Person present',
        'zone_entry' => 'Enters area',
        'zone_exit' => 'Leaves area',
        'possible_fall' => 'Possible fall',
        'help_gesture' => 'Help gesture',
        'absence' => 'Not seen (Absence)',
        'still_too_long' => 'No movement',
        'zone_dwell' => 'Stays in area',
        'left_through' => 'Goes through (out of view)',
        'arrived_through' => 'Comes back through',
        'activity' => 'Activity',
        'posture' => 'Posture',
        'zone_empty' => 'Area unattended',
        'visual_check' => 'AI-checked activity',
        _ => eventType.replaceAll('_', ' '),
      };

  /// Extra conditions as short phrases, e.g. ["lying", "120+ min", "Alert when more than 4 each day"].
  List<String> get qualifiers {
    final out = <String>[];
    if (person != null) out.add('only $person');
    if (activityKind != null) out.add(activityKind!.replaceAll('_', ' '));
    if (eventType == 'visual_check' && visualQuestion != null) {
      out.add('asks: “$visualQuestion”');
    }
    if (posture != null) out.add(posture!);
    if (durationMin != null) {
      out.add(eventType == 'left_through'
          ? 'not back within $durationMin min'
          : '$durationMin+ min');
    }
    final per = schedule.allDay ? 'each day' : 'each time window';
    switch (countOp) {
      case 'track':
        out.add('Count $per (no alert)');
      case 'more_than':
        out.add('Alert when more than $countN $per');
      case 'at_least':
        out.add('Alert at $countN $per');
      case 'fewer_than':
        out.add(
            'Alert if fewer than $countN by the end of ${schedule.allDay ? 'the day' : 'the window'}');
    }
    return out;
  }

  /// Serializes to the exact wire shape accepted by `firestore.rules` `validClause`.
  Map<String, dynamic> toMap() {
    final safeActivity = _sanitizeSnake(activityKind, 40);
    final safePosture = _sanitizeSnake(posture, 20);
    final safeDuration = durationMin?.clamp(1, 1440);
    final safeCount = countOp == null
        ? null
        : {
            'op': countOp,
            'n': countOp == 'track' ? null : countN?.clamp(0, 1000),
          };
    return {
      'event_type': eventType,
      'zone_name': _clipNullable(zoneName, 80),
      'schedule': schedule.toMap(),
      'duration_min': safeDuration,
      'visual_question': _clipNullable(visualQuestion, 200),
      'activity_kind': safeActivity,
      'posture': safePosture,
      'count': safeCount,
      'person': _clipNullable(person, 60),
    };
  }

  factory RuleClauseDraft.fromMap(Map<String, dynamic> map) {
    final schedRaw = map['schedule'];
    final rawActivity = (map['activity_kind'] as String?)?.trim().toLowerCase();
    final rawPosture = (map['posture'] as String?)?.trim().toLowerCase();
    return RuleClauseDraft(
      eventType: (map['event_type'] as String?) ?? 'person_present',
      zoneName: (map['zone_name'] as String?)?.trim().isEmpty == true
          ? null
          : (map['zone_name'] as String?)?.trim(),
      schedule: RuleScheduleDraft.fromMap(
        schedRaw is Map ? Map<String, dynamic>.from(schedRaw) : null,
      ),
      durationMin: (map['duration_min'] as num?)?.toInt(),
      visualQuestion:
          (map['visual_question'] as String?)?.trim().isEmpty == true
              ? null
              : (map['visual_question'] as String?)?.trim(),
      activityKind: (rawActivity != null && rawActivity.isNotEmpty)
          ? rawActivity
          : null,
      posture:
          (rawPosture != null && rawPosture.isNotEmpty) ? rawPosture : null,
      countOp: map['count'] is Map ? (map['count']['op'] as String?) : null,
      countN:
          map['count'] is Map ? (map['count']['n'] as num?)?.toInt() : null,
      person: (map['person'] as String?)?.trim().isEmpty == true
          ? null
          : (map['person'] as String?)?.trim(),
    );
  }
}

String? _clipNullable(String? raw, int maxLen) {
  final trimmed = raw?.trim();
  if (trimmed == null || trimmed.isEmpty) return null;
  return trimmed.length > maxLen ? trimmed.substring(0, maxLen) : trimmed;
}

/// Matches `firestore.rules` `^[a-z_]{1,40}$` / `^[a-z_]{1,20}$`.
String? _sanitizeSnake(String? raw, int maxLen) {
  final trimmed = raw?.trim().toLowerCase();
  if (trimmed == null || trimmed.isEmpty) return null;
  final cleaned = trimmed
      .replaceAll(RegExp(r'[^a-z]+'), '_')
      .replaceAll(RegExp(r'^_+|_+$'), '');
  if (cleaned.isEmpty) return null;
  return cleaned.length > maxLen ? cleaned.substring(0, maxLen) : cleaned;
}
