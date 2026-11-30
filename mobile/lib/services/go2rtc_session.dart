import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter_webrtc/flutter_webrtc.dart';

import '../models/home_camera.dart';
import 'remote_camera_view.dart';

/// A single receive-only connection to the paired Hub.
class Go2rtcSession {
  final renderer = RTCVideoRenderer();
  final _http = HttpClient()..connectionTimeout = const Duration(seconds: 5);
  RTCPeerConnection? _peer;
  MediaStream? _syntheticStream;
  RemoteCameraView? _remote;
  Future<void>? _initializingRenderer;
  bool _closed = false;

  Future<void> connect(
    HomeCamera camera, {
    required VoidCallback onFrame,
    required VoidCallback onLost,
    Future<RemoteCameraView> Function()? openRemote,
  }) async {
    _initializingRenderer = renderer.initialize();
    await _initializingRenderer;
    if (_closed) return;
    renderer.onFirstFrameRendered = onFrame;

    final remote = await openRemote?.call();
    if (_closed) {
      await remote?.dispose();
      return;
    }
    _remote = remote;
    final peer = await createPeerConnection({
      'iceServers': remote?.iceServers ?? <Map<String, dynamic>>[],
      'sdpSemantics': 'unified-plan',
    });
    if (_closed) {
      await peer.dispose();
      return;
    }
    _peer = peer;

    peer.onConnectionState = (state) {
      if (!_closed &&
          (state == RTCPeerConnectionState.RTCPeerConnectionStateDisconnected ||
              state == RTCPeerConnectionState.RTCPeerConnectionStateFailed ||
              state == RTCPeerConnectionState.RTCPeerConnectionStateClosed)) {
        onLost();
      }
    };
    peer.onTrack = (event) {
      if (!_closed && event.track.kind == 'video') {
        unawaited(
          _attachTrack(event).catchError((Object error) {
            if (!_closed) onLost();
          }),
        );
      }
    };

    await peer.addTransceiver(
      kind: RTCRtpMediaType.RTCRtpMediaTypeVideo,
      init: RTCRtpTransceiverInit(direction: TransceiverDirection.RecvOnly),
    );
    if (_closed) return;

    final gathering = Completer<void>();
    peer.onIceGatheringState = (state) {
      if (state == RTCIceGatheringState.RTCIceGatheringStateComplete &&
          !gathering.isCompleted) {
        gathering.complete();
      }
    };
    final offer = await peer.createOffer();
    if (_closed) return;
    await peer.setLocalDescription(offer);
    final state = await peer.getIceGatheringState();
    if (state != RTCIceGatheringState.RTCIceGatheringStateComplete) {
      await gathering.future.timeout(
        Duration(seconds: remote == null ? 2 : 8),
        onTimeout: () {},
      );
    }
    if (_closed) return;

    final sdp = (await peer.getLocalDescription())?.sdp;
    if (_closed) return;
    if (sdp == null || sdp.isEmpty) {
      throw const FormatException('The WebRTC offer was empty.');
    }
    final answer = remote == null
        ? await _exchangeOffer(camera.signalUrl, sdp)
        : await remote.exchangeOffer(sdp, onLost);
    final normalized = answer.trim().replaceAll(RegExp(r'\r?\n'), '\r\n');
    if (!normalized.startsWith('v=0\r\n')) {
      throw const FormatException('The Hub did not return a WebRTC answer.');
    }
    if (!_closed) {
      await peer.setRemoteDescription(
        RTCSessionDescription('$normalized\r\n', 'answer'),
      );
    }
  }

  Future<void> _attachTrack(RTCTrackEvent event) async {
    final stream =
        event.streams.firstOrNull ??
        await createLocalMediaStream('lookout-${event.track.id}');
    if (event.streams.isEmpty) {
      if (_closed) {
        await stream.dispose();
        return;
      }
      _syntheticStream = stream;
      await stream.addTrack(event.track);
    }
    if (!_closed) await renderer.setSrcObject(stream: stream);
  }

  Future<String> _exchangeOffer(Uri signalUrl, String sdp) async {
    final request = await _http.postUrl(signalUrl);
    request.followRedirects = false;
    request.headers.contentType = ContentType('application', 'sdp');
    request.headers.set(HttpHeaders.acceptHeader, 'application/sdp');
    request.write(sdp);
    final response = await request.close().timeout(const Duration(seconds: 8));
    if (response.statusCode != HttpStatus.ok &&
        response.statusCode != HttpStatus.created) {
      throw HttpException('Hub returned HTTP ${response.statusCode}.');
    }
    return utf8.decoder
        .bind(response)
        .join()
        .timeout(const Duration(seconds: 4));
  }

  Future<void> dispose() async {
    if (_closed) return;
    _closed = true;
    _http.close(force: true);
    final closingRemote = _remote?.dispose();
    final peer = _peer;
    if (peer != null) {
      peer.onConnectionState = null;
      peer.onTrack = null;
      peer.onIceGatheringState = null;
    }
    renderer.onFirstFrameRendered = null;
    try {
      await _initializingRenderer;
    } catch (_) {
      // A failed renderer allocation still needs its Dart notifier disposed.
    }
    try {
      await renderer.dispose();
    } finally {
      try {
        await _syntheticStream?.dispose();
      } finally {
        try {
          await peer?.dispose();
        } finally {
          await closingRemote;
        }
      }
    }
  }
}
