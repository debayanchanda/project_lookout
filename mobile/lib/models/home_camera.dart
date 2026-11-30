class HomeCamera {
  const HomeCamera._({
    required this.id,
    required this.name,
    required this.signalUrl,
  });

  final String id;
  final String name;
  final Uri signalUrl;

  /// Local go2rtc JPEG snapshot URL for this camera (Wi-Fi only).
  Uri get snapshotUrl => signalUrl.replace(path: '/api/frame.jpeg');

  static final _streamPattern = RegExp(r'^[A-Za-z0-9_-]{1,64}$');
  static final _originPattern = RegExp(
    r'^https?://[a-z0-9.-]+(?::[0-9]{1,5})?/?$',
    caseSensitive: false,
  );
  static final _localName = RegExp(
    r'^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+local$',
  );

  static HomeCamera? fromMap(String id, Map<String, dynamic> data) {
    final name = data['name'];
    final stream = data['stream'];
    final rawHubUrl = data['hubUrl'];
    if (name is! String ||
        name.trim().isEmpty ||
        name.trim().length > 80 ||
        stream is! String ||
        !_streamPattern.hasMatch(stream) ||
        rawHubUrl is! String ||
        !_originPattern.hasMatch(rawHubUrl.trim())) {
      return null;
    }

    final hub = Uri.tryParse(rawHubUrl.trim());
    if (hub == null ||
        (hub.hasPort && (hub.port < 1 || hub.port > 65535)) ||
        !_isLocalHost(hub.host)) {
      return null;
    }

    return HomeCamera._(
      id: id,
      name: name.trim(),
      signalUrl: hub.replace(
        path: '/api/webrtc',
        queryParameters: {'src': stream},
      ),
    );
  }

  static bool _isLocalHost(String host) {
    if (_localName.hasMatch(host)) return true;

    final octets = host.split('.');
    if (octets.length != 4) return false;
    final numbers = octets.map(int.tryParse).toList();
    for (var i = 0; i < numbers.length; i++) {
      final n = numbers[i];
      if (n == null || n < 0 || n > 255 || n.toString() != octets[i]) {
        return false;
      }
    }
    final first = numbers[0]!;
    final second = numbers[1]!;
    return first == 10 ||
        (first == 172 && second >= 16 && second <= 31) ||
        (first == 192 && second == 168) ||
        (first == 169 && second == 254);
  }
}

class CameraHealth {
  const CameraHealth({required this.state, required this.updatedAt});

  final String state;
  final DateTime updatedAt;

  String? statusAt(DateTime now) {
    if (now.difference(updatedAt) > const Duration(minutes: 2)) return null;
    return switch (state) {
      'online' => 'Online',
      'offline' => 'Offline',
      'connecting' => 'Connecting…',
      _ => null,
    };
  }
}
