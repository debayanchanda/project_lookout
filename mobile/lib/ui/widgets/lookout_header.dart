import 'package:flutter/material.dart';
import '../theme.dart';
import 'liquid_glass.dart';
import 'lookout_mark.dart';

class LookoutGlassAppBar extends GlassAppBar {
  const LookoutGlassAppBar({
    super.key,
    required super.title,
    super.leading,
    super.actions,
  }) : super(
         centerTitle: false,
         surfaceStyle: GlassAppBarSurfaceStyle.transparent,
       );

  static const height = 44.0;
}

class LookoutTitlePill extends StatelessWidget {
  const LookoutTitlePill({
    super.key,
    required this.title,
    this.subtitle,
    this.canSwitch = false,
  });

  final String title;
  final String? subtitle;
  final bool canSwitch;

  @override
  Widget build(BuildContext context) {
    final showSubtitle = MediaQuery.textScalerOf(context).scale(15) <= 20;
    final label = Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        const LookoutMark(size: 22),
        const SizedBox(width: 7),
        Flexible(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                title,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(
                  color: LookoutTheme.ink,
                  fontSize: 15,
                  fontWeight: FontWeight.w700,
                ),
              ),
              if (showSubtitle && subtitle != null)
                Text(
                  subtitle!,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                    color: LookoutTheme.muted,
                    fontSize: 11,
                  ),
                ),
            ],
          ),
        ),
        if (canSwitch) const Icon(Icons.keyboard_arrow_down_rounded, size: 16),
      ],
    );
    const padding = EdgeInsetsDirectional.fromSTEB(9, 3, 11, 3);

    return ConstrainedBox(
      constraints: const BoxConstraints(minHeight: LookoutTheme.touchTarget),
      child:
          Theme.of(context).platform == TargetPlatform.iOS &&
              !GlassAccessibilityData.of(context).reduceTransparency
          ? GlassContainer(
              padding: padding,
              shape: const LiquidRoundedSuperellipse(borderRadius: 24),
              child: Align(
                alignment: AlignmentDirectional.centerStart,
                widthFactor: 1,
                child: label,
              ),
            )
          : Material(
              color: LookoutTheme.cardBg,
              shape: const StadiumBorder(
                side: BorderSide(color: LookoutTheme.border),
              ),
              child: Padding(
                padding: padding,
                child: Align(
                  alignment: AlignmentDirectional.centerStart,
                  widthFactor: 1,
                  child: label,
                ),
              ),
            ),
    );
  }
}

/// Scrollable pages use [topInset] for the first item, so content can move
/// underneath the toolbar while the controls stay in the safe area.
class LookoutPageScaffold extends StatelessWidget {
  const LookoutPageScaffold({
    super.key,
    required this.title,
    required this.body,
    this.homeName,
    this.actions = const [],
  });

  final String title;
  final String? homeName;
  final Widget body;
  final List<Widget> actions;

  static bool usesGlass(BuildContext context) =>
      Theme.of(context).platform == TargetPlatform.iOS;

  static double topInset(BuildContext context) => usesGlass(context)
      ? MediaQuery.viewPaddingOf(context).top + LookoutGlassAppBar.height + 6
      : 0;

  @override
  Widget build(BuildContext context) {
    if (!usesGlass(context)) {
      return Scaffold(
        appBar: AppBar(title: Text(title), actions: actions),
        body: body,
      );
    }
    return GlassScaffold(
      backgroundColor: LookoutTheme.surfaceBg,
      statusBarStyle: GlassStatusBarStyle.auto,
      topEdgeFade: true,
      topEdgeFadeExtent: 12,
      appBar: LookoutGlassAppBar(
        title: LookoutTitlePill(
          title: homeName ?? title,
          subtitle: homeName == null ? null : title,
        ),
        leading: Navigator.canPop(context)
            ? GlassIconButton(
                size: LookoutTheme.touchTarget,
                semanticLabel: 'Back',
                onPressed: () => Navigator.maybePop(context),
                icon: const Icon(Icons.arrow_back_ios_new_rounded),
              )
            : null,
        actions: actions,
      ),
      body: Material(type: MaterialType.transparency, child: body),
    );
  }
}
