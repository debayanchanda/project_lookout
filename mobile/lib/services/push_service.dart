import 'dart:async';
import 'dart:io';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'firestore_repo.dart';

class PushService {
  PushService({
    required this.repo,
    FirebaseMessaging? messaging,
  }) : _messaging = messaging ?? FirebaseMessaging.instance;

  final FirestoreRepo repo;
  final FirebaseMessaging _messaging;
  final FlutterLocalNotificationsPlugin _localNotifications =
      FlutterLocalNotificationsPlugin();

  StreamSubscription<String>? _tokenSub;
  StreamSubscription<RemoteMessage>? _foregroundSub;
  StreamSubscription<RemoteMessage>? _openedSub;
  bool _localNotifReady = false;
  String? _activeToken;
  String? _activeHomeId;
  String? _activeUid;
  String _permissionLabel = 'unknown';
  bool? _hasApnsToken;
  String? _lastError;

  String? get activeToken => _activeToken;
  String get permissionLabel => _permissionLabel;
  bool? get hasApnsToken => _hasApnsToken;
  String? get lastError => _lastError;

  Future<void> refreshRegistration() async {
    final homeId = _activeHomeId;
    final uid = _activeUid;
    if (homeId == null || uid == null) return;
    final oldToken = _activeToken;
    try {
      await _messaging.deleteToken();
    } catch (e) {
      debugPrint('deleteToken note: $e');
    }
    if (oldToken != null && oldToken.isNotEmpty) {
      try {
        await repo.removeFcmToken(homeId: homeId, uid: uid, token: oldToken);
      } catch (_) {}
    }
    _activeToken = null;
    await initForHome(
      homeId: homeId,
      uid: uid,
      onAlertTap: (_) {},
    );
  }

  Future<void> _ensureLocalNotifications(
    void Function(String alertId) onAlertTap,
  ) async {
    if (_localNotifReady || kIsWeb) return;
    try {
      const androidInit =
          AndroidInitializationSettings('@drawable/ic_lookout_notification');
      const darwinInit = DarwinInitializationSettings();
      await _localNotifications.initialize(
        settings: const InitializationSettings(
          android: androidInit,
          iOS: darwinInit,
        ),
        onDidReceiveNotificationResponse: (response) {
          final alertId = response.payload;
          if (alertId != null && alertId.isNotEmpty) {
            onAlertTap(alertId);
          }
        },
      );
      _localNotifReady = true;
    } catch (e) {
      debugPrint('Local notifications init note: $e');
    }
  }

  Future<void> initForHome({
    required String homeId,
    required String uid,
    required void Function(String alertId) onAlertTap,
  }) async {
    _activeHomeId = homeId;
    _activeUid = uid;

    try {
      await _ensureLocalNotifications(onAlertTap);

      final settings = await _messaging.requestPermission(
        alert: true,
        badge: true,
        sound: true,
        criticalAlert: false,
      );
      _permissionLabel = settings.authorizationStatus.name;
      _lastError = null;
      debugPrint('Push authorizationStatus: ${settings.authorizationStatus}');

      // Enable foreground OS banners + sound on iOS.
      await _messaging.setForegroundNotificationPresentationOptions(
        alert: true,
        badge: true,
        sound: true,
      );

      // On iOS, APNs token may take a moment right after first permission grant.
      if (!kIsWeb && Platform.isIOS) {
        String? apns = await _messaging.getAPNSToken();
        if (apns == null) {
          await Future<void>.delayed(const Duration(seconds: 2));
          apns = await _messaging.getAPNSToken();
        }
        _hasApnsToken = apns != null && apns.isNotEmpty;
        debugPrint('iOS APNs token present: $_hasApnsToken');
      }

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

      // Foreground FCM banner on Android (iOS handles foreground presentation natively).
      // Alert / alert_update / hub_status notifications are already rendered natively
      // by LookoutMessagingService with BigPictureStyle and tag-based replacement.
      await _foregroundSub?.cancel();
      _foregroundSub = FirebaseMessaging.onMessage.listen((message) {
        if (kIsWeb || Platform.isIOS) return;
        final kind = message.data['kind'] as String?;
        if (kind == 'alert' || kind == 'alert_update' || kind == 'hub_status') {
          return;
        }
        final notif = message.notification;
        if (notif == null) return;
        final alertId = message.data['alertId'] as String?;
        final severity = (message.data['severity'] as String?) ?? 'urgent';
        final channelId = severity == 'urgent'
            ? 'urgent_alerts'
            : (severity == 'check_in' ? 'check_ins' : 'info');
        final channelName = severity == 'urgent'
            ? 'Urgent safety alerts'
            : (severity == 'check_in' ? 'Check-in alerts' : 'Activity updates');
        _localNotifications.show(
          id: (alertId ?? notif.hashCode.toString()).hashCode,
          title: notif.title ?? 'Lookout safety alert',
          body: notif.body ?? 'Tap to view details.',
          notificationDetails: NotificationDetails(
            android: AndroidNotificationDetails(
              channelId,
              channelName,
              importance: severity == 'urgent'
                  ? Importance.high
                  : (severity == 'check_in'
                      ? Importance.defaultImportance
                      : Importance.low),
              priority: severity == 'urgent'
                  ? Priority.high
                  : Priority.defaultPriority,
              icon: '@drawable/ic_lookout_notification',
            ),
          ),
          payload: alertId,
        );
      });

      await _openedSub?.cancel();
      _openedSub = FirebaseMessaging.onMessageOpenedApp.listen((message) {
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
      _lastError = e.toString();
      debugPrint('PushService init note (falling back to live Firestore): $e');
    }
  }

  Future<void> _safeRegister(String homeId, String uid, String token) async {
    try {
      await repo.registerFcmToken(homeId: homeId, uid: uid, token: token);
    } catch (e) {
      _lastError = 'Firestore token save failed: $e';
      debugPrint('registerFcmToken note: $e');
    }
  }

  Future<void> cleanupOnSignOut() async {
    final homeId = _activeHomeId;
    final uid = _activeUid;
    final token = _activeToken;
    await _tokenSub?.cancel();
    await _foregroundSub?.cancel();
    await _openedSub?.cancel();
    _tokenSub = null;
    _foregroundSub = null;
    _openedSub = null;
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
