import 'package:flutter/material.dart';

class LookoutMark extends StatelessWidget {
  const LookoutMark({super.key, this.size = 28});

  final double size;

  @override
  Widget build(BuildContext context) {
    return Image.asset(
      'assets/brand/lookout-icon.png',
      width: size,
      height: size,
      excludeFromSemantics: true,
    );
  }
}
