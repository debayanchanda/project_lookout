import 'package:flutter_test/flutter_test.dart';
import 'package:lookout_mobile/models/timeline.dart';

void main() {
  test('parses note details and builds the same context suffix as the web hub', () {
    final note = NoteDoc.fromMap('n1', {
      'detectedAt': 1000,
      'untilAt': 2400000,
      'activity': 'eating or drinking',
      'posture': 'sitting',
      'concern': 'none',
      'summary': 'Eating or drinking in the kitchen.',
      'source': 'pose_only',
      'details': {
        'trigger': 'activity',
        'activityKind': 'eating_or_drinking',
        'confidence': 'likely',
        'evidence': ['cup in hand'],
        'objects': ['cup'],
        'motion': 'still',
        'peopleInView': 2,
        'postureSec': {'sitting': 2400, 'standing': 180, 'bending': 20},
        'updates': 3,
        'futureField': 'ignored',
      },
    });

    expect(note.details, isNotNull);
    expect(note.details!.confidence, 'likely');
    expect(note.details!.postureSec['sitting'], 2400);
    expect(
      note.details!.toContextText(),
      'cup in hand; sitting 40 min, standing 3 min; very still; 2 people in view',
    );
    expect(note.activityWithDetails,
        'eating or drinking (cup in hand; sitting 40 min, standing 3 min; very still; 2 people in view)');
  });

  test('notes without details are unchanged', () {
    final note = NoteDoc.fromMap('n2', {
      'detectedAt': 1000,
      'untilAt': 1000,
      'activity': 'sitting',
      'posture': 'sitting',
      'concern': 'none',
      'summary': 'Sitting.',
      'source': 'pose_only',
    });
    expect(note.details, isNull);
    expect(note.activityWithDetails, 'sitting');
  });
}
