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
}
