import 'package:flutter/material.dart';
import '../theme.dart';
import 'lookout_mark.dart';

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

  static String _shortId(String id) =>
      id.length > 6 ? id.substring(0, 6) : id;

  @override
  Widget build(BuildContext context) {
    final canSwitch = availableHomeIds.length > 1 && onSelectHome != null;
    if (!canSwitch) {
      return Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          const LookoutMark(),
          const SizedBox(width: 8),
          Flexible(
            child: Text(activeHomeName, overflow: TextOverflow.ellipsis),
          ),
        ],
      );
    }

    return PopupMenuButton<String>(
      tooltip: 'Switch home',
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
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 4),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            const LookoutMark(),
            const SizedBox(width: 8),
            Flexible(
              child: Text(activeHomeName, overflow: TextOverflow.ellipsis),
            ),
            const SizedBox(width: 2),
            const Icon(
              Icons.keyboard_arrow_down_rounded,
              size: 20,
              color: LookoutTheme.muted,
            ),
          ],
        ),
      ),
    );
  }

  PopupMenuItem<String> _buildItem(String id, int index) {
    final isSelected = id == activeHomeId;
    final label = isSelected
        ? activeHomeName
        : (homeNames[id]?.trim().isNotEmpty == true
            ? homeNames[id]!.trim()
            : 'Home ${index + 1}');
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
                  label,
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
