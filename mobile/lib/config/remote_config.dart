import 'package:firebase_remote_config/firebase_remote_config.dart';
import 'package:flutter/foundation.dart';

/// Physical underscored Firebase Remote Config keys per CONTRACT.md §11 (v1.1).
class AppConfig {
  const AppConfig({
    required this.cloudFastModel,
    required this.askHubTimeoutSec,
    required this.onDeviceMaxTokensAndroid,
    required this.onDeviceMaxTokensIos,
    required this.minAppVersion,
  });

  final String cloudFastModel;
  final int askHubTimeoutSec;
  final int onDeviceMaxTokensAndroid;
  final int onDeviceMaxTokensIos;
  final String minAppVersion;

  static const AppConfig defaults = AppConfig(
    cloudFastModel: 'gemini-3.8-flash',
    askHubTimeoutSec: 8,
    onDeviceMaxTokensAndroid: 3000,
    onDeviceMaxTokensIos: 3500,
    minAppVersion: '0.1.0',
  );

  static const Map<String, Object> defaultMap = {
    'ai_cloudFastModel': 'gemini-3.8-flash',
    'ai_askHubTimeoutSec': 8,
    'ai_onDeviceMaxTokensAndroid': 3000,
    'ai_onDeviceMaxTokensIos': 3500,
    'app_minVersion': '0.1.0',
  };

  int maxTokensForPlatform(TargetPlatform platform) {
    return platform == TargetPlatform.iOS
        ? onDeviceMaxTokensIos
        : onDeviceMaxTokensAndroid;
  }

  static Future<AppConfig> load() async {
    try {
      final rc = FirebaseRemoteConfig.instance;
      await rc.setConfigSettings(
        RemoteConfigSettings(
          fetchTimeout: const Duration(seconds: 8),
          minimumFetchInterval: const Duration(hours: 1),
        ),
      );
      await rc.setDefaults(defaultMap);
      await rc.fetchAndActivate();

      final cloudModel = rc.getString('ai_cloudFastModel');
      final hubTimeout = rc.getInt('ai_askHubTimeoutSec');
      final maxAndroid = rc.getInt('ai_onDeviceMaxTokensAndroid');
      final maxIos = rc.getInt('ai_onDeviceMaxTokensIos');
      final minVer = rc.getString('app_minVersion');

      return AppConfig(
        cloudFastModel:
            cloudModel.isNotEmpty ? cloudModel : defaults.cloudFastModel,
        askHubTimeoutSec:
            hubTimeout > 0 ? hubTimeout : defaults.askHubTimeoutSec,
        onDeviceMaxTokensAndroid:
            maxAndroid > 0 ? maxAndroid : defaults.onDeviceMaxTokensAndroid,
        onDeviceMaxTokensIos:
            maxIos > 0 ? maxIos : defaults.onDeviceMaxTokensIos,
        minAppVersion: minVer.isNotEmpty ? minVer : defaults.minAppVersion,
      );
    } catch (e) {
      debugPrint('RemoteConfig fallback to defaults: $e');
      return defaults;
    }
  }
}
