import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lookout_mobile/models/home.dart';
import 'package:lookout_mobile/models/home_camera.dart';
import 'package:lookout_mobile/ui/screens/cameras_screen.dart';

void main() {
  testWidgets('remote-enabled homes ask before contacting a LAN camera', (
    tester,
  ) async {
    final camera = HomeCamera.fromMap('camera-1', {
      'name': 'Hallway',
      'stream': 'hallway',
      'hubUrl': 'http://192.168.0.20:1984',
    })!;
    await tester.pumpWidget(
      MaterialApp(
        home: CamerasScreen(
          home: Stream.value(
            const HomeDoc(
              id: 'home',
              name: 'Home',
              timezone: 'UTC',
              ownerUid: 'owner',
              demo: false,
              settings: HomeSettings(),
            ),
          ),
          cameras: Stream.value([camera]),
          cameraHealth: Stream.value({}),
          remoteAccess: Stream.value(true),
          openRemote: (_) => throw StateError('No view should be opened'),
        ),
      ),
    );
    await tester.pump();
    await tester.pump();
    expect(find.text('Home Wi-Fi'), findsOneWidget);
    expect(find.text('Watch remotely'), findsOneWidget);
    expect(find.text('Hallway'), findsOneWidget);
    expect(find.text('Connecting…'), findsNothing);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('privacy changes hide live camera controls', (tester) async {
    final homes = StreamController<HomeDoc?>();
    final cameras = StreamController<List<HomeCamera>>.broadcast();
    addTearDown(homes.close);
    addTearDown(cameras.close);
    await tester.pumpWidget(
      MaterialApp(
        home: CamerasScreen(
          home: homes.stream,
          cameras: cameras.stream,
          cameraHealth: Stream.value({}),
          remoteAccess: Stream.value(true),
          openRemote: (_) => throw StateError('No view should be opened'),
        ),
      ),
    );

    HomeDoc home([DateTime? privacyUntil]) => HomeDoc(
      id: 'home',
      name: 'Home',
      timezone: 'UTC',
      ownerUid: 'owner',
      demo: false,
      settings: const HomeSettings(),
      privacyUntil: privacyUntil,
    );

    homes.add(home());
    await tester.pump();
    cameras.add([]);
    await tester.pump();
    expect(
      find.text('Add a camera in Lookout on the Hub to watch it here.'),
      findsOneWidget,
    );

    homes.add(home(DateTime.now().add(const Duration(minutes: 5))));
    await tester.pump();
    expect(
      find.text('Live video is paused while Privacy Mode is on.'),
      findsOneWidget,
    );
    expect(find.text('Watch remotely'), findsNothing);
    expect(
      find.text('Add a camera in Lookout on the Hub to watch it here.'),
      findsNothing,
    );
    await tester.pumpWidget(const SizedBox.shrink());
  });
}
