import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lookout_mobile/ui/widgets/home_title_switcher.dart';
import 'package:lookout_mobile/ui/widgets/liquid_glass.dart';
import 'package:lookout_mobile/ui/widgets/lookout_header.dart';

void main() {
  testWidgets('keeps the iOS title and actions within a narrow header', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(320, 640);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(
      MaterialApp(
        theme: ThemeData(platform: TargetPlatform.iOS),
        home: LookoutPageScaffold(
          title: 'Room Zones',
          homeName: 'A long home name with several rooms',
          actions: [TextButton(onPressed: () {}, child: const Text('Save'))],
          body: const SizedBox.expand(),
        ),
      ),
    );

    final title = find.byType(LookoutTitlePill);
    expect(
      find.descendant(of: title, matching: find.byType(GlassContainer)),
      findsOneWidget,
    );
    expect(find.text('Save'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('switches homes through the iOS glass menu', (tester) async {
    String? selected;
    await tester.pumpWidget(
      MaterialApp(
        theme: ThemeData(platform: TargetPlatform.iOS),
        home: Scaffold(
          appBar: AppBar(
            title: HomeTitleSwitcher(
              activeHomeId: 'home-a',
              activeHomeName: "Mum's flat",
              availableHomeIds: const ['home-a', 'home-b'],
              homeNames: const {'home-b': "Dad's house"},
              onSelectHome: (id) => selected = id,
            ),
          ),
        ),
      ),
    );

    await tester.tap(find.byType(GlassMenu));
    await tester.pumpAndSettle();
    await tester.tap(find.text("Dad's house"));
    await tester.pumpAndSettle();

    expect(selected, 'home-b');
    expect(tester.takeException(), isNull);
  });

  testWidgets('uses the standard menu at large iOS text sizes', (tester) async {
    await tester.pumpWidget(
      MaterialApp(
        theme: ThemeData(platform: TargetPlatform.iOS),
        home: Scaffold(
          appBar: AppBar(
            title: MediaQuery(
              data: const MediaQueryData(textScaler: TextScaler.linear(2)),
              child: HomeTitleSwitcher(
                activeHomeId: 'home-a',
                activeHomeName: "Mum's flat",
                availableHomeIds: const ['home-a', 'home-b'],
                onSelectHome: (_) {},
              ),
            ),
          ),
        ),
      ),
    );

    expect(find.byType(PopupMenuButton<String>), findsOneWidget);
  });

  testWidgets(
    'renders plain title without dropdown when only one home exists',
    (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            appBar: AppBar(
              title: HomeTitleSwitcher(
                activeHomeId: 'home-1',
                activeHomeName: "Mum's flat",
                availableHomeIds: const ['home-1'],
                onSelectHome: (_) {},
              ),
            ),
          ),
        ),
      );

      expect(find.text("Mum's flat"), findsOneWidget);
      expect(find.byIcon(Icons.keyboard_arrow_down_rounded), findsNothing);
      expect(find.byType(PopupMenuButton<String>), findsNothing);
    },
  );

  testWidgets('opens the Android dropdown and switches homes', (tester) async {
    String? selected;
    await tester.pumpWidget(
      MaterialApp(
        theme: ThemeData(platform: TargetPlatform.android),
        home: Scaffold(
          appBar: AppBar(
            title: HomeTitleSwitcher(
              activeHomeId: 'HZGtvao8DNIOGbRtILID',
              activeHomeName: "Mum's flat",
              availableHomeIds: const [
                'w6bfw2abcdef',
                'HZGtvao8DNIOGbRtILID',
                'Ut3eWn999999',
              ],
              homeNames: const {'w6bfw2abcdef': "Dad's house"},
              onSelectHome: (id) => selected = id,
            ),
          ),
        ),
      ),
    );

    expect(find.text("Mum's flat"), findsOneWidget);
    expect(find.byIcon(Icons.keyboard_arrow_down_rounded), findsOneWidget);

    await tester.tap(find.byType(PopupMenuButton<String>));
    await tester.pumpAndSettle();

    expect(find.text("Dad's house"), findsOneWidget);
    expect(find.text('w6bfw2'), findsOneWidget);
    expect(find.text('Home 3'), findsOneWidget);
    expect(find.text('Ut3eWn'), findsOneWidget);

    await tester.tap(find.text("Dad's house"));
    await tester.pumpAndSettle();

    expect(selected, 'w6bfw2abcdef');
  });

  testWidgets(
    'selecting the already-active home does not invoke onSelectHome',
    (tester) async {
      var calls = 0;
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            appBar: AppBar(
              title: HomeTitleSwitcher(
                activeHomeId: 'home-a',
                activeHomeName: "Mum's flat",
                availableHomeIds: const ['home-a', 'home-b'],
                onSelectHome: (_) => calls++,
              ),
            ),
          ),
        ),
      );

      await tester.tap(find.byType(PopupMenuButton<String>));
      await tester.pumpAndSettle();

      await tester.tap(find.text("Mum's flat").last);
      await tester.pumpAndSettle();

      expect(calls, 0);
    },
  );
}
