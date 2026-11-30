import 'package:cloud_firestore/cloud_firestore.dart';

DateTime? timestampToDateTime(dynamic value) {
  if (value == null) return null;
  if (value is Timestamp) return value.toDate();
  if (value is DateTime) return value;
  if (value is int) return DateTime.fromMillisecondsSinceEpoch(value);
  return null;
}

int? dynamicToInt(dynamic value) {
  if (value == null) return null;
  if (value is int) return value;
  if (value is num) return value.toInt();
  return null;
}

class UserDoc {
  const UserDoc({
    required this.uid,
    required this.displayName,
    required this.homes,
    this.createdAt,
  });

  final String uid;
  final String displayName;
  final List<String> homes;
  final DateTime? createdAt;

  factory UserDoc.fromMap(String uid, Map<String, dynamic> map) {
    final rawHomes = map['homes'];
    final homes = rawHomes is List
        ? rawHomes.whereType<String>().toList()
        : const <String>[];
    return UserDoc(
      uid: uid,
      displayName: (map['displayName'] as String?) ?? '',
      homes: homes,
      createdAt: timestampToDateTime(map['createdAt']),
    );
  }
}

class HomeSettings {
  const HomeSettings({
    this.cloudFramesAllowed = true,
    this.alertImagesEnabled = false,
    this.strictLocal = false,
  });

  final bool cloudFramesAllowed;
  final bool alertImagesEnabled;
  final bool strictLocal;

  factory HomeSettings.fromMap(Map<String, dynamic>? map) {
    if (map == null) return const HomeSettings();
    return HomeSettings(
      cloudFramesAllowed: (map['cloudFramesAllowed'] as bool?) ?? true,
      alertImagesEnabled: (map['alertImagesEnabled'] as bool?) ?? false,
      strictLocal: (map['strictLocal'] as bool?) ?? false,
    );
  }
}

class HomeZone {
  const HomeZone({
    required this.id,
    required this.name,
    required this.type,
    this.points = const [],
    this.cameraId,
    this.overlapGroup,
  });

  final String id;
  final String name;
  final String type;
  final List<List<double>> points;
  final String? cameraId;
  final String? overlapGroup;

  Map<String, dynamic> toMap() => {
        'id': id,
        'name': name,
        'type': type,
        if (cameraId != null) 'cameraId': cameraId,
        if (overlapGroup != null) 'overlapGroup': overlapGroup,
        'points': points
            .map((p) => p.length >= 2 ? [p[0], p[1]] : [0.0, 0.0])
            .toList(),
      };

  factory HomeZone.fromMap(Map<String, dynamic> map) {
    final rawPoints = map['points'];
    final parsedPoints = <List<double>>[];
    if (rawPoints is List) {
      for (final item in rawPoints) {
        if (item is List && item.length >= 2) {
          final x = (item[0] as num?)?.toDouble();
          final y = (item[1] as num?)?.toDouble();
          if (x != null && y != null) {
            parsedPoints.add([x, y]);
          }
        }
      }
    }
    return HomeZone(
      id: (map['id'] as String?) ?? '',
      name: (map['name'] as String?) ?? 'Room',
      type: (map['type'] as String?) ?? 'normal',
      points: parsedPoints,
      cameraId: map['cameraId'] as String?,
      overlapGroup: map['overlapGroup'] as String?,
    );
  }
}

class HomeDoc {
  const HomeDoc({
    required this.id,
    required this.name,
    required this.timezone,
    required this.ownerUid,
    required this.demo,
    required this.settings,
    this.privacyUntil,
    this.zones = const [],
  });

  final String id;
  final String name;
  final String timezone;
  final String ownerUid;
  final bool demo;
  final HomeSettings settings;
  final DateTime? privacyUntil;
  final List<HomeZone> zones;

  bool isPrivacyActive([DateTime? now]) {
    final until = privacyUntil;
    if (until == null) return false;
    return until.isAfter(now ?? DateTime.now());
  }

  factory HomeDoc.fromMap(String id, Map<String, dynamic> map) {
    final rawZones = map['zones'];
    final zones = rawZones is List
        ? rawZones
            .whereType<Map>()
            .map((z) => HomeZone.fromMap(Map<String, dynamic>.from(z)))
            .toList()
        : const <HomeZone>[];

    final settingsRaw = map['settings'];
    return HomeDoc(
      id: id,
      name: (map['name'] as String?) ?? 'Home',
      timezone: (map['timezone'] as String?) ?? 'UTC',
      ownerUid: (map['ownerUid'] as String?) ?? '',
      demo: (map['demo'] as bool?) ?? false,
      settings: HomeSettings.fromMap(
        settingsRaw is Map ? Map<String, dynamic>.from(settingsRaw) : null,
      ),
      privacyUntil: timestampToDateTime(map['privacyUntil']),
      zones: zones,
    );
  }
}

class MemberDoc {
  const MemberDoc({
    required this.uid,
    required this.role,
    this.displayName,
    this.fcmTokens = const [],
  });

  final String uid;
  final String role;
  final String? displayName;
  final List<String> fcmTokens;

  factory MemberDoc.fromMap(String uid, Map<String, dynamic> map) {
    final rawTokens = map['fcmTokens'];
    return MemberDoc(
      uid: uid,
      role: (map['role'] as String?) ?? 'caregiver',
      displayName: map['displayName'] as String?,
      fcmTokens: rawTokens is List
          ? rawTokens.whereType<String>().toList()
          : const <String>[],
    );
  }
}

class HubStatusDoc {
  const HubStatusDoc({
    required this.lastBeatAt,
    required this.hubId,
    required this.state,
    required this.camera,
    required this.aiText,
    required this.aiImage,
    required this.fps,
    required this.version,
  });

  final DateTime? lastBeatAt;
  final String hubId;
  final String state;
  final String camera;
  final String aiText;
  final String aiImage;
  final double fps;
  final String version;

  /// CONTRACT §10: Treat Hub as offline if lastBeatAt is older than 2 minutes.
  bool isOnline([DateTime? now]) {
    final beat = lastBeatAt;
    if (beat == null) return false;
    final ref = now ?? DateTime.now();
    return ref.difference(beat).inSeconds <= 120 && state != 'offline';
  }

  String effectiveState([DateTime? now]) {
    if (!isOnline(now)) return 'offline';
    return state;
  }

  factory HubStatusDoc.fromMap(Map<String, dynamic> map) {
    final aiRaw = map['ai'];
    final aiMap = aiRaw is Map ? Map<String, dynamic>.from(aiRaw) : const {};
    return HubStatusDoc(
      lastBeatAt: timestampToDateTime(map['lastBeatAt']),
      hubId: (map['hubId'] as String?) ?? '',
      state: (map['state'] as String?) ?? 'offline',
      camera: (map['camera'] as String?) ?? 'offline',
      aiText: (aiMap['text'] as String?) ?? 'unavailable',
      aiImage: (aiMap['image'] as String?) ?? 'unavailable',
      fps: ((map['fps'] as num?) ?? 0).toDouble(),
      version: (map['version'] as String?) ?? '',
    );
  }
}

class ContactDoc {
  const ContactDoc({
    required this.id,
    required this.name,
    required this.role,
    this.email,
    this.telegramChatId,
    this.pushUid,
    this.emailVerified = false,
    this.telegramVerified = false,
  });

  final String id;
  final String name;
  final String role; // 'main' | 'backup'
  final String? email;
  final String? telegramChatId;
  final String? pushUid;
  final bool emailVerified;
  final bool telegramVerified;

  bool get isMain => role == 'main';
  bool get hasPush => pushUid != null && pushUid!.isNotEmpty;
  bool get hasTelegram => telegramChatId != null && telegramChatId!.isNotEmpty;
  bool get hasEmail => email != null && email!.isNotEmpty;

  factory ContactDoc.fromMap(String id, Map<String, dynamic> map) {
    final channelsRaw = map['channels'];
    final channels =
        channelsRaw is Map ? Map<String, dynamic>.from(channelsRaw) : const {};
    final verifiedRaw = map['verified'];
    final verified =
        verifiedRaw is Map ? Map<String, dynamic>.from(verifiedRaw) : const {};

    return ContactDoc(
      id: id,
      name: (map['name'] as String?) ?? 'Family contact',
      role: (map['role'] as String?) ?? 'backup',
      email: channels['email'] as String?,
      telegramChatId: channels['telegramChatId']?.toString(),
      pushUid: channels['pushUid'] as String?,
      emailVerified: (verified['email'] as bool?) ?? false,
      telegramVerified: (verified['telegram'] as bool?) ?? false,
    );
  }
}
