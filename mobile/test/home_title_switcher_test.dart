import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lookout_mobile/ui/widgets/home_title_switcher.dart';

void main() {
  testWidgets('renders plain title without dropdown when only one home exists',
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
  });

  testWidgets('opens dropdown and switches hubs when multiple homes exist',
      (tester) async {
    String? selected;
    await tester.pumpWidget(
      MaterialApp(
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
              homeNames: const {
                'w6bfw2abcdef': "Dad's house",
              },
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

  testWidgets('selecting the already-active home does not invoke onSelectHome',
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
  });
}
