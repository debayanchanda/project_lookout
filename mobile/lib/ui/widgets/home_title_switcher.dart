import 'package:flutter/material.dart';
import '../theme.dart';
import 'lookout_header.dart';
import 'liquid_glass.dart';

/// Top-left AppBar title with Lookout mark and, when the user belongs to
/// multiple homes, a dropdown menu to switch between hubs.
class HomeTitleSwitcher extends StatelessWidget {
  const HomeTitleSwitcher({
    super.key,
    required this.activeHomeId,
    required this.activeHomeName,
    this.availableHomeIds = const [],
    this.homeNames = const {},
    this.onSelectHome,
  });

  final String activeHomeId;
  final String activeHomeName;
  final List<String> availableHomeIds;
  final Map<String, String> homeNames;
  final ValueChanged<String>? onSelectHome;

  static String _shortId(String id) => id.length > 6 ? id.substring(0, 6) : id;

  @override
  Widget build(BuildContext context) {
    final canSwitch = availableHomeIds.length > 1 && onSelectHome != null;
    if (!canSwitch) return _title(canSwitch: false);

    final media = MediaQuery.of(context);
    final nativeGlass =
        Theme.of(context).platform == TargetPlatform.iOS &&
        !media.accessibleNavigation &&
        !media.disableAnimations &&
        !media.highContrast &&
        media.textScaler.scale(14) <= 18;
    if (nativeGlass) {
      return GlassMenu(
        semanticLabel: 'Switch home, $activeHomeName',
        menuSemanticLabel: 'Homes',
        trigger: _title(canSwitch: true),
        autoAdjustToScreen: true,
        menuWidth: 248,
        menuBorderRadius: 24,
        itemBorderRadius: 16,
        menuPadding: const EdgeInsets.all(4),
        opaqueColor: GlassAccessibilityData.of(context).reduceTransparency
            ? LookoutTheme.cardBg
            : null,
        enableInteractionGlow: false,
        items: [
          for (var i = 0; i < availableHomeIds.length; i++)
            _glassItem(availableHomeIds[i], i),
        ],
      );
    }

    return PopupMenuButton<String>(
      tooltip: 'Switch home',
      initialValue: activeHomeId,
      position: PopupMenuPosition.under,
      offset: const Offset(0, 6),
      color: LookoutTheme.cardBg,
      surfaceTintColor: Colors.transparent,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(16),
        side: const BorderSide(color: LookoutTheme.border),
      ),
      onSelected: (id) {
        if (id != activeHomeId) {
          onSelectHome?.call(id);
        }
      },
      itemBuilder: (context) => [
        for (var i = 0; i < availableHomeIds.length; i++)
          _buildItem(availableHomeIds[i], i),
      ],
      child: _title(canSwitch: true),
    );
  }

  Widget _title({required bool canSwitch}) =>
      LookoutTitlePill(title: activeHomeName, canSwitch: canSwitch);

  String _homeLabel(String id, int index) {
    if (id == activeHomeId) return activeHomeName;
    final name = homeNames[id]?.trim();
    return name != null && name.isNotEmpty ? name : 'Home ${index + 1}';
  }

  GlassMenuItem _glassItem(String id, int index) {
    final selected = id == activeHomeId;
    return GlassMenuItem(
      title: _homeLabel(id, index),
      subtitle: _shortId(id),
      height: 52,
      semanticsSelected: selected,
      titleStyle: const TextStyle(color: LookoutTheme.ink),
      subtitleStyle: const TextStyle(color: LookoutTheme.muted),
      trailing: selected
          ? const Icon(Icons.check_rounded, color: LookoutTheme.primary)
          : null,
      onTap: () {
        if (!selected) onSelectHome?.call(id);
      },
    );
  }

  PopupMenuItem<String> _buildItem(String id, int index) {
    final isSelected = id == activeHomeId;
    return PopupMenuItem<String>(
      value: id,
      child: Row(
        children: [
          Icon(
            isSelected ? Icons.check_rounded : Icons.home_outlined,
            size: 18,
            color: isSelected ? LookoutTheme.primary : LookoutTheme.muted,
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  _homeLabel(id, index),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 14,
                    fontWeight: isSelected ? FontWeight.w700 : FontWeight.w600,
                    color: isSelected ? LookoutTheme.primary : LookoutTheme.ink,
                  ),
                ),
                Text(
                  _shortId(id),
                  style: const TextStyle(
                    fontSize: 11.5,
                    color: LookoutTheme.muted,
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
