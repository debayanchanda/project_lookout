import 'dart:convert';
import 'dart:math' as math;
import 'dart:typed_data';
import '../models/home.dart';
import '../services/hybrid_ai_bridge.dart';

const String kZoneDetectPrompt =
    'Identify key safety zones in this home camera room photo.\n'
    'Detect only clearly visible:\n'
    '- beds or mattresses -> type "bed"\n'
    '- sofas, couches, or armchairs -> type "sofa"\n'
    '- TVs, computer monitors, or mirrors -> type "ignore"\n'
    '- doors or hallway exits -> type "exit"\n'
    'Return ONLY valid JSON with this exact shape:\n'
    '{"zones":[{"name":"Bed","type":"bed","box_2d":[ymin,xmin,ymax,xmax]}]}\n'
    'Use integer coordinates 0 to 1000 for box_2d [ymin, xmin, ymax, xmax].\n'
    'Keep names short (1-2 words, e.g. "Bed", "TV", "Doorway", "Sofa"). Maximum 8 zones.';

const Set<String> _validZoneTypes = {'normal', 'bed', 'sofa', 'ignore', 'exit'};

double _clamp01(double v) => (v.clamp(0.0, 1.0) * 1000).round() / 1000.0;

String _stripJsonFences(String raw) {
  final trimmed = raw.trim();
  final fenceMatch =
      RegExp(r'```(?:json)?\s*([\s\S]*?)```', caseSensitive: false)
          .firstMatch(trimmed);
  if (fenceMatch != null && fenceMatch.group(1) != null) {
    return fenceMatch.group(1)!.trim();
  }
  final start = trimmed.indexOf('{');
  final end = trimmed.lastIndexOf('}');
  if (start >= 0 && end > start) {
    return trimmed.substring(start, end + 1);
  }
  return trimmed;
}

/// Parses Gemini JSON (`box_2d` 0..1000 or 0..1) into validated [HomeZone]s.
List<HomeZone> parseDetectedZonesJson(String rawText, {int? nowMs}) {
  final cleaned = _stripJsonFences(rawText);
  dynamic decoded;
  try {
    decoded = jsonDecode(cleaned);
  } catch (_) {
    return const [];
  }

  final List<dynamic> list;
  if (decoded is List) {
    list = decoded;
  } else if (decoded is Map && decoded['zones'] is List) {
    list = decoded['zones'] as List<dynamic>;
  } else {
    return const [];
  }

  final ts = nowMs ?? DateTime.now().millisecondsSinceEpoch;
  final result = <HomeZone>[];
  final usedNames = <String, int>{};

  for (var i = 0; i < list.length && result.length < 12; i++) {
    final item = list[i];
    if (item is! Map) continue;

    final rawType = (item['type'] as String? ?? '').toLowerCase().trim();
    final type = _validZoneTypes.contains(rawType) ? rawType : 'normal';

    final rawBox = item['box_2d'];
    if (rawBox is! List || rawBox.length != 4) continue;
    final nums = <double>[];
    var validNums = true;
    for (final v in rawBox) {
      if (v is num && v.isFinite) {
        nums.add(v.toDouble());
      } else {
        validNums = false;
        break;
      }
    }
    if (!validNums) continue;

    final maxVal = nums.reduce(math.max);
    final scale = maxVal > 1.01 ? 1000.0 : 1.0;

    final y1 = _clamp01(math.min(nums[0], nums[2]) / scale);
    final x1 = _clamp01(math.min(nums[1], nums[3]) / scale);
    final y2 = _clamp01(math.max(nums[0], nums[2]) / scale);
    final x2 = _clamp01(math.max(nums[1], nums[3]) / scale);

    if (x2 - x1 < 0.03 || y2 - y1 < 0.03) continue;

    final rawName = (item['name'] as String? ?? '').trim();
    final baseName = rawName.isNotEmpty
        ? (rawName.length > 60 ? rawName.substring(0, 60) : rawName)
        : (type == 'ignore'
            ? 'TV'
            : type == 'exit'
                ? 'Doorway'
                : '${type[0].toUpperCase()}${type.substring(1)}');

    final count = (usedNames[baseName.toLowerCase()] ?? 0) + 1;
    usedNames[baseName.toLowerCase()] = count;
    final uniqueName = count > 1 ? '$baseName $count' : baseName;

    result.add(
      HomeZone(
        id: 'auto-$type-$ts-$i',
        name: uniqueName,
        type: type,
        points: [
          [x1, y1],
          [x2, y1],
          [x2, y2],
          [x1, y2],
        ],
      ),
    );
  }

  return result;
}

class ZoneDetectOutput {
  const ZoneDetectOutput({
    required this.zones,
    required this.source,
    required this.latencyMs,
    this.error,
  });

  final List<HomeZone> zones;
  final String source;
  final int latencyMs;
  final String? error;
}

Future<ZoneDetectOutput> detectRoomZonesOnPhone({
  required HybridAiPort bridge,
  required Uint8List imageBytes,
  required String cloudModel,
  String mimeType = 'image/jpeg',
  bool allowCloud = true,
}) async {
  final res = await bridge.detectZones(
    imageBytes: imageBytes,
    mimeType: mimeType,
    prompt: kZoneDetectPrompt,
    cloudModel: cloudModel,
    mode: allowCloud ? 'prefer_on_device' : 'only_on_device',
  );
  if (!res.ok) {
    return ZoneDetectOutput(
      zones: const [],
      source: res.source,
      latencyMs: res.latencyMs,
      error: res.error ?? 'Zone detection failed',
    );
  }
  return ZoneDetectOutput(
    zones: parseDetectedZonesJson(res.rawJson),
    source: res.source,
    latencyMs: res.latencyMs,
  );
}
