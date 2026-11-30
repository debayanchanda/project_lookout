import 'dart:async';
import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:flutter/foundation.dart';
import '../models/alert.dart';
import '../models/home.dart';
import '../models/home_camera.dart';
import '../models/timeline.dart';
import 'remote_camera_view.dart';

class FirestoreRepo {
  FirestoreRepo({FirebaseFirestore? db})
      : _db = db ?? FirebaseFirestore.instance;

  final FirebaseFirestore _db;

  Stream<UserDoc?> watchUser(String uid) {
    return _db
        .collection('users')
        .doc(uid)
        .snapshots(includeMetadataChanges: true)
        .expand<UserDoc?>((snap) {
          final data = snap.data();
          final user = data == null ? null : UserDoc.fromMap(snap.id, data);
          final metadata = snap.metadata;
          final confirmed = !metadata.isFromCache && !metadata.hasPendingWrites;
          // Only a server-confirmed empty list should lead to pairing.
          if (!confirmed && (user == null || user.homes.isEmpty)) {
            return const [];
          }
          if (confirmed) {
            debugPrint('Firestore synced ${user?.homes.length ?? 0} homes.');
          }
          return [user];
        });
  }

  Stream<HomeDoc?> watchHome(String homeId) {
    return _db.collection('homes').doc(homeId).snapshots().map((snap) {
      final data = snap.data();
      if (!snap.exists || data == null) return null;
      return HomeDoc.fromMap(snap.id, data);
    });
  }

  Future<String?> fetchHomeName(String homeId) async {
    final snap = await _db.collection('homes').doc(homeId).get();
    final name = snap.data()?['name'];
    if (name is String && name.trim().isNotEmpty) {
      return name.trim();
    }
    return null;
  }

  Stream<List<HomeCamera>> watchHomeCameras(String homeId) {
    return _db
        .collection('homes')
        .doc(homeId)
        .collection('cameras')
        .snapshots()
        .map((snap) {
      final cameras = snap.docs
          .map((doc) => HomeCamera.fromMap(doc.id, doc.data()))
          .whereType<HomeCamera>()
          .toList();
      cameras.sort((a, b) {
        final byName = a.name.toLowerCase().compareTo(b.name.toLowerCase());
        return byName == 0 ? a.id.compareTo(b.id) : byName;
      });
      return cameras;
    });
  }

  Stream<bool?> watchRemoteCameraAccess(String homeId) {
    return _db
        .collection('homes')
        .doc(homeId)
        .collection('cameraAccess')
        .doc('settings')
        .snapshots(includeMetadataChanges: true)
        .map((snap) => snap.metadata.isFromCache
            ? null
            : snap.data()?['remoteEnabled'] == true);
  }

  Stream<Map<String, CameraHealth>> watchCameraHealth(String homeId) {
    return _db
        .collection('homes')
        .doc(homeId)
        .collection('cameraStatus')
        .snapshots()
        .map((snap) {
      final status = <String, CameraHealth>{};
      for (final doc in snap.docs) {
        final data = doc.data();
        final state = data['state'];
        final updatedAt = timestampToDateTime(data['updatedAt']);
        if (state is String && updatedAt != null) {
          status[doc.id] = CameraHealth(state: state, updatedAt: updatedAt);
        }
      }
      return status;
    });
  }

  Future<RemoteCameraView> openRemoteCameraView(
    String homeId,
    String cameraId,
  ) =>
      RemoteCameraView.open(
        firestore: _db,
        homeId: homeId,
        cameraId: cameraId,
      );

  Stream<HubStatusDoc?> watchHubStatus(String homeId) {
    return _db
        .collection('homes')
        .doc(homeId)
        .collection('hubStatus')
        .doc('current')
        .snapshots()
        .map((snap) {
      final data = snap.data();
      if (!snap.exists || data == null) return null;
      return HubStatusDoc.fromMap(data);
    });
  }

  Stream<List<AlertDoc>> watchAlerts(String homeId, {int limit = 50}) {
    return _db
        .collection('homes')
        .doc(homeId)
        .collection('alerts')
        .orderBy('serverAt', descending: true)
        .limit(limit)
        .snapshots()
        .map((snap) {
      final list = snap.docs
          .map((d) => AlertDoc.fromMap(d.id, d.data()))
          .toList();
      // Open alerts pinned first, preserving serverAt desc within each group.
      list.sort((a, b) {
        if (a.isOpen != b.isOpen) return a.isOpen ? -1 : 1;
        final aMs = a.serverAt?.millisecondsSinceEpoch ?? a.detectedAtMs;
        final bMs = b.serverAt?.millisecondsSinceEpoch ?? b.detectedAtMs;
        return bMs.compareTo(aMs);
      });
      return list;
    });
  }

  Stream<AlertDoc?> watchAlert(String homeId, String alertId) {
    return _db
        .collection('homes')
        .doc(homeId)
        .collection('alerts')
        .doc(alertId)
        .snapshots()
        .map((snap) {
      final data = snap.data();
      if (!snap.exists || data == null) return null;
      return AlertDoc.fromMap(snap.id, data);
    });
  }

  Stream<List<NoteDoc>> watchNotes(String homeId, {int limit = 150}) {
    return _db
        .collection('homes')
        .doc(homeId)
        .collection('notes')
        .orderBy('detectedAt', descending: true)
        .limit(limit)
        .snapshots()
        .map((snap) =>
            snap.docs.map((d) => NoteDoc.fromMap(d.id, d.data())).toList());
  }

  Stream<List<RollupDoc>> watchRollups(String homeId, {int limit = 48}) {
    return _db
        .collection('homes')
        .doc(homeId)
        .collection('rollups')
        .orderBy('hourStart', descending: true)
        .limit(limit)
        .snapshots()
        .map((snap) =>
            snap.docs.map((d) => RollupDoc.fromMap(d.id, d.data())).toList());
  }

  Stream<List<RuleDoc>> watchRules(String homeId) {
    return _db
        .collection('homes')
        .doc(homeId)
        .collection('rules')
        .snapshots()
        .map((snap) {
      final list =
          snap.docs.map((d) => RuleDoc.fromMap(d.id, d.data())).toList();
      list.sort((a, b) => b.updatedAtMs.compareTo(a.updatedAtMs));
      return list;
    });
  }

  /// Creates or updates a rule directly in `homes/{homeId}/rules/{ruleId}`
  /// matching `firestore.rules` (`validRule` / `validRuleUpdate`).
  Future<String> upsertRule({
    required String homeId,
    required RuleDoc rule,
  }) async {
    final col = _db.collection('homes').doc(homeId).collection('rules');
    final id = rule.id.trim().isNotEmpty
        ? rule.id.trim()
        : 'rule-${DateTime.now().millisecondsSinceEpoch}';
    final normalized = RuleDoc(
      id: id,
      text: rule.text,
      humanSummary: rule.humanSummary,
      clauses: rule.clauses,
      ambiguities: rule.ambiguities,
      unsupported: rule.unsupported,
      state: rule.state,
      urgent: rule.urgent,
      cooldownMin: rule.cooldownMin,
      builtIn: rule.builtIn,
      locked: rule.locked,
      createdBy: rule.createdBy,
      updatedAtMs: rule.updatedAtMs > 0
          ? rule.updatedAtMs
          : DateTime.now().millisecondsSinceEpoch,
      version: rule.version,
    );
    await col.doc(id).set(normalized.toFirestoreMap());
    return id;
  }

  /// Pauses or activates an unlocked synced rule in Firestore.
  Future<void> setRuleActive({
    required String homeId,
    required RuleDoc rule,
    required bool active,
  }) async {
    if (rule.locked) return;
    final ref =
        _db.collection('homes').doc(homeId).collection('rules').doc(rule.id);
    await ref.update({
      'state': active ? 'active' : 'paused',
      'updatedAt': DateTime.now().millisecondsSinceEpoch,
      'version': (rule.version + 1).clamp(1, 10000),
    });
  }

  /// Deletes an unlocked synced rule from Firestore.
  Future<void> deleteRule({
    required String homeId,
    required RuleDoc rule,
  }) async {
    if (rule.locked) return;
    await _db
        .collection('homes')
        .doc(homeId)
        .collection('rules')
        .doc(rule.id)
        .delete();
  }

  /// Live contacts list (readable by owner per deployed firestore.rules;
  /// gracefully emits an empty list on permission-denied for non-owner caregivers).
  Stream<List<ContactDoc>> watchContacts(String homeId) {
    return _db
        .collection('homes')
        .doc(homeId)
        .collection('contacts')
        .snapshots()
        .map((snap) {
          final list = snap.docs
              .map((d) => ContactDoc.fromMap(d.id, d.data()))
              .toList();
          list.sort((a, b) => a.isMain == b.isMain ? 0 : (a.isMain ? -1 : 1));
          return list;
        })
        .handleError((_) {});
  }

  /// Transactional acknowledgement matching live firestore.rules & CONTRACT.md §6.
  Future<AckResult> acknowledgeAlert({
    required String homeId,
    required String alertId,
    required String uid,
    required String displayName,
    String? outcome,
    String? note,
  }) async {
    final safeName =
        displayName.trim().isEmpty ? 'Caregiver' : displayName.trim();
    final clippedName =
        safeName.length > 100 ? safeName.substring(0, 100) : safeName;
    final cleanNote = note?.trim();
    final clippedNote = (cleanNote != null && cleanNote.isNotEmpty)
        ? (cleanNote.length > 280 ? cleanNote.substring(0, 280) : cleanNote)
        : null;

    final ref = _db
        .collection('homes')
        .doc(homeId)
        .collection('alerts')
        .doc(alertId);

    return _db.runTransaction<AckResult>((tx) async {
      final snap = await tx.get(ref);
      final data = snap.data();
      if (!snap.exists || data == null) {
        throw StateError('Alert not found.');
      }

      final existingAckBy = (data['ackBy'] as String?) ?? '';
      final existingAckByName = (data['ackByName'] as String?) ?? 'Someone';
      final existingAckAt = timestampToDateTime(data['ackAt']);
      final status = (data['status'] as String?) ?? 'open';

      if (existingAckBy.isEmpty && status == 'open') {
        final patch = <String, dynamic>{
          'ackBy': uid,
          'ackByName': clippedName,
          'ackAt': FieldValue.serverTimestamp(),
          'status': 'acknowledged',
          if (outcome != null &&
              const ['real', 'false_alarm', 'other'].contains(outcome))
            'ackOutcome': outcome,
          'ackNote': ?clippedNote,
        };
        tx.update(ref, patch);
        return const AckResult(wasFirstAck: true, updatedOwnOutcome: false);
      }

      if (existingAckBy == uid) {
        final patch = <String, dynamic>{
          if (outcome != null &&
              const ['real', 'false_alarm', 'other'].contains(outcome))
            'ackOutcome': outcome,
          'ackNote': ?clippedNote,
        };
        if (patch.isNotEmpty) {
          tx.update(ref, patch);
        }
        return const AckResult(wasFirstAck: false, updatedOwnOutcome: true);
      }

      // Already handled by someone else -> append to alsoSeenBy.
      final beforeSeen = (data['alsoSeenBy'] is List)
          ? List<Map<String, dynamic>>.from(
              (data['alsoSeenBy'] as List)
                  .whereType<Map>()
                  .map((e) => Map<String, dynamic>.from(e)),
            )
          : <Map<String, dynamic>>[];

      final alreadyInSeen = beforeSeen.any((e) => e['uid'] == uid);
      if (!alreadyInSeen && beforeSeen.length < 20) {
        final nextSeen = [
          ...beforeSeen,
          {
            'uid': uid,
            'name': clippedName,
            'at': DateTime.now().millisecondsSinceEpoch,
          },
        ];
        tx.update(ref, {'alsoSeenBy': nextSeen});
      }

      return AckResult(
        wasFirstAck: false,
        updatedOwnOutcome: false,
        alreadyHandledBy: existingAckByName,
        alreadyHandledAt: existingAckAt,
      );
    });
  }

  /// Sends an Ask command to the Home Hub and waits up to [timeout] for answers/{commandId}.
  Future<AnswerDoc?> sendAskCommand({
    required String homeId,
    required String uid,
    required String question,
    required int rangeStartMs,
    required int rangeEndMs,
    required Duration timeout,
  }) async {
    final clippedQ =
        question.length > 1000 ? question.substring(0, 1000) : question;
    final cmdRef =
        _db.collection('homes').doc(homeId).collection('commands').doc();
    final ansRef = _db
        .collection('homes')
        .doc(homeId)
        .collection('answers')
        .doc(cmdRef.id);

    final completer = Completer<AnswerDoc?>();
    late final StreamSubscription<DocumentSnapshot<Map<String, dynamic>>> sub;

    sub = ansRef.snapshots().listen(
      (snap) {
        final data = snap.data();
        if (snap.exists && data != null && !completer.isCompleted) {
          completer.complete(AnswerDoc.fromHubMap(data));
        }
      },
      onError: (_) {
        if (!completer.isCompleted) completer.complete(null);
      },
    );

    try {
      await cmdRef.set({
        'kind': 'ask',
        'from': uid,
        'detectedAt': DateTime.now().millisecondsSinceEpoch,
        'serverAt': FieldValue.serverTimestamp(),
        'payload': {
          'question': clippedQ,
          'rangeStart': rangeStartMs,
          'rangeEnd': rangeEndMs,
        },
        'status': 'pending',
      });

      return await completer.future
          .timeout(timeout, onTimeout: () => null);
    } finally {
      await sub.cancel();
    }
  }

  /// Writes a privacy command (minutes: 0 | 15 | 30 | 60) matching live firestore.rules.
  Future<void> sendPrivacyCommand({
    required String homeId,
    required String uid,
    required int minutes,
  }) async {
    if (!const [0, 15, 30, 60].contains(minutes)) {
      throw ArgumentError('minutes must be 0, 15, 30, or 60');
    }
    await _db.collection('homes').doc(homeId).collection('commands').add({
      'kind': 'privacy',
      'from': uid,
      'detectedAt': DateTime.now().millisecondsSinceEpoch,
      'serverAt': FieldValue.serverTimestamp(),
      'payload': {'minutes': minutes},
      'status': 'pending',
    });
  }

  Future<void> registerFcmToken({
    required String homeId,
    required String uid,
    required String token,
  }) async {
    final ref = _db
        .collection('homes')
        .doc(homeId)
        .collection('members')
        .doc(uid);
    await ref.update({
      'fcmTokens': FieldValue.arrayUnion([token]),
    });
  }

  Future<void> updateZones({
    required String homeId,
    required List<HomeZone> zones,
    String? cameraId,
  }) async {
    final home = _db.collection('homes').doc(homeId);
    await _db.runTransaction((tx) async {
      final snapshot = await tx.get(home);
      final stored = snapshot.data()?['zones'];
      final existing = stored is List
          ? stored.whereType<Map>().toList()
          : const <Map>[];
      final preserved = cameraId == null
          ? existing.where((zone) => zone['cameraId'] is String).toList()
          : existing.where((zone) => zone['cameraId'] != cameraId).toList();
      final next = zones
          .map(
            (zone) => HomeZone(
              id: zone.id,
              name: zone.name,
              type: zone.type,
              points: zone.points,
              cameraId: cameraId ?? zone.cameraId,
              overlapGroup: zone.overlapGroup,
            ).toMap(),
          )
          .toList();
      if (preserved.length + next.length > 16) {
        throw StateError('A home can have up to 16 zones across all cameras.');
      }
      tx.update(home, {
        'zones': [...preserved, ...next],
      });
    });
  }

  Future<void> removeFcmToken({
    required String homeId,
    required String uid,
    required String token,
  }) async {
    final ref = _db
        .collection('homes')
        .doc(homeId)
        .collection('members')
        .doc(uid);
    await ref.update({
      'fcmTokens': FieldValue.arrayRemove([token]),
    });
  }
}
