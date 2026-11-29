/// Shared UI copy, constants, and CONTRACT v1.1 strings.
class AppConstants {
  static const String appName = 'Lookout';
  static const String appVersion = '0.1.0';
  static const String hybridAiChannel = 'com.lookout.family/hybrid_ai';

  static const String disclaimer =
      'A family safety and awareness assistant. Not a medical device. '
      'It does not contact emergency services. If someone is in danger, '
      'call your local emergency number.';

  /// Shared Ask system instruction (CONTRACT.md §7.2).
  static const String askSystemInstruction =
      "You answer a family member's question about an older person's day "
      'using ONLY the notes provided. Notes come from a home camera assistant. '
      "If the notes don't contain the answer, say you didn't see it. "
      'Never guess medical facts, identities or feelings. Be brief and kind. '
      'Answer in English. '
      'Respond with JSON: {"answer":"<=60 words","noteTimes":["HH:MM"],"confidence":"found|partial|not_found"}.';

  static const List<String> askQuickChips = [
    'When did she last eat?',
    'Anything unusual this morning?',
    'Summarise her day',
    'Why did you alert me?',
  ];

  static const Map<String, String> decisionLabels = {
    'confirmed_on_device': 'Confirmed by on-device AI',
    'confirmed_in_cloud': 'Confirmed by cloud AI (second opinion)',
    'unconfirmed': 'AI was unsure. Alert based on movement',
    'check_in': 'Possible fall. AI thinks she may be sitting. Please check.',
    'backstop_2min': 'Still on the floor after 2 minutes',
    'no_movement_60s': 'No movement detected for 60 seconds',
    'lost_sight_after_drop': 'Lost sight after a sudden drop',
    'pose_only': 'Detected from movement',
  };

  static const Map<String, String> escalationTooltips = {
    'unclear': "The on-device AI wasn't sure.",
    'disagrees_with_pose': 'Movement and AI disagreed.',
    'flips': "The AI's answer changed between frames.",
    'no_on_device': 'No on-device AI here.',
    'on_device_busy': 'On-device AI was busy.',
    'too_long': 'Too much to read on-device.',
    'caregiver_device': 'Asked from a device without on-device AI.',
    'policy_blocked': 'Cloud not allowed by your settings or limit.',
  };

  static const List<Map<String, dynamic>> sampleSmokeNotes = [
    {
      'range': '08:10–08:35',
      'zone': 'kitchen',
      'activity': 'making tea and toast',
      'concern': 'none',
    },
    {
      'range': '09:00–10:30',
      'zone': 'sofa',
      'activity': 'sitting, reading the paper',
      'concern': 'none',
    },
    {
      'range': '12:35–12:58',
      'zone': 'kitchen',
      'activity': 'eating lunch at the table',
      'concern': 'none',
    },
    {
      'range': '14:10–15:00',
      'zone': 'bed',
      'activity': 'resting on the bed',
      'concern': 'none',
    },
    {
      'range': '16:20–16:55',
      'zone': 'hallway',
      'activity': 'no one in view (last seen near hallway)',
      'concern': 'low',
    },
  ];
}
