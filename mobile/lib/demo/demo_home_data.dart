import 'package:flutter/foundation.dart';
import '../models/alert.dart';
import '../models/home.dart';
import '../models/timeline.dart';

/// Rich interactive local demo state ("Mum's Flat") so the user experiences the
/// full 4-tab caregiver app immediately without hitting an empty sign-in gate,
/// while still running REAL on-device Apple Foundation Models / Gemini Nano 4
/// and Firebase AI Logic cloud fallback.
class DemoHomeController extends ChangeNotifier {
  DemoHomeController() {
    final now = DateTime.now();
    final dayStart = DateTime(now.year, now.month, now.day);
    int at(int hour, int minute) =>
        dayStart.add(Duration(hours: hour, minutes: minute)).millisecondsSinceEpoch;

    _home = HomeDoc(
      id: 'preview_mums_flat',
      name: "Mum's Flat",
      timezone: 'Asia/Kolkata',
      ownerUid: 'preview_owner',
      demo: true,
      settings: const HomeSettings(
        cloudFramesAllowed: true,
        alertImagesEnabled: false,
        strictLocal: false,
      ),
      zones: const [
        HomeZone(id: 'z1', name: 'doorway', type: 'exit'),
        HomeZone(id: 'z2', name: 'kitchen', type: 'normal'),
        HomeZone(id: 'z3', name: 'sofa', type: 'sofa'),
        HomeZone(id: 'z4', name: 'bed', type: 'bed'),
        HomeZone(id: 'z5', name: 'hallway', type: 'normal'),
      ],
    );

    _hubStatus = HubStatusDoc(
      lastBeatAt: now.subtract(const Duration(seconds: 12)),
      hubId: 'hub_living_room',
      state: 'monitoring',
      camera: 'ok',
      aiText: 'ready',
      aiImage: 'ready',
      fps: 15,
      version: '1.0.0',
    );

    _alerts = [
      AlertDoc(
        id: 'demo_fall_1',
        type: 'fall',
        severity: 'urgent',
        status: 'open',
        title: 'Possible fall in the kitchen',
        contextLine: 'On the floor beside the table, low posture held 3.4 s',
        zone: 'kitchen',
        detectedAtMs: at(14, 2),
        serverAt: DateTime.fromMillisecondsSinceEpoch(at(14, 2) + 3000),
        decision: 'confirmed_in_cloud',
        hasImage: false,
        escalationLevel: 0,
        routeSteps: [
          RouteStep(
            task: 'fall_check',
            route: 'pose_only',
            result: 'fast drop + low 3.4 s',
            latencyMs: 12,
            atMs: at(14, 2),
          ),
          RouteStep(
            task: 'fall_check',
            route: 'on_device',
            reason: 'unclear',
            result: 'unclear (partial table occlusion)',
            latencyMs: 840,
            atMs: at(14, 2) + 900,
          ),
          RouteStep(
            task: 'fall_check',
            route: 'in_cloud',
            reason: 'unclear',
            result: 'fallen (single 41 KB frame)',
            latencyMs: 1180,
            imageBytes: 41984,
            atMs: at(14, 2) + 2100,
          ),
        ],
      ),
      AlertDoc(
        id: 'demo_absence_2',
        type: 'absence',
        severity: 'check_in',
        status: 'auto_resolved',
        title: 'Not seen for 47 min',
        contextLine: 'Last seen near the hallway at 16:20 · Returned at 16:55',
        zone: 'hallway',
        detectedAtMs: at(16, 48),
        serverAt: DateTime.fromMillisecondsSinceEpoch(at(16, 48) + 1000),
        decision: 'pose_only',
        hasImage: false,
        escalationLevel: 0,
        resolvedAtMs: at(16, 55),
        resolvedReason: 'Returned to living room at 16:55',
      ),
      AlertDoc(
        id: 'demo_rule_3',
        type: 'rule',
        severity: 'info',
        status: 'acknowledged',
        title: 'Doorway entry after 22:00',
        contextLine: 'Someone entered the doorway holding a cardboard box',
        zone: 'doorway',
        detectedAtMs: at(11, 18),
        serverAt: DateTime.fromMillisecondsSinceEpoch(at(11, 18) + 1500),
        decision: 'confirmed_on_device',
        hasImage: false,
        escalationLevel: 0,
        ackBy: 'priya_uid',
        ackByName: 'Priya',
        ackAt: DateTime.fromMillisecondsSinceEpoch(at(11, 20)),
        ackOutcome: 'false_alarm',
        ackNote: 'Grocery delivery at the front door.',
        routeSteps: [
          RouteStep(
            task: 'visual_rule',
            route: 'on_device',
            result: 'yes · holding a brown delivery box',
            latencyMs: 690,
            atMs: at(11, 18) + 700,
          ),
        ],
      ),
    ];

    _notes = [
      NoteDoc(
        id: 'n6',
        detectedAtMs: at(17, 5),
        untilAtMs: at(17, 45),
        activity: 'sitting on the sofa, watching TV',
        posture: 'sitting',
        zone: 'sofa',
        concern: 'none',
        summary: 'Relaxing on the sofa watching evening news.',
        source: 'on_device',
        latencyMs: 610,
        simulated: true,
      ),
      NoteDoc(
        id: 'n5',
        detectedAtMs: at(16, 20),
        untilAtMs: at(16, 55),
        activity: 'no one in view (last seen near hallway)',
        posture: 'unclear',
        zone: 'hallway',
        concern: 'low',
        summary: 'No one visible in the monitored rooms for 35 minutes.',
        source: 'pose_only',
        simulated: true,
      ),
      NoteDoc(
        id: 'n4',
        detectedAtMs: at(14, 10),
        untilAtMs: at(15, 0),
        activity: 'resting on the bed',
        posture: 'lying',
        zone: 'bed',
        concern: 'none',
        summary: 'Afternoon nap on the bed.',
        source: 'on_device',
        latencyMs: 580,
        simulated: true,
      ),
      NoteDoc(
        id: 'n3',
        detectedAtMs: at(12, 35),
        untilAtMs: at(12, 58),
        activity: 'eating lunch at the table',
        posture: 'sitting',
        zone: 'kitchen',
        concern: 'none',
        summary: 'Had lunch at the kitchen table and drank water.',
        source: 'on_device',
        latencyMs: 640,
        simulated: true,
      ),
      NoteDoc(
        id: 'n2',
        detectedAtMs: at(9, 15),
        untilAtMs: at(10, 40),
        activity: 'sitting, reading the newspaper',
        posture: 'sitting',
        zone: 'sofa',
        concern: 'none',
        summary: 'Morning reading on the sofa with tea.',
        source: 'on_device',
        latencyMs: 590,
        simulated: true,
      ),
      NoteDoc(
        id: 'n1',
        detectedAtMs: at(8, 10),
        untilAtMs: at(8, 35),
        activity: 'making tea and toast',
        posture: 'standing',
        zone: 'kitchen',
        concern: 'none',
        summary: 'Up and about in the kitchen making breakfast.',
        source: 'on_device',
        latencyMs: 620,
        simulated: true,
      ),
    ];

    _rollups = [
      RollupDoc(
        id: 'r08',
        hourStartMs: at(8, 0),
        text: 'Up at 08:10, made tea and toast in the kitchen.',
        source: 'on_device',
      ),
      RollupDoc(
        id: 'r12',
        hourStartMs: at(12, 0),
        text: 'Had lunch at the kitchen table from 12:35 to 12:58.',
        source: 'on_device',
      ),
      RollupDoc(
        id: 'r14',
        hourStartMs: at(14, 0),
        text: 'Rested on the bed from 14:10 to 15:00.',
        source: 'on_device',
      ),
    ];

    _rules = const [
      RuleDoc(
        id: 'r_doorway',
        text: 'Alert me when someone enters the doorway between 10 pm and 6 am',
        humanSummary:
            'Alert when someone enters the doorway between 22:00 and 06:00.',
        state: 'active',
        urgent: false,
        cooldownMin: 10,
      ),
    ];

    _contacts = [
      const ContactDoc(
        id: 'c_main',
        name: 'You (Primary)',
        role: 'main',
        email: 'caregiver@example.com',
        telegramChatId: 'tg_linked_1',
        pushUid: 'preview_caregiver',
        emailVerified: true,
        telegramVerified: true,
      ),
      const ContactDoc(
        id: 'c_backup',
        name: 'Priya (Sister)',
        role: 'backup',
        email: 'priya@example.com',
        pushUid: 'priya_uid',
        emailVerified: true,
        telegramVerified: false,
      ),
    ];
  }

  late HomeDoc _home;
  late HubStatusDoc _hubStatus;
  late List<AlertDoc> _alerts;
  late List<NoteDoc> _notes;
  late List<RollupDoc> _rollups;
  late List<RuleDoc> _rules;
  late List<ContactDoc> _contacts;

  HomeDoc get home => _home;
  HubStatusDoc get hubStatus => _hubStatus;
  List<AlertDoc> get alerts => List.unmodifiable(_alerts);
  List<NoteDoc> get notes => List.unmodifiable(_notes);
  List<RollupDoc> get rollups => List.unmodifiable(_rollups);
  List<RuleDoc> get rules => List.unmodifiable(_rules);
  List<ContactDoc> get contacts => List.unmodifiable(_contacts);

  void addPreviewContact({
    required String name,
    required String role,
    String? email,
  }) {
    _contacts.add(
      ContactDoc(
        id: 'c_${DateTime.now().millisecondsSinceEpoch}',
        name: name.trim(),
        role: role,
        email: (email != null && email.trim().isNotEmpty) ? email.trim() : null,
        pushUid: 'preview_member_${_contacts.length}',
        emailVerified: email != null && email.trim().isNotEmpty,
        telegramVerified: false,
      ),
    );
    _contacts.sort((a, b) => a.isMain == b.isMain ? 0 : (a.isMain ? -1 : 1));
    notifyListeners();
  }

  AlertDoc? alertById(String id) {
    for (final a in _alerts) {
      if (a.id == id) return a;
    }
    return null;
  }

  AckResult acknowledge({
    required String alertId,
    required String uid,
    required String displayName,
    String? outcome,
    String? note,
  }) {
    final idx = _alerts.indexWhere((a) => a.id == alertId);
    if (idx < 0) {
      throw StateError('Alert not found.');
    }
    final existing = _alerts[idx];
    final now = DateTime.now();

    if (!existing.isAcknowledged && existing.isOpen) {
      _alerts[idx] = AlertDoc(
        id: existing.id,
        type: existing.type,
        severity: existing.severity,
        status: 'acknowledged',
        title: existing.title,
        contextLine: existing.contextLine,
        zone: existing.zone,
        detectedAtMs: existing.detectedAtMs,
        serverAt: existing.serverAt,
        decision: existing.decision,
        routeSteps: existing.routeSteps,
        hasImage: existing.hasImage,
        escalationLevel: existing.escalationLevel,
        ackBy: uid,
        ackByName: displayName,
        ackAt: now,
        ackOutcome: outcome,
        ackNote: (note != null && note.trim().isNotEmpty) ? note.trim() : null,
        alsoSeenBy: existing.alsoSeenBy,
        sentLate: existing.sentLate,
      );
      notifyListeners();
      return const AckResult(wasFirstAck: true, updatedOwnOutcome: false);
    }

    if (existing.ackBy == uid) {
      _alerts[idx] = AlertDoc(
        id: existing.id,
        type: existing.type,
        severity: existing.severity,
        status: existing.status,
        title: existing.title,
        contextLine: existing.contextLine,
        zone: existing.zone,
        detectedAtMs: existing.detectedAtMs,
        serverAt: existing.serverAt,
        decision: existing.decision,
        routeSteps: existing.routeSteps,
        hasImage: existing.hasImage,
        escalationLevel: existing.escalationLevel,
        ackBy: existing.ackBy,
        ackByName: existing.ackByName,
        ackAt: existing.ackAt,
        ackOutcome: outcome ?? existing.ackOutcome,
        ackNote: (note != null && note.trim().isNotEmpty)
            ? note.trim()
            : existing.ackNote,
        alsoSeenBy: existing.alsoSeenBy,
        sentLate: existing.sentLate,
      );
      notifyListeners();
      return const AckResult(wasFirstAck: false, updatedOwnOutcome: true);
    }

    final nextSeen = [
      ...existing.alsoSeenBy,
      if (!existing.alsoSeenBy.any((e) => e.uid == uid))
        SeenEntry(
          uid: uid,
          name: displayName,
          atMs: now.millisecondsSinceEpoch,
        ),
    ];
    _alerts[idx] = AlertDoc(
      id: existing.id,
      type: existing.type,
      severity: existing.severity,
      status: existing.status,
      title: existing.title,
      contextLine: existing.contextLine,
      zone: existing.zone,
      detectedAtMs: existing.detectedAtMs,
      serverAt: existing.serverAt,
      decision: existing.decision,
      routeSteps: existing.routeSteps,
      hasImage: existing.hasImage,
      escalationLevel: existing.escalationLevel,
      ackBy: existing.ackBy,
      ackByName: existing.ackByName,
      ackAt: existing.ackAt,
      ackOutcome: existing.ackOutcome,
      ackNote: existing.ackNote,
      alsoSeenBy: nextSeen,
      sentLate: existing.sentLate,
    );
    notifyListeners();
    return AckResult(
      wasFirstAck: false,
      updatedOwnOutcome: false,
      alreadyHandledBy: existing.ackByName,
      alreadyHandledAt: existing.ackAt,
    );
  }

  void setPrivacyMinutes(int minutes) {
    final until =
        minutes == 0 ? null : DateTime.now().add(Duration(minutes: minutes));
    _home = HomeDoc(
      id: _home.id,
      name: _home.name,
      timezone: _home.timezone,
      ownerUid: _home.ownerUid,
      demo: _home.demo,
      settings: _home.settings,
      privacyUntil: until,
      zones: _home.zones,
    );
    notifyListeners();
  }
}
