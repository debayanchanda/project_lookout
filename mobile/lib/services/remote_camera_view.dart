import 'dart:async';

import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:cloud_functions/cloud_functions.dart';
import 'package:flutter/foundation.dart';

/// The time-limited Firebase signaling session for one paired viewer.
class RemoteCameraView {
  RemoteCameraView._(this._view, this.expiresAt, this.iceServers);

  final DocumentReference<Map<String, dynamic>> _view;
  final DateTime expiresAt;
  final List<Map<String, dynamic>> iceServers;
  StreamSubscription<DocumentSnapshot<Map<String, dynamic>>>? _subscription;
  Completer<String>? _answer;
  Timer? _expiration;
  bool _closed = false;

  static Future<RemoteCameraView> open({
    required FirebaseFirestore firestore,
    required String homeId,
    required String cameraId,
  }) async {
    final callable = FirebaseFunctions.instanceFor(region: 'us-central1')
        .httpsCallable(
          'openRemoteCameraView',
          options: HttpsCallableOptions(timeout: const Duration(seconds: 10)),
        );
    final result = await callable.call<Map<String, dynamic>>({
      'homeId': homeId,
      'cameraId': cameraId,
    });
    final reply = result.data;
    final sessionId = reply['sessionId'];
    final expiresAtMs = reply['expiresAt'];
    final servers = reply['iceServers'];
    if (sessionId is! String ||
        !RegExp(r'^[A-Za-z0-9_-]{8,128}$').hasMatch(sessionId) ||
        expiresAtMs is! num ||
        servers is! List) {
      throw const FormatException(
        'The Hub returned an invalid remote session.',
      );
    }
    final view = firestore
        .collection('homes')
        .doc(homeId)
        .collection('cameraViews')
        .doc(sessionId);
    final expiresAt = DateTime.fromMillisecondsSinceEpoch(expiresAtMs.toInt());
    return RemoteCameraView._(
      view,
      expiresAt,
      servers.whereType<Map>().map(Map<String, dynamic>.from).toList(),
    );
  }

  Future<String> exchangeOffer(String offer, VoidCallback onLost) async {
    final remaining = expiresAt.difference(DateTime.now());
    if (_closed || remaining <= Duration.zero) {
      throw StateError('The remote viewing session ended.');
    }
    final answer = _answer = Completer<String>();
    final response = answer.future.timeout(const Duration(seconds: 22));
    void end() {
      if (_closed) return;
      if (!answer.isCompleted) {
        answer.completeError(StateError('The remote viewing session ended.'));
      }
      onLost();
    }

    _expiration = Timer(remaining, end);
    _subscription = _view.snapshots().listen((snapshot) {
      final data = snapshot.data();
      if (data == null || data['closed'] == true) {
        end();
        return;
      }
      final sdp = data['answer'];
      if (sdp is String && sdp.isNotEmpty && !answer.isCompleted) {
        answer.complete(sdp);
      }
    }, onError: (Object _) => end());
    unawaited(_view.update({'offer': offer}).catchError((Object _) => end()));
    return response;
  }

  Future<void> dispose() async {
    if (_closed) return;
    _closed = true;
    _expiration?.cancel();
    final answer = _answer;
    if (answer != null && !answer.isCompleted) {
      answer.completeError(StateError('The remote viewing session ended.'));
    }
    await _subscription?.cancel();
    try {
      await _view.update({'closed': true}).timeout(const Duration(seconds: 3));
    } catch (_) {
      // A viewer that lost access may be unable to close it in Firestore.
    }
  }
}
