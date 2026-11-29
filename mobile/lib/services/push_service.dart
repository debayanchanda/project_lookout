import 'dart:async';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';
import 'firestore_repo.dart';

class PushService {
  PushService({
    required this.repo,
    FirebaseMessaging? messaging,
  }) : _messaging = messaging ?? FirebaseMessaging.instance;

  final FirestoreRepo repo;
  final FirebaseMessaging _messaging;

  StreamSubscription<String>? _tokenSub;
  String? _activeToken;
  String? _activeHomeId;
  String? _activeUid;

  Future<void> initForHome({
    required String homeId,
    required String uid,
    required void Function(String alertId) onAlertTap,
  }) async {
    _activeHomeId = homeId;
    _activeUid = uid;

    try {
      await _messaging.requestPermission(
        alert: true,
        badge: true,
        sound: true,
        criticalAlert: false,
      );

      // ignore: deprecated_member_use
      final token = await _messaging.getToken();
      if (token != null && token.isNotEmpty) {
        _activeToken = token;
        await _safeRegister(homeId, uid, token);
      }

      await _tokenSub?.cancel();
      // ignore: deprecated_member_use
      _tokenSub = _messaging.onTokenRefresh.listen((newToken) {
        _activeToken = newToken;
        _safeRegister(homeId, uid, newToken);
      });

      FirebaseMessaging.onMessageOpenedApp.listen((message) {
        final alertId = message.data['alertId'] as String?;
        if (alertId != null && alertId.isNotEmpty) {
          onAlertTap(alertId);
        }
      });

      final initial = await _messaging.getInitialMessage();
      final initAlertId = initial?.data['alertId'] as String?;
      if (initAlertId != null && initAlertId.isNotEmpty) {
        onAlertTap(initAlertId);
      }
    } catch (e) {
      // Expected on iOS with free Apple ID (no APNs entitlement); live Firestore alerts still work.
      debugPrint('PushService init note (falling back to live Firestore): $e');
    }
  }

  Future<void> _safeRegister(String homeId, String uid, String token) async {
    try {
      await repo.registerFcmToken(homeId: homeId, uid: uid, token: token);
    } catch (e) {
      debugPrint('registerFcmToken note: $e');
    }
  }

  Future<void> cleanupOnSignOut() async {
    final homeId = _activeHomeId;
    final uid = _activeUid;
    final token = _activeToken;
    await _tokenSub?.cancel();
    _tokenSub = null;
    if (homeId != null && uid != null && token != null) {
      try {
        await repo.removeFcmToken(homeId: homeId, uid: uid, token: token);
      } catch (e) {
        debugPrint('removeFcmToken note: $e');
      }
    }
    _activeToken = null;
    _activeHomeId = null;
    _activeUid = null;
  }
}
