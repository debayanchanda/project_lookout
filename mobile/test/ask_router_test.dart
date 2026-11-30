import 'dart:typed_data';
import 'package:flutter_test/flutter_test.dart';
import 'package:lookout_mobile/ai/ask_context.dart';
import 'package:lookout_mobile/ai/ask_router.dart';
import 'package:lookout_mobile/ai/time_parse.dart';
import 'package:lookout_mobile/models/alert.dart';
import 'package:lookout_mobile/models/home.dart';
import 'package:lookout_mobile/models/timeline.dart';
import 'package:lookout_mobile/services/hybrid_ai_bridge.dart';

class _FakeBridge implements HybridAiPort {
  _FakeBridge({this.onDeviceResult});

  final HybridBridgeResult? onDeviceResult;
  final List<String> calledModes = [];

  @override
  Future<AiAvailability> checkAvailability() async {
    return const AiAvailability(
      platform: 'ios',
      onDeviceStatus: 'ready',
      reason: 'Ready',
      maxTokens: 3500,
    );
  }

  @override
  Future<HybridBridgeResult> generateAsk({
    required String mode,
    required String systemInstruction,
    required String prompt,
    required String cloudModel,
    int timeoutMs = 15000,
  }) async {
    calledModes.add(mode);
    if (mode == 'only_on_device') {
      return onDeviceResult ??
          const HybridBridgeResult(
            ok: false,
            answer: '',
            noteTimes: [],
            confidence: 'not_found',
            source: 'on_device',
            latencyMs: 50,
            escalationReason: 'no_on_device',
            error: 'unavailable',
          );
    }
    return const HybridBridgeResult(
      ok: true,
      answer: 'Cloud answer at 12:35.',
      noteTimes: ['12:35'],
      confidence: 'found',
      source: 'in_cloud',
      latencyMs: 900,
      modelName: 'gemini-3.8-flash',
    );
  }

  @override
  Future<RuleCompileBridgeResult> compileRule({
    required String mode,
    required String systemInstruction,
    required String prompt,
    required String cloudModel,
    int timeoutMs = 15000,
  }) async {
    return const RuleCompileBridgeResult(
      ok: true,
      rawJson: '{}',
      source: 'on_device',
      latencyMs: 200,
    );
  }

  @override
  Future<RuleCompileBridgeResult> detectZones({
    required Uint8List imageBytes,
    String mimeType = 'image/jpeg',
    required String prompt,
    required String cloudModel,
    String mode = 'prefer_on_device',
    int timeoutMs = 20000,
  }) async {
    return const RuleCompileBridgeResult(
      ok: true,
      rawJson: '{"zones":[]}',
      source: 'in_cloud',
      latencyMs: 200,
    );
  }
}

void main() {
  setUpAll(() {
    ensureTimeZonesInitialized();
  });

  group('Time parsing & home timezone formatting', () {
    test('parses "this morning" in Asia/Kolkata as 06:00-12:00 local', () {
      // 2026-11-29 15:00 IST = 09:30 UTC
      final now = DateTime.utc(2026, 11, 29, 9, 30);
      final range = parseTimeRange('Anything unusual this morning?', now, 'Asia/Kolkata');
      expect(range.defaulted, isFalse);
      expect(formatHomeHhMm(range.fromMs, 'Asia/Kolkata'), '06:00');
      expect(formatHomeHhMm(range.toMs, 'Asia/Kolkata'), '12:00');
    });

    test('parses "last night" spanning midnight', () {
      final now = DateTime.utc(2026, 11, 29, 9, 30);
      final range = parseTimeRange('How was last night?', now, 'Asia/Kolkata');
      expect(range.defaulted, isFalse);
      expect(formatHomeHhMm(range.fromMs, 'Asia/Kolkata'), '22:00');
      expect(formatHomeHhMm(range.toMs, 'Asia/Kolkata'), '07:00');
      expect(range.toMs > range.fromMs, isTrue);
    });

    test('appends "home time" when device offset differs', () {
      final ts = DateTime.utc(2026, 11, 29, 8, 32).millisecondsSinceEpoch;
      final str = formatHomeTime(
        ts,
        'Asia/Kolkata',
        deviceUtcOffset: Duration.zero,
      );
      expect(str, '14:02 home time');
    });
  });

  group('Ask context builder', () {
    test('formats notes per CONTRACT §7.1 and falls back to rollups over budget', () {
      final now = DateTime.utc(2026, 11, 29, 10, 0);
      final range = parseTimeRange('today', now, 'Asia/Kolkata');
      final lunchStart = DateTime.utc(2026, 11, 29, 7, 5).millisecondsSinceEpoch; // 12:35 IST
      final lunchEnd = DateTime.utc(2026, 11, 29, 7, 28).millisecondsSinceEpoch; // 12:58 IST

      final notes = [
        NoteDoc(
          id: 'n1',
          detectedAtMs: lunchStart,
          untilAtMs: lunchEnd,
          activity: 'eating at the table',
          posture: 'sitting',
          zone: 'kitchen',
          concern: 'none',
          summary: 'eating at the table',
          source: 'on_device',
        ),
      ];
      final rollups = [
        RollupDoc(
          id: '2026112908',
          hourStartMs: DateTime.utc(2026, 11, 29, 2, 30).millisecondsSinceEpoch,
          text: 'Up and about, made breakfast.',
          source: 'on_device',
        ),
      ];

      final ctx = buildAskContext(
        question: 'When did she last eat?',
        notes: notes,
        rollups: rollups,
        range: range,
        homeTimezone: 'Asia/Kolkata',
        maxTokens: 3500,
        now: now,
      );
      expect(ctx.usedRollupsOnly, isFalse);
      expect(ctx.overBudget, isFalse);
      expect(ctx.prompt, contains('12:35–12:58 | kitchen | eating at the table | none'));
      expect(ctx.prompt, contains('08:00 | Up and about, made breakfast.'));

      // Tiny token budget triggers rollup fallback.
      final tinyCtx = buildAskContext(
        question: 'When did she last eat?',
        notes: notes,
        rollups: rollups,
        range: range,
        homeTimezone: 'Asia/Kolkata',
        maxTokens: 50,
        now: now,
      );
      expect(tinyCtx.usedRollupsOnly, isTrue);
    });
  });

  group('3-tier AskRouter', () {
    test('prefers on-device on phone when available', () async {
      final bridge = _FakeBridge(
        onDeviceResult: const HybridBridgeResult(
          ok: true,
          answer: 'She ate at 12:35 in the kitchen.',
          noteTimes: ['12:35'],
          confidence: 'found',
          source: 'on_device',
          latencyMs: 420,
          modelName: 'apple_foundation_model',
        ),
      );
      var hubCalled = false;
      final router = AskRouter(
        bridge: bridge,
        cloudModel: 'gemini-3.8-flash',
        maxOnDeviceTokens: 3500,
        hubTimeoutSec: 8,
        sendHubAsk: ({
          required question,
          required rangeStartMs,
          required rangeEndMs,
          required timeout,
        }) async {
          hubCalled = true;
          return null;
        },
      );

      final ans = await router.ask(
        question: 'When did she last eat?',
        notes: const [],
        rollups: const [],
        homeTimezone: 'Asia/Kolkata',
      );
      expect(ans.answeredBy, 'phone');
      expect(ans.source, 'on_device');
      expect(ans.sourceLabel, 'Answered on this phone');
      expect(hubCalled, isFalse);
      expect(bridge.calledModes, ['only_on_device']);
    });

    test('skips offline Hub immediately and falls back to cloud', () async {
      final now = DateTime.utc(2026, 11, 29, 10, 0);
      final bridge = _FakeBridge();
      var hubCalled = false;
      final router = AskRouter(
        bridge: bridge,
        cloudModel: 'gemini-3.8-flash',
        maxOnDeviceTokens: 3500,
        hubTimeoutSec: 8,
        clock: () => now,
        sendHubAsk: ({
          required question,
          required rangeStartMs,
          required rangeEndMs,
          required timeout,
        }) async {
          hubCalled = true;
          return null;
        },
      );

      final offlineHub = HubStatusDoc(
        lastBeatAt: now.subtract(const Duration(minutes: 5)),
        hubId: 'hub1',
        state: 'monitoring',
        camera: 'ok',
        aiText: 'ready',
        aiImage: 'ready',
        fps: 15,
        version: '0.1.0',
      );

      final ans = await router.ask(
        question: 'When did she last eat?',
        notes: const [],
        rollups: const [],
        homeTimezone: 'Asia/Kolkata',
        hubStatus: offlineHub,
      );
      expect(hubCalled, isFalse);
      expect(ans.answeredBy, 'cloud');
      expect(ans.source, 'in_cloud');
      expect(ans.escalationReason, 'no_on_device');
    });

    test('uses online Hub before cloud when on-device unavailable', () async {
      final now = DateTime.utc(2026, 11, 29, 10, 0);
      final bridge = _FakeBridge();
      final router = AskRouter(
        bridge: bridge,
        cloudModel: 'gemini-3.8-flash',
        maxOnDeviceTokens: 3500,
        hubTimeoutSec: 8,
        clock: () => now,
        sendHubAsk: ({
          required question,
          required rangeStartMs,
          required rangeEndMs,
          required timeout,
        }) async {
          return AnswerDoc(
            answer: 'Hub saw lunch at 12:35.',
            noteTimes: const ['12:35'],
            confidence: 'found',
            source: 'on_device',
            latencyMs: 600,
            atMs: now.millisecondsSinceEpoch,
            answeredBy: 'hub',
          );
        },
      );

      final onlineHub = HubStatusDoc(
        lastBeatAt: now.subtract(const Duration(seconds: 20)),
        hubId: 'hub1',
        state: 'monitoring',
        camera: 'ok',
        aiText: 'ready',
        aiImage: 'ready',
        fps: 15,
        version: '0.1.0',
      );

      final ans = await router.ask(
        question: 'When did she last eat?',
        notes: const [],
        rollups: const [],
        homeTimezone: 'Asia/Kolkata',
        hubStatus: onlineHub,
      );
      expect(ans.answeredBy, 'hub');
      expect(ans.sourceLabel, 'Answered by the home computer');
      expect(bridge.calledModes, ['only_on_device']);
    });
  });

  group('AlertDoc model', () {
    test('tolerates missing optional fields and detects sentLate', () {
      final detected = DateTime.utc(2026, 11, 29, 8, 0).millisecondsSinceEpoch;
      final server = DateTime.utc(2026, 11, 29, 8, 5);
      final alert = AlertDoc.fromMap('a1', {
        'type': 'fall',
        'severity': 'urgent',
        'status': 'open',
        'title': 'Possible fall in the kitchen',
        'contextLine': 'On the floor',
        'detectedAt': detected,
        'serverAt': server,
        'hasImage': false,
        'escalationLevel': 0,
        'unknownFutureField': {'foo': 'bar'},
      });
      expect(alert.isOpen, isTrue);
      expect(alert.isUrgent, isTrue);
      expect(alert.isEffectivelySentLate, isTrue);
    });
  });
}
