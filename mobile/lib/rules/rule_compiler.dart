import 'dart:convert';
import '../models/home.dart';
import '../services/hybrid_ai_bridge.dart';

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

  Map<String, dynamic> toMap() => {
        'all_day': allDay,
        if (!allDay && startHhMm != null) 'start_hhmm': startHhMm,
        if (!allDay && endHhMm != null) 'end_hhmm': endHhMm,
        'days': days,
      };

  factory RuleScheduleDraft.fromMap(Map<String, dynamic>? map) {
    if (map == null) return const RuleScheduleDraft(allDay: true);
    final rawDays = map['days'];
    final days = rawDays is List && rawDays.isNotEmpty
        ? rawDays.whereType<String>().map((d) => d.toLowerCase()).toList()
        : const ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
    final start = map['start_hhmm'] as String?;
    final end = map['end_hhmm'] as String?;
    final allDay = (map['all_day'] as bool?) ?? (start == null && end == null);
    return RuleScheduleDraft(
      allDay: allDay,
      startHhMm: start,
      endHhMm: end,
      days: days,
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
  });

  final String eventType;
  final String? zoneName;
  final RuleScheduleDraft schedule;
  final int? durationMin;
  final String? visualQuestion;

  String get eventDisplayLabel => switch (eventType) {
        'person_present' => 'Person present',
        'zone_entry' => 'Enters zone',
        'zone_exit' => 'Leaves zone',
        'possible_fall' => 'Possible fall',
        'help_gesture' => 'Help gesture',
        'absence' => 'Not seen (Absence)',
        'still_too_long' => 'No movement',
        _ => eventType.replaceAll('_', ' '),
      };

  Map<String, dynamic> toMap() => {
        'event_type': eventType,
        'zone_name': zoneName,
        'schedule': schedule.toMap(),
        'duration_min': durationMin,
        'visual_question': visualQuestion,
      };

  factory RuleClauseDraft.fromMap(Map<String, dynamic> map) {
    final schedRaw = map['schedule'];
    return RuleClauseDraft(
      eventType: (map['event_type'] as String?) ?? 'person_present',
      zoneName: (map['zone_name'] as String?)?.trim().isEmpty == true
          ? null
          : (map['zone_name'] as String?)?.trim(),
      schedule: RuleScheduleDraft.fromMap(
        schedRaw is Map ? Map<String, dynamic>.from(schedRaw) : null,
      ),
      durationMin: (map['duration_min'] as num?)?.toInt(),
      visualQuestion: (map['visual_question'] as String?)?.trim().isEmpty == true
          ? null
          : (map['visual_question'] as String?)?.trim(),
    );
  }
}

class CompiledRuleResult {
  const CompiledRuleResult({
    required this.originalText,
    required this.clauses,
    required this.ambiguities,
    required this.unsupported,
    required this.humanSummary,
    required this.source,
    required this.latencyMs,
    this.modelName,
    this.escalationReason,
    this.error,
  });

  final String originalText;
  final List<RuleClauseDraft> clauses;
  final List<String> ambiguities;
  final List<String> unsupported;
  final String humanSummary;
  final String source;
  final int latencyMs;
  final String? modelName;
  final String? escalationReason;
  final String? error;

  bool get canActivate =>
      error == null &&
      clauses.isNotEmpty &&
      ambiguities.isEmpty &&
      unsupported.isEmpty;

  Map<String, dynamic> toSchemaJson() => {
        'clauses': clauses.map((c) => c.toMap()).toList(),
        'ambiguities': ambiguities,
        'unsupported': unsupported,
        'human_summary': humanSummary,
      };

  Map<String, dynamic> toStorageMap() => {
        'originalText': originalText,
        'clauses': clauses.map((c) => c.toMap()).toList(),
        'ambiguities': ambiguities,
        'unsupported': unsupported,
        'humanSummary': humanSummary,
        'source': source,
        'latencyMs': latencyMs,
        'modelName': modelName,
      };

  factory CompiledRuleResult.fromStorageMap(Map<String, dynamic> map) {
    final rawClauses = map['clauses'] is List
        ? (map['clauses'] as List)
            .whereType<Map>()
            .map((m) => RuleClauseDraft.fromMap(Map<String, dynamic>.from(m)))
            .toList()
        : const <RuleClauseDraft>[];
    return CompiledRuleResult(
      originalText: (map['originalText'] as String?) ?? '',
      clauses: rawClauses,
      ambiguities: (map['ambiguities'] is List)
          ? (map['ambiguities'] as List).whereType<String>().toList()
          : const [],
      unsupported: (map['unsupported'] is List)
          ? (map['unsupported'] as List).whereType<String>().toList()
          : const [],
      humanSummary: (map['humanSummary'] as String?) ?? '',
      source: (map['source'] as String?) ?? 'on_device',
      latencyMs: (map['latencyMs'] as num?)?.toInt() ?? 0,
      modelName: map['modelName'] as String?,
    );
  }
}

class RuleCompiler {
  RuleCompiler({
    required this.bridge,
    required this.cloudModel,
  });

  final HybridAiPort bridge;
  final String cloudModel;

  static const List<String> defaultZones = [
    'doorway',
    'kitchen',
    'sofa',
    'bed',
    'hallway',
  ];

  static const Set<String> _validEvents = {
    'person_present',
    'zone_entry',
    'zone_exit',
    'possible_fall',
    'help_gesture',
    'absence',
    'still_too_long',
  };

  static final RegExp _hhmmRegex = RegExp(r'^([01]\d|2[0-3]):[0-5]\d$');

  static const String systemInstruction =
      'You compile a family caregiver\'s plain-English safety alert request into a structured JSON rule '
      'for a privacy-first home camera assistant.\n'
      'Allowed event_type values: person_present, zone_entry, zone_exit, possible_fall, help_gesture, absence, still_too_long.\n'
      'Rules:\n'
      '1. Use ONLY zone names from Available home zones (or null if unspecified).\n'
      '2. If a time window is vague (like "at night", "late", "in the morning") without exact hours, add a friendly question to ambiguities.\n'
      '3. Lookout does NOT identify specific individuals, verify medication/pills, listen for audio/shouting, or diagnose health/emotions. Do NOT invent a clause for those — explain why in unsupported.\n'
      '4. For absence or still_too_long, include duration_min (5..720) if stated, otherwise ask in ambiguities.\n'
      '5. If the request checks a visible object/action (e.g. "holding a box"), put a concise yes/no question in visual_question.\n'
      'Respond ONLY with JSON matching: '
      '{"clauses":[{"event_type":"zone_entry","zone_name":"doorway","schedule":{"all_day":false,"start_hhmm":"22:00","end_hhmm":"06:00","days":["mon","tue","wed","thu","fri","sat","sun"]},"duration_min":null,"visual_question":null}],"ambiguities":[],"unsupported":[],"human_summary":"Alert when..."}';

  Future<CompiledRuleResult> compile({
    required String ruleText,
    required List<String> availableZones,
    CompiledRuleResult? previousDraft,
    String? clarificationAnswer,
    bool proofModeOnDeviceOnly = false,
  }) async {
    final zones = availableZones.isEmpty ? defaultZones : availableZones;
    final prompt = buildPrompt(
      ruleText: ruleText,
      availableZones: zones,
      previousDraft: previousDraft,
      clarificationAnswer: clarificationAnswer,
    );

    final mode = proofModeOnDeviceOnly ? 'only_on_device' : 'prefer_on_device';
    final res = await bridge.compileRule(
      mode: mode,
      systemInstruction: systemInstruction,
      prompt: prompt,
      cloudModel: cloudModel,
    );

    if (!res.ok) {
      return CompiledRuleResult(
        originalText: ruleText,
        clauses: const [],
        ambiguities: const [],
        unsupported: const [],
        humanSummary: '',
        source: res.source,
        latencyMs: res.latencyMs,
        modelName: res.modelName,
        escalationReason: res.escalationReason,
        error: res.error ?? 'Could not compile rule right now.',
      );
    }

    final parsed = parseRawRuleJson(res.rawJson, originalText: ruleText);
    return validateCompiledRule(
      parsed: parsed,
      originalText: ruleText,
      clarificationAnswer: clarificationAnswer,
      availableZones: zones,
      source: res.source,
      latencyMs: res.latencyMs,
      modelName: res.modelName,
      escalationReason: res.escalationReason,
    );
  }

  static String buildPrompt({
    required String ruleText,
    required List<String> availableZones,
    CompiledRuleResult? previousDraft,
    String? clarificationAnswer,
  }) {
    final buf = StringBuffer()
      ..writeln('Available home zones: ${availableZones.join(", ")}')
      ..writeln('Caregiver request: "$ruleText"');

    if (previousDraft != null &&
        clarificationAnswer != null &&
        clarificationAnswer.trim().isNotEmpty) {
      buf
        ..writeln(
            'Previous compiled draft JSON: ${jsonEncode(previousDraft.toSchemaJson())}')
        ..writeln('Caregiver clarification: "${clarificationAnswer.trim()}"')
        ..writeln(
            'Update the rule incorporating the clarification and resolve answered ambiguities.');
    }
    return buf.toString();
  }

  static Map<String, dynamic> parseRawRuleJson(
    String raw, {
    required String originalText,
  }) {
    final cleaned = raw
        .trim()
        .replaceAll('```json', '')
        .replaceAll('```', '')
        .trim();
    final start = cleaned.indexOf('{');
    final end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        final decoded = jsonDecode(cleaned.substring(start, end + 1));
        if (decoded is Map<String, dynamic>) return decoded;
      } catch (_) {}
    }
    return {
      'clauses': <dynamic>[],
      'ambiguities': [
        'Could you rephrase with a room, activity, or time window?'
      ],
      'unsupported': <String>[],
      'human_summary': originalText,
    };
  }

  /// Deterministic code-side guardrails per design.md §9.2 & §14.3.
  static CompiledRuleResult validateCompiledRule({
    required Map<String, dynamic> parsed,
    required String originalText,
    String? clarificationAnswer,
    required List<String> availableZones,
    required String source,
    required int latencyMs,
    String? modelName,
    String? escalationReason,
  }) {
    final lowerCombined =
        '$originalText ${clarificationAnswer ?? ""}'.toLowerCase();
    final lowerZones = availableZones.map((z) => z.toLowerCase()).toSet();

    final ambiguities = <String>[
      if (parsed['ambiguities'] is List)
        ...(parsed['ambiguities'] as List)
            .whereType<String>()
            .map((s) => s.trim())
            .where((s) => s.isNotEmpty),
    ];
    final unsupported = <String>[
      if (parsed['unsupported'] is List)
        ...(parsed['unsupported'] as List)
            .whereType<String>()
            .map((s) => s.trim())
            .where((s) => s.isNotEmpty),
    ];

    void addUnsupported(String msg) {
      if (!unsupported.any((u) => u.toLowerCase() == msg.toLowerCase())) {
        unsupported.add(msg);
      }
    }

    if (RegExp(r'\b(pill|pills|medicine|medication|tablets|dose)\b')
        .hasMatch(lowerCombined)) {
      addUnsupported(
          'Lookout cannot reliably verify whether medication or pills were taken.');
    }
    if (RegExp(
            r'\b(shout|shouts|shouting|yell|scream|cry|crying|voice|audio|hear)\b')
        .hasMatch(lowerCombined)) {
      addUnsupported(
          'Lookout uses vision only and does not listen to audio or shouting.');
    }
    if (RegExp(
            r'\b(depressed|anxious|sad|angry|stroke|heart attack|fever|blood pressure|diagnos)\b')
        .hasMatch(lowerCombined)) {
      addUnsupported(
          'Lookout cannot diagnose medical conditions or infer emotions.');
    }
    if (RegExp(
            r'\b(identify|recognize|recognise|stranger|intruder|is it mum|is it mom|only mum|only mom|specifically mum)\b')
        .hasMatch(lowerCombined)) {
      addUnsupported(
          "Lookout doesn't identify specific individuals for privacy. You can alert on anyone in that zone instead.");
    }

    final rawClauses = parsed['clauses'] is List
        ? (parsed['clauses'] as List)
            .whereType<Map>()
            .map((m) => RuleClauseDraft.fromMap(Map<String, dynamic>.from(m)))
            .toList()
        : <RuleClauseDraft>[];

    final validClauses = <RuleClauseDraft>[];
    for (final c in rawClauses) {
      final eventType = _validEvents.contains(c.eventType)
          ? c.eventType
          : 'person_present';

      String? zoneName = c.zoneName;
      if (zoneName != null && !lowerZones.contains(zoneName.toLowerCase())) {
        ambiguities.add(
          "No zone called '$zoneName'. Pick one: ${availableZones.join(', ')}.",
        );
      }

      var sched = c.schedule;
      if (!sched.allDay) {
        final s = sched.startHhMm;
        final e = sched.endHhMm;
        if (s == null ||
            e == null ||
            !_hhmmRegex.hasMatch(s) ||
            !_hhmmRegex.hasMatch(e)) {
          ambiguities.add(
              'Please specify exact start and end times (e.g. 22:00 to 06:00).');
          sched = const RuleScheduleDraft(allDay: true);
        } else if (s == e) {
          ambiguities.add('Start time and end time cannot be the same ($s).');
        }
      }

      int? duration = c.durationMin;
      if (eventType == 'absence' || eventType == 'still_too_long') {
        if (duration == null) {
          ambiguities.add(
              'How many minutes should pass before alerting (between 5 and 720 min)?');
        } else if (duration < 5 || duration > 720) {
          ambiguities.add(
              'Duration must be between 5 and 720 minutes (got $duration min).');
        }
      }

      String? vq = c.visualQuestion;
      if (vq != null) {
        if (vq.length > 120) {
          vq = vq.substring(0, 120);
        }
        if (RegExp(
                r'\b(mum|mom|dad|identify|stranger|age|gender|ethnicity|race|depressed|pills|medication)\b',
                caseSensitive: false)
            .hasMatch(vq)) {
          addUnsupported(
              'Visual checks cannot ask about identity, demographics, medication, or medical diagnoses.');
          vq = null;
        }
      }

      validClauses.add(
        RuleClauseDraft(
          eventType: eventType,
          zoneName: zoneName,
          schedule: sched,
          durationMin: duration,
          visualQuestion: vq,
        ),
      );
    }

    if (validClauses.length > 3) {
      ambiguities.add(
          'This rule has ${validClauses.length} parts. Please split it into simpler rules (max 3 clauses).');
    }

    final hasVagueTime =
        RegExp(r'\b(at night|during the night|late at night|tonight)\b')
            .hasMatch(lowerCombined);
    final hasExplicitTime =
        RegExp(r'\b(\d{1,2}\s*(am|pm)|\d{2}:\d{2})\b').hasMatch(lowerCombined);
    if (hasVagueTime &&
        !hasExplicitTime &&
        validClauses.isNotEmpty &&
        validClauses.every((c) => c.schedule.allDay) &&
        ambiguities.isEmpty) {
      ambiguities
          .add("Which hours count as 'night' (for example, 22:00 to 06:00)?");
    }

    final finalClauses = unsupported.isNotEmpty && rawClauses.length <= 1
        ? <RuleClauseDraft>[]
        : validClauses;

    final summaryRaw = (parsed['human_summary'] as String?)?.trim() ?? '';
    final summary = summaryRaw.isNotEmpty
        ? summaryRaw
        : (finalClauses.isNotEmpty
            ? 'Alert on ${finalClauses.first.eventDisplayLabel.toLowerCase()}${finalClauses.first.zoneName != null ? " in ${finalClauses.first.zoneName}" : ""}.'
            : originalText);

    return CompiledRuleResult(
      originalText: originalText,
      clauses: finalClauses,
      ambiguities: ambiguities.toSet().toList(),
      unsupported: unsupported.toSet().toList(),
      humanSummary: summary,
      source: source,
      latencyMs: latencyMs,
      modelName: modelName,
      escalationReason: escalationReason,
    );
  }
}

List<String> zoneNamesFromHome(HomeDoc? home) {
  if (home == null || home.zones.isEmpty) return RuleCompiler.defaultZones;
  return home.zones
      .where((z) => z.type != 'ignore')
      .map((z) => z.name)
      .toList();
}
