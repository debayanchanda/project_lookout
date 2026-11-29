import 'dart:convert';
import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'rule_compiler.dart';

class SavedLocalRule {
  SavedLocalRule({
    required this.id,
    required this.compiled,
    required this.urgent,
    required this.cooldownMin,
    required this.active,
  });

  final String id;
  final CompiledRuleResult compiled;
  final bool urgent;
  final int cooldownMin;
  bool active;

  Map<String, dynamic> toMap() => {
        'id': id,
        'compiled': compiled.toStorageMap(),
        'urgent': urgent,
        'cooldownMin': cooldownMin,
        'active': active,
      };

  factory SavedLocalRule.fromMap(Map<String, dynamic> map) {
    final compRaw = map['compiled'];
    return SavedLocalRule(
      id: (map['id'] as String?) ?? '',
      compiled: CompiledRuleResult.fromStorageMap(
        compRaw is Map ? Map<String, dynamic>.from(compRaw) : const {},
      ),
      urgent: (map['urgent'] as bool?) ?? false,
      cooldownMin: (map['cooldownMin'] as num?)?.toInt() ?? 10,
      active: (map['active'] as bool?) ?? true,
    );
  }
}

/// Persists local custom rule drafts on-device via SharedPreferences so they
/// survive restarts until backend rule-write endpoints are deployed (P0-3).
class LocalRulesStore extends ChangeNotifier {
  static const String _prefsKey = 'lookout_local_rule_drafts_v1';

  final List<SavedLocalRule> _rules = [];
  bool _loaded = false;

  List<SavedLocalRule> get rules => List.unmodifiable(_rules);

  Future<void> load() async {
    if (_loaded) return;
    _loaded = true;
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(_prefsKey);
      if (raw == null || raw.isEmpty) return;
      final list = jsonDecode(raw);
      if (list is List) {
        _rules
          ..clear()
          ..addAll(
            list
                .whereType<Map>()
                .map((m) => SavedLocalRule.fromMap(Map<String, dynamic>.from(m))),
          );
        notifyListeners();
      }
    } catch (e) {
      debugPrint('LocalRulesStore load note: $e');
    }
  }

  Future<void> addRule({
    required CompiledRuleResult compiled,
    required bool urgent,
    required int cooldownMin,
  }) async {
    _rules.insert(
      0,
      SavedLocalRule(
        id: 'draft_${DateTime.now().millisecondsSinceEpoch}',
        compiled: compiled,
        urgent: urgent,
        cooldownMin: cooldownMin,
        active: true,
      ),
    );
    notifyListeners();
    await _persist();
  }

  Future<void> toggleRule(String id, bool active) async {
    final idx = _rules.indexWhere((r) => r.id == id);
    if (idx < 0) return;
    _rules[idx].active = active;
    notifyListeners();
    await _persist();
  }

  Future<void> deleteRule(String id) async {
    _rules.removeWhere((r) => r.id == id);
    notifyListeners();
    await _persist();
  }

  Future<void> _persist() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(
        _prefsKey,
        jsonEncode(_rules.map((r) => r.toMap()).toList()),
      );
    } catch (e) {
      debugPrint('LocalRulesStore save note: $e');
    }
  }
}
