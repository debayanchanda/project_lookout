import 'package:intl/intl.dart';
import 'package:timezone/data/latest.dart' as tz_data;
import 'package:timezone/timezone.dart' as tz;

bool _tzInitialized = false;

void ensureTimeZonesInitialized() {
  if (_tzInitialized) return;
  tz_data.initializeTimeZones();
  _tzInitialized = true;
}

tz.Location resolveLocation(String ianaName) {
  ensureTimeZonesInitialized();
  try {
    return tz.getLocation(ianaName);
  } catch (_) {
    return tz.UTC;
  }
}

/// Formats epoch ms in the home's IANA timezone, appending "home time"
/// when the device offset differs from the home timezone offset.
String formatHomeTime(
  int epochMs,
  String homeTimezone, {
  bool includeDate = false,
  Duration? deviceUtcOffset,
}) {
  final loc = resolveLocation(homeTimezone);
  final homeDt = tz.TZDateTime.fromMillisecondsSinceEpoch(loc, epochMs);
  final pattern = includeDate ? 'EEE d MMM · HH:mm' : 'HH:mm';
  final formatted = DateFormat(pattern).format(homeDt);

  final localOffset = deviceUtcOffset ??
      DateTime.fromMillisecondsSinceEpoch(epochMs).timeZoneOffset;
  final homeOffset = homeDt.timeZoneOffset;
  if (localOffset != homeOffset) {
    return '$formatted home time';
  }
  return formatted;
}

String formatHomeHhMm(int epochMs, String homeTimezone) {
  final loc = resolveLocation(homeTimezone);
  final homeDt = tz.TZDateTime.fromMillisecondsSinceEpoch(loc, epochMs);
  return DateFormat('HH:mm').format(homeDt);
}

String formatHomeDateHeader(DateTime now, String homeTimezone) {
  final loc = resolveLocation(homeTimezone);
  final homeNow = tz.TZDateTime.from(now, loc);
  return DateFormat('EEE d MMM').format(homeNow);
}

class ParsedTimeRange {
  const ParsedTimeRange({
    required this.fromMs,
    required this.toMs,
    required this.label,
    required this.defaulted,
  });

  final int fromMs;
  final int toMs;
  final String label;
  final bool defaulted;
}

/// Code-first time range parser matching design.md §9.3.
ParsedTimeRange parseTimeRange(
  String question,
  DateTime now,
  String homeTimezone,
) {
  final loc = resolveLocation(homeTimezone);
  final homeNow = tz.TZDateTime.from(now, loc);
  final startOfToday = tz.TZDateTime(
    loc,
    homeNow.year,
    homeNow.month,
    homeNow.day,
  );
  final endOfToday = startOfToday.add(const Duration(hours: 24));
  final q = question.toLowerCase();

  if (q.contains('last hour') || q.contains('past hour')) {
    return ParsedTimeRange(
      fromMs: homeNow.subtract(const Duration(hours: 1)).millisecondsSinceEpoch,
      toMs: homeNow.millisecondsSinceEpoch,
      label: 'last hour',
      defaulted: false,
    );
  }
  if (q.contains('this morning') || q.contains('morning')) {
    return ParsedTimeRange(
      fromMs: startOfToday.add(const Duration(hours: 6)).millisecondsSinceEpoch,
      toMs: startOfToday.add(const Duration(hours: 12)).millisecondsSinceEpoch,
      label: 'this morning',
      defaulted: false,
    );
  }
  if (q.contains('afternoon')) {
    return ParsedTimeRange(
      fromMs:
          startOfToday.add(const Duration(hours: 12)).millisecondsSinceEpoch,
      toMs: startOfToday.add(const Duration(hours: 17)).millisecondsSinceEpoch,
      label: 'this afternoon',
      defaulted: false,
    );
  }
  if (q.contains('evening')) {
    return ParsedTimeRange(
      fromMs:
          startOfToday.add(const Duration(hours: 17)).millisecondsSinceEpoch,
      toMs: startOfToday.add(const Duration(hours: 22)).millisecondsSinceEpoch,
      label: 'this evening',
      defaulted: false,
    );
  }
  if (q.contains('last night')) {
    final prevDay = startOfToday.subtract(const Duration(days: 1));
    return ParsedTimeRange(
      fromMs: prevDay.add(const Duration(hours: 22)).millisecondsSinceEpoch,
      toMs: startOfToday.add(const Duration(hours: 7)).millisecondsSinceEpoch,
      label: 'last night',
      defaulted: false,
    );
  }
  if (q.contains('yesterday')) {
    final prevDay = startOfToday.subtract(const Duration(days: 1));
    return ParsedTimeRange(
      fromMs: prevDay.millisecondsSinceEpoch,
      toMs: startOfToday.millisecondsSinceEpoch,
      label: 'yesterday',
      defaulted: false,
    );
  }

  // Match "at 3pm" / "at 14:30" (±1 hour window).
  final atMatch = RegExp(r'\bat\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b')
      .firstMatch(q);
  if (atMatch != null) {
    var hour = int.parse(atMatch.group(1)!);
    final minute = int.tryParse(atMatch.group(2) ?? '0') ?? 0;
    final meridiem = atMatch.group(3);
    if (meridiem == 'pm' && hour < 12) hour += 12;
    if (meridiem == 'am' && hour == 12) hour = 0;
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      final center = tz.TZDateTime(
        loc,
        homeNow.year,
        homeNow.month,
        homeNow.day,
        hour,
        minute,
      );
      return ParsedTimeRange(
        fromMs: center.subtract(const Duration(hours: 1)).millisecondsSinceEpoch,
        toMs: center.add(const Duration(hours: 1)).millisecondsSinceEpoch,
        label: 'around ${formatHomeHhMm(center.millisecondsSinceEpoch, homeTimezone)}',
        defaulted: false,
      );
    }
  }

  return ParsedTimeRange(
    fromMs: startOfToday.millisecondsSinceEpoch,
    toMs: endOfToday.millisecondsSinceEpoch,
    label: 'today',
    defaulted: !q.contains('today'),
  );
}
