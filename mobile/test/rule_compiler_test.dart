import 'package:flutter_test/flutter_test.dart';
import 'package:lookout_mobile/rules/rule_compiler.dart';

void main() {
  const zones = ['doorway', 'kitchen', 'sofa', 'bed', 'hallway'];

  group('RuleCompiler deterministic validation (§9.2 & §14.3)', () {
    test('accepts valid overnight doorway schedule and marks wrapsMidnight', () {
      final res = RuleCompiler.validateCompiledRule(
        parsed: {
          'clauses': [
            {
              'event_type': 'zone_entry',
              'zone_name': 'doorway',
              'schedule': {
                'all_day': false,
                'start_hhmm': '22:00',
                'end_hhmm': '06:00',
              },
              'duration_min': null,
              'visual_question': null,
            }
          ],
          'ambiguities': <String>[],
          'unsupported': <String>[],
          'human_summary':
              'Alert when someone enters the doorway between 22:00 and 06:00.',
        },
        originalText: 'doorway between 10 pm and 6 am',
        availableZones: zones,
        source: 'on_device',
        latencyMs: 420,
      );

      expect(res.canActivate, isTrue);
      expect(res.clauses.single.schedule.wrapsMidnight, isTrue);
    });

    test('flags unknown zone with ambiguity listing valid home zones', () {
      final res = RuleCompiler.validateCompiledRule(
        parsed: {
          'clauses': [
            {
              'event_type': 'zone_entry',
              'zone_name': 'porch',
              'schedule': {'all_day': true},
            }
          ],
          'ambiguities': <String>[],
          'unsupported': <String>[],
          'human_summary': 'Alert on porch entry',
        },
        originalText: 'enters the porch',
        availableZones: zones,
        source: 'on_device',
        latencyMs: 300,
      );

      expect(res.canActivate, isFalse);
      expect(res.ambiguities.join(' '), contains('porch'));
      expect(res.ambiguities.join(' '), contains('doorway'));
    });

    test('flags vague "at night" when no explicit hours provided', () {
      final res = RuleCompiler.validateCompiledRule(
        parsed: {
          'clauses': [
            {
              'event_type': 'zone_entry',
              'zone_name': 'kitchen',
              'schedule': {'all_day': true},
            }
          ],
          'ambiguities': <String>[],
          'unsupported': <String>[],
          'human_summary': 'Alert when someone enters the kitchen at night.',
        },
        originalText: 'Alert when someone enters the kitchen at night',
        availableZones: zones,
        source: 'on_device',
        latencyMs: 350,
      );

      expect(res.canActivate, isFalse);
      expect(res.ambiguities.join(' ').toLowerCase(), contains('night'));
    });

    test('rejects identity and medication requests deterministically', () {
      final res = RuleCompiler.validateCompiledRule(
        parsed: {
          'clauses': [
            {
              'event_type': 'person_present',
              'zone_name': 'kitchen',
              'schedule': {'all_day': true},
              'visual_question': 'Is it Mum taking pills?',
            }
          ],
          'ambiguities': <String>[],
          'unsupported': <String>[],
          'human_summary': 'Check Mum pills',
        },
        originalText: 'Let me know if it is Mum taking her pills',
        availableZones: zones,
        source: 'on_device',
        latencyMs: 280,
      );

      expect(res.canActivate, isFalse);
      expect(res.unsupported, isNotEmpty);
      expect(res.clauses, isEmpty);
    });

    test('requires duration_min in 5..720 for absence rules', () {
      final res = RuleCompiler.validateCompiledRule(
        parsed: {
          'clauses': [
            {
              'event_type': 'absence',
              'zone_name': null,
              'schedule': {'all_day': true},
              'duration_min': null,
            }
          ],
          'ambiguities': <String>[],
          'unsupported': <String>[],
          'human_summary': 'Alert on absence',
        },
        originalText: 'alert if not seen',
        availableZones: zones,
        source: 'on_device',
        latencyMs: 210,
      );

      expect(res.canActivate, isFalse);
      expect(res.ambiguities.join(' '), contains('5 and 720'));
    });
  });

  group('Area-aware counting rules', () {
    const areas = ['bathroom door', 'kitchen', 'sofa'];

    test('resolves loose area names and reports ambiguity', () {
      expect(resolveAreaName('Bathroom', areas).match, 'bathroom door');
      expect(resolveAreaName('the kitchens', areas).match, 'kitchen');
      final amb = resolveAreaName('door', ['bathroom door', 'front door']);
      expect(amb.match, isNull);
      expect(amb.candidates, ['bathroom door', 'front door']);
    });

    test('keeps counting clauses and maps "bathroom" to the drawn door', () {
      final res = RuleCompiler.validateCompiledRule(
        parsed: {
          'clauses': [
            {
              'event_type': 'left_through',
              'zone_name': 'bathroom',
              'schedule': {'all_day': false, 'start_hhmm': '22:00', 'end_hhmm': '06:00'},
              'duration_min': null,
              'visual_question': null,
              'activity_kind': null,
              'posture': null,
              'count': {'op': 'more_than', 'n': 4},
            }
          ],
          'ambiguities': <String>[],
          'unsupported': <String>[],
          'human_summary': 'Alert if more than 4 bathroom visits overnight.',
        },
        originalText: 'more than 4 bathroom visits between 10pm and 6am',
        availableZones: areas,
        source: 'on_device',
        latencyMs: 300,
      );
      expect(res.ambiguities, isEmpty);
      final c = res.clauses.single;
      expect(c.zoneName, 'bathroom door');
      expect(c.toMap()['count'], {'op': 'more_than', 'n': 4});
      expect(c.qualifiers.last, 'Alert when more than 4 each time window');
    });

    test('asks for a posture, an area, or a number when missing', () {
      final res = RuleCompiler.validateCompiledRule(
        parsed: {
          'clauses': [
            {'event_type': 'posture', 'posture': 'flying', 'schedule': {'all_day': true}},
            {'event_type': 'zone_dwell', 'schedule': {'all_day': true}, 'duration_min': 30},
            {'event_type': 'activity', 'activity_kind': 'reading', 'schedule': {'all_day': true},
              'count': {'op': 'at_least', 'n': null}},
          ],
          'ambiguities': <String>[],
          'unsupported': <String>[],
          'human_summary': '',
        },
        originalText: 'rules',
        availableZones: areas,
        source: 'on_device',
        latencyMs: 300,
      );
      expect(res.ambiguities.any((a) => a.startsWith('Which posture')), isTrue);
      expect(res.ambiguities.any((a) => a.startsWith('Which area')), isTrue);
      expect(res.ambiguities.any((a) => a.startsWith('What number')), isTrue);
    });
  });

  group('Unattended areas and AI-checked activities', () {
    test('keeps zone_empty and visual_check clauses and normalises the label', () {
      final res = RuleCompiler.validateCompiledRule(
        parsed: {
          'clauses': [
            {'event_type': 'zone_empty', 'zone_name': 'counter', 'schedule': {'all_day': true}, 'duration_min': 10},
            {'event_type': 'visual_check', 'schedule': {'all_day': true},
              'activity_kind': 'Watering Plants', 'visual_question': 'Is the person watering the plants?'},
          ],
          'ambiguities': <String>[],
          'unsupported': <String>[],
          'human_summary': 'x',
        },
        originalText: 'x',
        availableZones: const ['cashier counter'],
        source: 'on_device',
        latencyMs: 1,
      );
      expect(res.ambiguities, isEmpty);
      expect(res.clauses[0].zoneName, 'cashier counter');
      expect(res.clauses[0].eventDisplayLabel, 'Area unattended');
      expect(res.clauses[1].activityKind, 'watering_plants');
      expect(res.clauses[1].qualifiers.first, 'watering_plants'.replaceAll('_', ' '));
    });

    test('asks for a question and a duration when missing', () {
      final res = RuleCompiler.validateCompiledRule(
        parsed: {
          'clauses': [
            {'event_type': 'zone_empty', 'zone_name': 'cashier counter', 'schedule': {'all_day': true}},
            {'event_type': 'visual_check', 'schedule': {'all_day': true}, 'activity_kind': 'knitting'},
          ],
          'ambiguities': <String>[],
          'unsupported': <String>[],
          'human_summary': 'x',
        },
        originalText: 'x',
        availableZones: const ['cashier counter'],
        source: 'on_device',
        latencyMs: 1,
      );
      expect(res.ambiguities.any((a) => a.startsWith('After how many minutes')), isTrue);
      expect(res.ambiguities.any((a) => a.startsWith('What should the camera look for')), isTrue);
    });
  });
}
