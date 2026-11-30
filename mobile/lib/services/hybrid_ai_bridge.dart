import 'package:flutter/services.dart';
import '../ai/ai_telemetry.dart';
import '../config/constants.dart';
import '../models/timeline.dart';

class RuleCompileBridgeResult {
  const RuleCompileBridgeResult({
    required this.ok,
    required this.rawJson,
    required this.source,
    required this.latencyMs,
    this.modelName,
    this.escalationReason,
    this.error,
  });

  final bool ok;
  final String rawJson;
  final String source;
  final int latencyMs;
  final String? modelName;
  final String? escalationReason;
  final String? error;
}

abstract class HybridAiPort {
  Future<AiAvailability> checkAvailability();

  Future<HybridBridgeResult> generateAsk({
    required String mode,
    required String systemInstruction,
    required String prompt,
    required String cloudModel,
    int timeoutMs = 15000,
  });

  Future<RuleCompileBridgeResult> compileRule({
    required String mode,
    required String systemInstruction,
    required String prompt,
    required String cloudModel,
    int timeoutMs = 15000,
  });

  Future<RuleCompileBridgeResult> detectZones({
    required Uint8List imageBytes,
    String mimeType = 'image/jpeg',
    required String prompt,
    required String cloudModel,
    String mode = 'prefer_on_device',
    int timeoutMs = 20000,
  });
}

class MethodChannelHybridAiBridge implements HybridAiPort {
  MethodChannelHybridAiBridge({
    MethodChannel? channel,
    this.telemetry,
  }) : _channel = channel ?? const MethodChannel(AppConstants.hybridAiChannel);

  final MethodChannel _channel;
  final AiTelemetryStore? telemetry;

  @override
  Future<AiAvailability> checkAvailability() async {
    try {
      final raw =
          await _channel.invokeMapMethod<String, dynamic>('checkAvailability');
      if (raw == null) {
        return const AiAvailability(
          platform: 'unknown',
          onDeviceStatus: 'unavailable',
          reason: 'No bridge response',
          maxTokens: 3000,
        );
      }
      return AiAvailability(
        platform: (raw['platform'] as String?) ?? 'unknown',
        onDeviceStatus: (raw['onDeviceStatus'] as String?) ?? 'unavailable',
        reason: (raw['reason'] as String?) ?? '',
        maxTokens: (raw['maxTokens'] as num?)?.toInt() ?? 3000,
      );
    } catch (e) {
      return AiAvailability(
        platform: 'unknown',
        onDeviceStatus: 'unavailable',
        reason: 'Bridge error: $e',
        maxTokens: 3000,
      );
    }
  }

  @override
  Future<HybridBridgeResult> generateAsk({
    required String mode,
    required String systemInstruction,
    required String prompt,
    required String cloudModel,
    int timeoutMs = 15000,
  }) async {
    final stopwatch = Stopwatch()..start();
    try {
      final raw = await _channel.invokeMapMethod<String, dynamic>(
        'generateAsk',
        {
          'mode': mode,
          'systemInstruction': systemInstruction,
          'prompt': prompt,
          'cloudModel': cloudModel,
          'timeoutMs': timeoutMs,
        },
      );
      stopwatch.stop();
      if (raw == null) {
        return HybridBridgeResult(
          ok: false,
          answer: '',
          noteTimes: const [],
          confidence: 'not_found',
          source: mode == 'only_in_cloud' ? 'in_cloud' : 'on_device',
          latencyMs: stopwatch.elapsedMilliseconds,
          escalationReason: 'no_on_device',
          error: 'Empty native bridge response',
        );
      }
      final rawTimes = raw['noteTimes'];
      final res = HybridBridgeResult(
        ok: (raw['ok'] as bool?) ?? false,
        answer: (raw['answer'] as String?) ?? '',
        noteTimes: rawTimes is List
            ? rawTimes.whereType<String>().toList()
            : const <String>[],
        confidence: (raw['confidence'] as String?) ?? 'not_found',
        source: (raw['source'] as String?) ?? 'on_device',
        latencyMs:
            (raw['latencyMs'] as num?)?.toInt() ?? stopwatch.elapsedMilliseconds,
        modelName: raw['modelName'] as String?,
        escalationReason: raw['escalationReason'] as String?,
        error: raw['error'] as String?,
      );
      telemetry?.record(
        task: 'ask',
        source: res.ok ? res.source : 'blocked',
        latencyMs: res.latencyMs,
        modelName: res.modelName,
        escalationReason: res.escalationReason,
      );
      return res;
    } catch (e) {
      stopwatch.stop();
      return HybridBridgeResult(
        ok: false,
        answer: '',
        noteTimes: const [],
        confidence: 'not_found',
        source: mode == 'only_in_cloud' ? 'in_cloud' : 'on_device',
        latencyMs: stopwatch.elapsedMilliseconds,
        escalationReason: 'no_on_device',
        error: e.toString(),
      );
    }
  }

  @override
  Future<RuleCompileBridgeResult> compileRule({
    required String mode,
    required String systemInstruction,
    required String prompt,
    required String cloudModel,
    int timeoutMs = 15000,
  }) async {
    final stopwatch = Stopwatch()..start();
    try {
      final raw = await _channel.invokeMapMethod<String, dynamic>(
        'compileRule',
        {
          'mode': mode,
          'systemInstruction': systemInstruction,
          'prompt': prompt,
          'cloudModel': cloudModel,
          'timeoutMs': timeoutMs,
        },
      );
      stopwatch.stop();
      if (raw == null) {
        return RuleCompileBridgeResult(
          ok: false,
          rawJson: '',
          source: mode == 'only_in_cloud' ? 'in_cloud' : 'on_device',
          latencyMs: stopwatch.elapsedMilliseconds,
          escalationReason: 'no_on_device',
          error: 'Empty native bridge response',
        );
      }
      final res = RuleCompileBridgeResult(
        ok: (raw['ok'] as bool?) ?? false,
        rawJson: (raw['rawJson'] as String?) ?? '',
        source: (raw['source'] as String?) ?? 'on_device',
        latencyMs:
            (raw['latencyMs'] as num?)?.toInt() ?? stopwatch.elapsedMilliseconds,
        modelName: raw['modelName'] as String?,
        escalationReason: raw['escalationReason'] as String?,
        error: raw['error'] as String?,
      );
      telemetry?.record(
        task: 'rule_compile',
        source: res.ok ? res.source : 'blocked',
        latencyMs: res.latencyMs,
        modelName: res.modelName,
        escalationReason: res.escalationReason,
      );
      return res;
    } catch (e) {
      stopwatch.stop();
      return RuleCompileBridgeResult(
        ok: false,
        rawJson: '',
        source: mode == 'only_in_cloud' ? 'in_cloud' : 'on_device',
        latencyMs: stopwatch.elapsedMilliseconds,
        escalationReason: 'no_on_device',
        error: e.toString(),
      );
    }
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
    final stopwatch = Stopwatch()..start();
    try {
      final raw = await _channel.invokeMapMethod<String, dynamic>(
        'detectZones',
        {
          'imageBytes': imageBytes,
          'mimeType': mimeType,
          'prompt': prompt,
          'cloudModel': cloudModel,
          'mode': mode,
          'timeoutMs': timeoutMs,
        },
      );
      stopwatch.stop();
      if (raw == null) {
        return RuleCompileBridgeResult(
          ok: false,
          rawJson: '',
          source: 'in_cloud',
          latencyMs: stopwatch.elapsedMilliseconds,
          escalationReason: 'no_on_device',
          error: 'Empty native bridge response',
        );
      }
      final res = RuleCompileBridgeResult(
        ok: (raw['ok'] as bool?) ?? false,
        rawJson: (raw['rawJson'] as String?) ?? '',
        source: (raw['source'] as String?) ?? 'in_cloud',
        latencyMs:
            (raw['latencyMs'] as num?)?.toInt() ?? stopwatch.elapsedMilliseconds,
        modelName: raw['modelName'] as String?,
        escalationReason: raw['escalationReason'] as String?,
        error: raw['error'] as String?,
      );
      telemetry?.record(
        task: 'zone_detect',
        source: res.ok ? res.source : 'blocked',
        latencyMs: res.latencyMs,
        modelName: res.modelName,
        escalationReason: res.escalationReason,
      );
      return res;
    } catch (e) {
      stopwatch.stop();
      return RuleCompileBridgeResult(
        ok: false,
        rawJson: '',
        source: 'in_cloud',
        latencyMs: stopwatch.elapsedMilliseconds,
        escalationReason: 'no_on_device',
        error: e.toString(),
      );
    }
  }
}
