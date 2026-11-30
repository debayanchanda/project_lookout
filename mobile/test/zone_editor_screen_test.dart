import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lookout_mobile/models/home.dart';
import 'package:lookout_mobile/models/home_camera.dart';
import 'package:lookout_mobile/models/timeline.dart';
import 'package:lookout_mobile/services/hybrid_ai_bridge.dart';
import 'package:lookout_mobile/ui/screens/zone_editor_screen.dart';

// Minimal valid 1x1 PNG so Image.memory decodes cleanly in widget tests.
final _tinyPng = base64Decode(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
);

class _FakeBridge implements HybridAiPort {
  final List<String> detectModes = [];

  @override
  Future<AiAvailability> checkAvailability() async => const AiAvailability(
        platform: 'ios',
        onDeviceStatus: 'unavailable',
        reason: 'test',
        maxTokens: 0,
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
  }) async {
    detectModes.add(mode);
    if (mode == 'only_on_device') {
      return const RuleCompileBridgeResult(
        ok: false,
        rawJson: '',
        source: 'blocked',
        latencyMs: 0,
        escalationReason: 'policy_blocked',
        error: "Cloud zone detection is disabled by this home's privacy settings.",
      );
    }
    return const RuleCompileBridgeResult(
      ok: true,
      rawJson:
          '{"zones":[{"name":"Bed","type":"bed","box_2d":[500,50,900,600]}]}',
      source: 'in_cloud',
      latencyMs: 12,
    );
  }
}

void main() {
  testWidgets(
    'shows synced camera chips, auto-fetches snapshots, and saves zones scoped per camera',
    (tester) async {
      final bedroom = HomeCamera.fromMap('bedroom', {
        'name': 'Bed Room',
        'stream': 'bedroom',
        'hubUrl': 'http://192.168.0.218:1984',
      })!;
      final living = HomeCamera.fromMap('living_room', {
        'name': 'Living Room',
        'stream': 'living_room',
        'hubUrl': 'http://192.168.0.218:1984',
      })!;

      final requestedUrls = <String>[];
      List<HomeZone>? savedZones;
      String? savedCameraId;

      await tester.pumpWidget(
        MaterialApp(
          home: ZoneEditorScreen(
            homeName: "Mum's Flat",
            cameras: Stream.value([bedroom, living]),
            initialZones: const [
              HomeZone(
                id: 'z-bed',
                name: 'Main Bed',
                type: 'bed',
                cameraId: 'bedroom',
                points: [
                  [0.1, 0.2],
                  [0.6, 0.2],
                  [0.6, 0.7],
                  [0.1, 0.7],
                ],
              ),
              HomeZone(
                id: 'z-sofa',
                name: 'Corner Sofa',
                type: 'sofa',
                cameraId: 'living_room',
                points: [
                  [0.2, 0.3],
                  [0.8, 0.3],
                  [0.8, 0.8],
                  [0.2, 0.8],
                ],
              ),
            ],
            bridge: _FakeBridge(),
            cloudModel: 'gemini-3.8-flash',
            snapshotFetcher: (uri) async {
              requestedUrls.add(uri.toString());
              return _tinyPng;
            },
            onSaveZones: (zones, cameraId) async {
              savedZones = zones;
              savedCameraId = cameraId;
            },
          ),
        ),
      );
      await tester.pumpAndSettle();

      // Manual snapshot URL input is hidden when synced cameras are available.
      expect(find.text('Camera Room (Wi-Fi Snapshot)'), findsOneWidget);
      expect(
        find.text('http://<HUB_IP>:1984/api/frame.jpeg?src=living_room'),
        findsNothing,
      );
      expect(requestedUrls, [
        'http://192.168.0.218:1984/api/frame.jpeg?src=bedroom',
      ]);

      final listScrollable = find.byType(Scrollable).first;

      // Only Bed Room zones are displayed initially.
      await tester.scrollUntilVisible(
        find.text('Bed Room Zones (1)'),
        300,
        scrollable: listScrollable,
      );
      expect(find.text('Bed Room Zones (1)'), findsOneWidget);
      expect(find.text('Main Bed'), findsOneWidget);
      expect(find.text('Corner Sofa'), findsNothing);

      // Scroll back up and switch to Living Room.
      await tester.drag(listScrollable, const Offset(0, 600));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Living Room'));
      await tester.pumpAndSettle();

      expect(requestedUrls.last,
          'http://192.168.0.218:1984/api/frame.jpeg?src=living_room');
      await tester.scrollUntilVisible(
        find.text('Living Room Zones (1)'),
        300,
        scrollable: listScrollable,
      );
      expect(find.text('Living Room Zones (1)'), findsOneWidget);
      expect(find.text('Corner Sofa'), findsOneWidget);
      expect(find.text('Main Bed'), findsNothing);

      // Saving persists only the selected camera's zones with its cameraId.
      await tester.tap(find.text('Save'));
      await tester.pumpAndSettle();

      expect(savedCameraId, 'living_room');
      expect(savedZones?.map((z) => z.id).toList(), ['z-sofa']);
    },
  );

  testWidgets(
    'enforces strictLocal by disabling cloud confirmation and passing only_on_device',
    (tester) async {
      final bridge = _FakeBridge();
      final bedroom = HomeCamera.fromMap('bedroom', {
        'name': 'Bed Room',
        'stream': 'bedroom',
        'hubUrl': 'http://192.168.0.218:1984',
      })!;

      await tester.pumpWidget(
        MaterialApp(
          home: ZoneEditorScreen(
            homeName: "Mum's Flat",
            cameras: Stream.value([bedroom]),
            initialZones: const [],
            homeSettings: const HomeSettings(
              cloudFramesAllowed: true,
              strictLocal: true,
            ),
            bridge: bridge,
            cloudModel: 'gemini-3.8-flash',
            snapshotFetcher: (_) async => _tinyPng,
            onSaveZones: (_, _) async {},
          ),
        ),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.text('Auto-detect AI'));
      await tester.pumpAndSettle();

      expect(find.text('Review snapshot before AI detection'), findsOneWidget);
      expect(
        find.text('Cloud confirmation is off in Strict local AI.'),
        findsOneWidget,
      );

      final checkbox = tester.widget<CheckboxListTile>(
        find.byType(CheckboxListTile),
      );
      expect(checkbox.value, isFalse);
      expect(checkbox.onChanged, isNull);

      await tester.tap(find.text('Detect zones'));
      await tester.pumpAndSettle();

      expect(bridge.detectModes, ['only_on_device']);
    },
  );

  testWidgets(
    'requires explicit confirmation before sending snapshot to cloud when allowed',
    (tester) async {
      final bridge = _FakeBridge();
      final bedroom = HomeCamera.fromMap('bedroom', {
        'name': 'Bed Room',
        'stream': 'bedroom',
        'hubUrl': 'http://192.168.0.218:1984',
      })!;

      await tester.pumpWidget(
        MaterialApp(
          home: ZoneEditorScreen(
            homeName: "Mum's Flat",
            cameras: Stream.value([bedroom]),
            initialZones: const [],
            homeSettings: const HomeSettings(
              cloudFramesAllowed: true,
              strictLocal: false,
            ),
            bridge: bridge,
            cloudModel: 'gemini-3.8-flash',
            snapshotFetcher: (_) async => _tinyPng,
            onSaveZones: (_, _) async {},
          ),
        ),
      );
      await tester.pumpAndSettle();

      // Cancel sends nothing.
      await tester.tap(find.text('Auto-detect AI'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Cancel'));
      await tester.pumpAndSettle();
      expect(bridge.detectModes, isEmpty);

      // Confirm with cloud allowed sends prefer_on_device and applies detected zones.
      await tester.tap(find.text('Auto-detect AI'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Detect zones'));
      await tester.pumpAndSettle();

      expect(bridge.detectModes, ['prefer_on_device']);
      expect(find.textContaining('Detected 1 zones'), findsOneWidget);
    },
  );

  testWidgets(
    'blocks snapshots and AI detection while Privacy Mode is active',
    (tester) async {
      final bridge = _FakeBridge();
      final bedroom = HomeCamera.fromMap('bedroom', {
        'name': 'Bed Room',
        'stream': 'bedroom',
        'hubUrl': 'http://192.168.0.218:1984',
      })!;
      var fetchCount = 0;

      await tester.pumpWidget(
        MaterialApp(
          home: ZoneEditorScreen(
            homeName: "Mum's Flat",
            cameras: Stream.value([bedroom]),
            initialZones: const [],
            privacyUntil: DateTime.now().add(const Duration(minutes: 15)),
            bridge: bridge,
            cloudModel: 'gemini-3.8-flash',
            snapshotFetcher: (_) async {
              fetchCount++;
              return _tinyPng;
            },
            onSaveZones: (_, _) async {},
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(fetchCount, 0);
      expect(bridge.detectModes, isEmpty);
      expect(find.textContaining('Privacy Mode is active'), findsOneWidget);
    },
  );
}
