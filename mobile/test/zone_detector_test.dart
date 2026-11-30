import 'package:flutter_test/flutter_test.dart';
import 'package:lookout_mobile/ai/zone_detector.dart';

void main() {
  test('parseDetectedZonesJson converts Gemini 0..1000 boxes into HomeZones', () {
    const raw = '''
```json
{
  "zones": [
    {"name": "Bed", "type": "bed", "box_2d": [500, 50, 900, 600]},
    {"name": "TV", "type": "ignore", "box_2d": [390, 650, 560, 790]},
    {"name": "Doorway", "type": "exit", "box_2d": [80, 840, 800, 990]}
  ]
}
```
''';
    final zones = parseDetectedZonesJson(raw, nowMs: 1234);
    expect(zones, hasLength(3));
    expect(zones[0].name, 'Bed');
    expect(zones[0].type, 'bed');
    expect(zones[0].points, [
      [0.05, 0.5],
      [0.6, 0.5],
      [0.6, 0.9],
      [0.05, 0.9],
    ]);
    expect(zones[1].type, 'ignore');
    expect(zones[2].type, 'exit');
  });

  test('parseDetectedZonesJson deduplicates repeated names and ignores tiny boxes', () {
    const raw =
        '{"zones":[{"name":"Chair","type":"sofa","box_2d":[0.4,0.5,0.9,0.8]},{"name":"Chair","type":"sofa","box_2d":[0.5,0.0,0.95,0.2]},{"name":"Noise","type":"ignore","box_2d":[0.1,0.1,0.11,0.11]}]}';
    final zones = parseDetectedZonesJson(raw, nowMs: 42);
    expect(zones, hasLength(2));
    expect(zones[0].name, 'Chair');
    expect(zones[1].name, 'Chair 2');
  });
}
