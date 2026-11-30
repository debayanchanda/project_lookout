import 'package:flutter_test/flutter_test.dart';
import 'package:lookout_mobile/models/home_camera.dart';

void main() {
  test('builds the go2rtc WHEP URL for a named LAN camera', () {
    final camera = HomeCamera.fromMap('camera-1', {
      'name': 'Hallway',
      'stream': 'hallway_north',
      'hubUrl': 'http://lookout.local:1984',
    });

    expect(camera?.id, 'camera-1');
    expect(camera?.name, 'Hallway');
    expect(camera?.signalUrl.path, '/api/webrtc');
    expect(camera?.signalUrl.host, 'lookout.local');
    expect(camera?.signalUrl.port, 1984);
    expect(camera?.signalUrl.queryParameters, {'src': 'hallway_north'});
    expect(
      camera?.snapshotUrl.toString(),
      'http://lookout.local:1984/api/frame.jpeg?src=hallway_north',
    );
  });

  test('rejects invalid or credential-bearing Hub origins', () {
    for (final hubUrl in [
      'https://user:pass@hub.local',
      'https://hub.local/camera',
      'https://hub.local/?redirect=1',
      'https://hub.local/#camera',
      'rtsp://hub.local',
      'hub.local:1984',
      'http:///api/webrtc',
      'https://example.com',
      'http://127.0.0.1',
      'http://172.32.0.1',
      'http://192.168.0.1:65536',
    ]) {
      expect(
        HomeCamera.fromMap('1', {
          'name': 'Kitchen',
          'stream': 'kitchen_main',
          'hubUrl': hubUrl,
        }),
        isNull,
        reason: hubUrl,
      );
    }
  });

  test('accepts a private IPv4 Hub and rejects an embedded source URL', () {
    final data = {
      'name': 'Kitchen',
      'stream': 'kitchen',
      'hubUrl': 'http://192.168.0.20:1984/',
    };
    expect(
      HomeCamera.fromMap('1', data)?.signalUrl.toString(),
      'http://192.168.0.20:1984/api/webrtc?src=kitchen',
    );
    expect(
      HomeCamera.fromMap('1', {...data, 'stream': 'rtsp://camera.local/feed'}),
      isNull,
    );
  });
}
