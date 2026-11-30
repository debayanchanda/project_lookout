import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lookout_mobile/models/timeline.dart';
import 'package:lookout_mobile/rules/local_rules_store.dart';
import 'package:lookout_mobile/rules/rule_compiler.dart';
import 'package:lookout_mobile/services/hybrid_ai_bridge.dart';
import 'package:lookout_mobile/ui/screens/rules_screen.dart';

class _NoopBridge implements HybridAiPort {
  @override
  Future<AiAvailability> checkAvailability() async => const AiAvailability(
        platform: 'ios',
        onDeviceStatus: 'ready',
        reason: 'test',
        maxTokens: 3500,
      );

  @override
  Future<HybridBridgeResult> generateAsk({
    required String mode,
    required String systemInstruction,
    required String prompt,
    required String cloudModel,
    int timeoutMs = 15000,
  }) =>
      throw UnimplementedError();

  @override
  Future<RuleCompileBridgeResult> compileRule({
    required String mode,
    required String systemInstruction,
    required String prompt,
    required String cloudModel,
    int timeoutMs = 15000,
  }) =>
      throw UnimplementedError();

  @override
  Future<RuleCompileBridgeResult> detectZones({
    required Uint8List imageBytes,
    String mimeType = 'image/jpeg',
    required String prompt,
    required String cloudModel,
    String mode = 'prefer_on_device',
    int timeoutMs = 20000,
  }) =>
      throw UnimplementedError();
}

void main() {
  group('RuleDoc Firestore schema parity', () {
    test('parses nested compiled.human_summary and compiled.clauses from web Hub', () {
      final doc = RuleDoc.fromMap('rule-42', {
        'text': 'Count bathroom visits overnight',
        'compiled': {
          'human_summary': 'Alert if more than 4 bathroom visits between 22:00 and 06:00.',
          'clauses': [
            {
              'event_type': 'left_through',
              'zone_name': 'bathroom door',
              'schedule': {
                'all_day': false,
                'start_hhmm': '22:00',
                'end_hhmm': '06:00',
                'days': ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'],
              },
              'duration_min': null,
              'visual_question': null,
              'activity_kind': null,
              'posture': null,
              'count': {'op': 'more_than', 'n': 4},
              'person': 'Mom',
            },
          ],
          'ambiguities': <String>[],
          'unsupported': <String>[],
        },
        'state': 'active',
        'cooldownMin': 10,
        'urgent': true,
        'builtIn': false,
        'locked': false,
        'createdBy': 'uid_caregiver',
        'updatedAt': 1764500000000,
        'version': 3,
      });

      expect(
        doc.humanSummary,
        'Alert if more than 4 bathroom visits between 22:00 and 06:00.',
      );
      expect(doc.clauses, hasLength(1));
      expect(doc.clauses.single.eventType, 'left_through');
      expect(doc.clauses.single.zoneName, 'bathroom door');
      expect(doc.clauses.single.countOp, 'more_than');
      expect(doc.clauses.single.countN, 4);
      expect(doc.clauses.single.person, 'Mom');
      expect(doc.version, 3);
      expect(doc.createdBy, 'uid_caregiver');
      expect(doc.locked, isFalse);
    });

    test('serializes toFirestoreMap strictly matching firestore.rules validRule', () {
      const rule = RuleDoc(
        id: 'rule-100',
        text: 'Note when knitting',
        humanSummary: 'Make a note when someone is knitting.',
        clauses: [
          RuleClauseDraft(
            eventType: 'visual_check',
            schedule: RuleScheduleDraft(allDay: true),
            visualQuestion: 'Is the person knitting?',
            activityKind: 'Knitting 123!',
            countOp: 'track',
          ),
        ],
        state: 'active',
        urgent: false,
        cooldownMin: 0, // clamped to 1..1440 for firestore.rules
        createdBy: 'uid_1',
        updatedAtMs: 1764500000000,
        version: 1,
      );

      final map = rule.toFirestoreMap();
      expect(map['cooldownMin'], 1);
      expect(map['state'], 'active');
      expect(map['createdBy'], 'uid_1');
      final compiled = map['compiled'] as Map<String, dynamic>;
      expect(compiled['human_summary'], 'Make a note when someone is knitting.');
      final clause = (compiled['clauses'] as List).single as Map<String, dynamic>;
      // Must match firestore.rules ^[a-z_]{1,40}$ (no digits or symbols)
      expect(clause['activity_kind'], 'knitting');
      expect(clause['count'], {'op': 'track', 'n': null});
    });

    testWidgets('RulesScreen renders synced clause tags and supports toggle/delete', (tester) async {
      final toggled = <(String, bool)>[];
      final deleted = <String>[];
      final store = LocalRulesStore();
      final compiler = RuleCompiler(
        bridge: _NoopBridge(),
        cloudModel: 'gemini-3.8-flash',
      );
      const synced = RuleDoc(
        id: 'r_sync_1',
        text: 'Alert if doorway entered overnight',
        humanSummary: 'Alert when someone enters doorway 22:00–06:00.',
        clauses: [
          RuleClauseDraft(
            eventType: 'zone_entry',
            zoneName: 'doorway',
            schedule: RuleScheduleDraft(
              allDay: false,
              startHhMm: '22:00',
              endHhMm: '06:00',
            ),
          ),
        ],
        state: 'active',
        urgent: true,
        cooldownMin: 10,
      );

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: RulesScreen(
              compiler: compiler,
              localRulesStore: store,
              syncedRules: const [synced],
              onToggleSyncedRule: (r, active) async {
                toggled.add((r.id, active));
              },
              onDeleteSyncedRule: (r) async {
                deleted.add(r.id);
              },
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      final listScrollable = find.byType(Scrollable).first;
      await tester.scrollUntilVisible(
        find.text('Alert when someone enters doorway 22:00–06:00.'),
        300,
        scrollable: listScrollable,
      );
      expect(find.text('Enters area'), findsOneWidget);
      expect(find.text('doorway'), findsOneWidget);
      expect(find.text('Urgent'), findsOneWidget);

      await tester.tap(find.byType(Switch));
      await tester.pumpAndSettle();
      expect(toggled, [('r_sync_1', false)]);

      await tester.tap(find.byTooltip('Delete rule'));
      await tester.pumpAndSettle();
      expect(deleted, ['r_sync_1']);
    });
  });
}
