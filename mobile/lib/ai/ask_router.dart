import 'dart:async';
import '../config/constants.dart';
import '../models/home.dart';
import '../models/timeline.dart';
import '../services/hybrid_ai_bridge.dart';
import 'ask_context.dart';
import 'time_parse.dart';

typedef HubAskSender = Future<AnswerDoc?> Function({
  required String question,
  required int rangeStartMs,
  required int rangeEndMs,
  required Duration timeout,
});

/// 3-tier mobile Ask router per CONTRACT.md §7 (v1.1):
///   1) On-device via native Firebase AI Logic bridge (Apple Foundation Models / Gemini Nano 4)
///   2) Home Hub command (only when Hub is online; skipped immediately if Hub is offline)
///   3) Cloud Gemini via native Firebase AI Logic bridge (App Check enforced)
class AskRouter {
  AskRouter({
    required this.bridge,
    required this.cloudModel,
    required this.maxOnDeviceTokens,
    required this.hubTimeoutSec,
    this.sendHubAsk,
    DateTime Function()? clock,
  }) : _clock = clock ?? DateTime.now;

  final HybridAiPort bridge;
  final String cloudModel;
  final int maxOnDeviceTokens;
  final int hubTimeoutSec;
  final HubAskSender? sendHubAsk;
  final DateTime Function() _clock;

  Future<AnswerDoc> ask({
    required String question,
    required List<NoteDoc> notes,
    required List<RollupDoc> rollups,
    required String homeTimezone,
    HubStatusDoc? hubStatus,
    bool proofModeOnDeviceOnly = false,
  }) async {
    final now = _clock();
    final range = parseTimeRange(question, now, homeTimezone);
    final ctx = buildAskContext(
      question: question,
      notes: notes,
      rollups: rollups,
      range: range,
      homeTimezone: homeTimezone,
      maxTokens: maxOnDeviceTokens,
      now: now,
    );

    String? escalationReason;

    // Step 1: On-device on the phone (unless over token budget).
    if (!ctx.overBudget) {
      final local = await bridge.generateAsk(
        mode: 'only_on_device',
        systemInstruction: AppConstants.askSystemInstruction,
        prompt: ctx.prompt,
        cloudModel: cloudModel,
      );
      if (local.ok && local.answer.isNotEmpty) {
        return AnswerDoc(
          answer: local.answer,
          noteTimes: local.noteTimes,
          confidence: local.confidence,
          source: 'on_device',
          latencyMs: local.latencyMs,
          atMs: _clock().millisecondsSinceEpoch,
          answeredBy: 'phone',
          modelName: local.modelName,
        );
      }
      escalationReason = local.escalationReason ?? 'no_on_device';

      if (proofModeOnDeviceOnly) {
        return AnswerDoc(
          answer:
              'On-device AI is unavailable on this phone (${local.error ?? escalationReason}). '
              'Turn off On-Device Proof Mode to use the Home Hub or Cloud fallback.',
          noteTimes: const [],
          confidence: 'not_found',
          source: 'blocked',
          latencyMs: local.latencyMs,
          atMs: _clock().millisecondsSinceEpoch,
          answeredBy: 'phone',
          escalationReason: escalationReason,
        );
      }
    } else {
      escalationReason = 'too_long';
      if (proofModeOnDeviceOnly) {
        return AnswerDoc(
          answer:
              'Too many notes to fit in the on-device token budget ($maxOnDeviceTokens tokens). '
              'Try asking about a shorter time range (like "this morning") or disable Proof Mode.',
          noteTimes: const [],
          confidence: 'not_found',
          source: 'blocked',
          latencyMs: 0,
          atMs: _clock().millisecondsSinceEpoch,
          answeredBy: 'phone',
          escalationReason: 'too_long',
        );
      }
    }

    // Step 2: Home Hub command — ONLY if the Hub is online (skip dead Hub immediately).
    final hubOnline = hubStatus != null && hubStatus.isOnline(now);
    if (hubOnline && sendHubAsk != null) {
      try {
        final hubAnswer = await sendHubAsk!(
          question: question,
          rangeStartMs: range.fromMs,
          rangeEndMs: range.toMs,
          timeout: Duration(seconds: hubTimeoutSec),
        );
        if (hubAnswer != null && hubAnswer.answer.isNotEmpty) {
          return AnswerDoc(
            answer: hubAnswer.answer,
            noteTimes: hubAnswer.noteTimes,
            confidence: hubAnswer.confidence,
            source: hubAnswer.source,
            latencyMs: hubAnswer.latencyMs,
            atMs: hubAnswer.atMs,
            answeredBy: 'hub',
            escalationReason: escalationReason,
          );
        }
      } catch (_) {
        // Fall through cleanly to cloud step 3.
      }
    }

    // Step 3: Cloud Gemini via native Firebase AI Logic bridge (App Check enforced).
    final cloud = await bridge.generateAsk(
      mode: 'only_in_cloud',
      systemInstruction: AppConstants.askSystemInstruction,
      prompt: ctx.prompt,
      cloudModel: cloudModel,
      timeoutMs: 20000,
    );
    if (cloud.ok && cloud.answer.isNotEmpty) {
      return AnswerDoc(
        answer: cloud.answer,
        noteTimes: cloud.noteTimes,
        confidence: cloud.confidence,
        source: 'in_cloud',
        latencyMs: cloud.latencyMs,
        atMs: _clock().millisecondsSinceEpoch,
        answeredBy: 'cloud',
        escalationReason: escalationReason,
        modelName: cloud.modelName ?? cloudModel,
      );
    }

    return AnswerDoc(
      answer:
          "I couldn't reach on-device AI or the cloud right now (${cloud.error ?? 'offline'}). "
          'Please try again shortly.',
      noteTimes: const [],
      confidence: 'not_found',
      source: 'blocked',
      latencyMs: cloud.latencyMs,
      atMs: _clock().millisecondsSinceEpoch,
      answeredBy: 'cloud',
      escalationReason: escalationReason,
    );
  }
}
