import 'package:flutter/material.dart';
import '../theme.dart';

export 'package:liquid_glass_widgets/liquid_glass_widgets.dart';

/// Neutral wallpaper behind the Liquid Glass chrome.
///
/// Real iOS Liquid Glass is *clear*: it takes its colour from the content that
/// scrolls underneath, never from a tint of its own. So the backdrop is a
/// quiet warm-grey gradient with no coloured orbs.
class LookoutGlassBackground extends StatelessWidget {
  const LookoutGlassBackground({super.key});

  @override
  Widget build(BuildContext context) {
    return const DecoratedBox(
      decoration: BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topCenter,
          end: Alignment.bottomCenter,
          colors: [Color(0xFFF7F6F3), LookoutTheme.surfaceBg],
        ),
      ),
      child: SizedBox.expand(),
    );
  }
}

/// iOS inset-grouped content card: opaque, flat, continuous corners.
///
/// Apple reserves Liquid Glass for the navigation/control layer (bars,
/// toolbars, sheets, floating controls). Content cards stay solid so text is
/// readable and glass never nests inside glass.
class SurfaceCard extends StatelessWidget {
  const SurfaceCard({
    super.key,
    required this.child,
    this.padding = const EdgeInsets.all(16),
    this.margin,
    this.borderRadius = const BorderRadius.all(Radius.circular(22)),
    this.baseColor,
    this.borderColor,
    this.borderWidth = 1,
    this.onTap,
  });

  final Widget child;
  final EdgeInsetsGeometry padding;
  final EdgeInsetsGeometry? margin;
  final BorderRadius borderRadius;
  final Color? baseColor;
  final Color? borderColor;
  final double borderWidth;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final shape = RoundedSuperellipseBorder(
      borderRadius: borderRadius,
      side: borderColor == null
          ? BorderSide.none
          : BorderSide(color: borderColor!, width: borderWidth),
    );
    return Padding(
      padding: margin ?? EdgeInsets.zero,
      child: Material(
        color: baseColor ?? LookoutTheme.cardBg,
        shape: shape,
        clipBehavior: Clip.antiAlias,
        child: onTap == null
            ? Padding(padding: padding, child: child)
            : InkWell(
                onTap: onTap,
                splashFactory: NoSplash.splashFactory,
                highlightColor: Colors.black.withValues(alpha: 0.05),
                child: Padding(padding: padding, child: child),
              ),
      ),
    );
  }
}

/// Gives sheets enough room to scroll with the keyboard or large text.
class LookoutSheetBody extends StatelessWidget {
  const LookoutSheetBody({super.key, required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      top: false,
      child: SingleChildScrollView(
        padding: EdgeInsets.fromLTRB(
          20,
          8,
          20,
          24 + MediaQuery.viewInsetsOf(context).bottom,
        ),
        child: child,
      ),
    );
  }
}
