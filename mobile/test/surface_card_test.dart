import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lookout_mobile/ui/widgets/liquid_glass.dart';

void main() {
  testWidgets('SurfaceCard is opaque (no backdrop blur) and tappable',
      (tester) async {
    var taps = 0;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: SurfaceCard(onTap: () => taps++, child: const Text('Card')),
        ),
      ),
    );
    expect(find.byType(BackdropFilter), findsNothing);
    await tester.tap(find.text('Card'));
    expect(taps, 1);
  });
}
