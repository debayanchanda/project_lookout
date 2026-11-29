import 'package:flutter/foundation.dart';

class AiCallEntry {
  const AiCallEntry({
    required this.task,
    required this.source,
    required this.latencyMs,
    required this.at,
    this.modelName,
    this.escalationReason,
  });

  final String task;
  final String source; // 'on_device' | 'in_cloud' | 'blocked'
  final int latencyMs;
  final DateTime at;
  final String? modelName;
  final String? escalationReason;
}

/// Honest runtime telemetry for the "How Lookout Uses AI" transparency screen.
class AiTelemetryStore extends ChangeNotifier {
  final List<AiCallEntry> _entries = [];

  int get onDeviceCalls =>
      _entries.where((e) => e.source == 'on_device').length;
  int get cloudCalls => _entries.where((e) => e.source == 'in_cloud').length;
  int get videoBytesUploaded => 0;
  List<AiCallEntry> get recent => List.unmodifiable(_entries.take(15));

  void record({
    required String task,
    required String source,
    required int latencyMs,
    String? modelName,
    String? escalationReason,
  }) {
    _entries.insert(
      0,
      AiCallEntry(
        task: task,
        source: source,
        latencyMs: latencyMs,
        at: DateTime.now(),
        modelName: modelName,
        escalationReason: escalationReason,
      ),
    );
    if (_entries.length > 50) _entries.removeLast();
    notifyListeners();
  }
}
