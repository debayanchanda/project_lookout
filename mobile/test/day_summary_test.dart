import 'dart:typed_data';
import 'package:flutter_test/flutter_test.dart';
import 'package:lookout_mobile/ai/day_summary.dart';
import 'package:lookout_mobile/ai/time_parse.dart';
import 'package:lookout_mobile/models/alert.dart';
import 'package:lookout_mobile/models/home.dart';
import 'package:lookout_mobile/models/timeline.dart';
import 'package:lookout_mobile/services/hybrid_ai_bridge.dart';

class _SummaryFakeBridge implements HybridAiPort {
  _SummaryFakeBridge(this.result);
  final HybridBridgeResult result;
  String? lastMode;
  String? lastPrompt;

  @override
  Future<AiAvailability> checkAvailability() async => const AiAvailability(
        platform: 'ios',
        onDeviceStatus: 'ready',
        reason: 'Ready',
        maxTokens: 3500,
      );

  @override
  Future<HybridBridgeResult> generateAsk({
    required String mode,
    required String systemInstruction,
    required String prompt,
    required String cloudModel,
    int timeoutMs = 15000,
  }) async {
    lastMode = mode;
    lastPrompt = prompt;
    return result;
  }

  @override
  Future<RuleCompileBridgeResult> compileRule({
    required String mode,
    required String systemInstruction,
    required String prompt,
    required String cloudModel,
    int timeoutMs = 15000,
  }) async =>
      const RuleCompileBridgeResult(
        ok: true,
        rawJson: '{}',
        source: 'on_device',
        latencyMs: 100,
      );

  @override
  Future<RuleCompileBridgeResult> detectZones({
    required Uint8List imageBytes,
    String mimeType = 'image/jpeg',
    required String prompt,
    required String cloudModel,
    String mode = 'prefer_on_device',
    int timeoutMs = 20000,
  }) async =>
      const RuleCompileBridgeResult(
        ok: true,
        rawJson: '{"zones":[]}',
        source: 'in_cloud',
        latencyMs: 100,
      );
}

void main() {
  setUpAll(() => ensureTimeZonesInitialized());

  test('DaySummariser builds prompt with alerts & notes and runs on-device first', () async {
    final now = DateTime.utc(2026, 11, 29, 10, 0);
    final lunchMs = DateTime.utc(2026, 11, 29, 7, 5).millisecondsSinceEpoch;
    final bridge = _SummaryFakeBridge(
      const HybridBridgeResult(
        ok: true,
        answer: 'Calm morning with lunch at 12:35. One fall alert was acknowledged.',
        noteTimes: ['12:35'],
        confidence: 'found',
        source: 'on_device',
        latencyMs: 520,
        modelName: 'apple_foundation_model',
      ),
    );

    final summariser = DaySummariser(
      bridge: bridge,
      cloudModel: 'gemini-3.8-flash',
      clock: () => now,
    );

    final res = await summariser.summarise(
      homeName: "Mum's Flat",
      homeTimezone: 'Asia/Kolkata',
      notes: [
        NoteDoc(
          id: 'n1',
          detectedAtMs: lunchMs,
          untilAtMs: lunchMs + 1200000,
          activity: 'eating lunch at the table',
          posture: 'sitting',
          zone: 'kitchen',
          concern: 'none',
          summary: 'eating lunch',
          source: 'on_device',
        ),
      ],
      rollups: const [],
      alerts: [
        AlertDoc(
          id: 'a1',
          type: 'fall',
          severity: 'urgent',
          status: 'acknowledged',
          title: 'Possible fall in the kitchen',
          contextLine: 'On floor',
          detectedAtMs: lunchMs,
          hasImage: false,
          escalationLevel: 0,
          ackOutcome: 'false_alarm',
        ),
      ],
    );

    expect(bridge.lastMode, 'prefer_on_device');
    expect(bridge.lastPrompt, contains('Possible fall in the kitchen'));
    expect(bridge.lastPrompt, contains('12:35'));
    expect(res.source, 'on_device');
    expect(res.sourceLabel, 'Summarised on this phone');
    expect(res.alertCount, 1);
    expect(res.openAlertCount, 0);
  });

  test('ContactDoc parses channels and verified flags safely', () {
    final c = ContactDoc.fromMap('c1', {
      'name': 'Priya',
      'role': 'main',
      'channels': {
        'email': 'priya@example.com',
        'telegramChatId': '12345',
        'pushUid': 'u1',
      },
      'verified': {'email': true, 'telegram': false},
    });
    expect(c.isMain, isTrue);
    expect(c.hasPush, isTrue);
    expect(c.hasTelegram, isTrue);
    expect(c.emailVerified, isTrue);
    expect(c.telegramVerified, isFalse);
  });
}
