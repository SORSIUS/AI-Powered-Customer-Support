module.exports = {
  expo: {
    name: 'Relaydesk', slug: 'relaydesk', version: '1.0.0', scheme: 'relaydesk',
    orientation: 'portrait', userInterfaceStyle: 'automatic', platforms: ['android', 'ios'],
    plugins: ['expo-secure-store', 'expo-notifications', 'expo-splash-screen'],
    android: {
      package: 'com.relaydesk.support',
      ...(process.env.GOOGLE_SERVICES_JSON ? { googleServicesFile: process.env.GOOGLE_SERVICES_JSON } : {}),
    },
    ios: { bundleIdentifier: 'com.relaydesk.support', supportsTablet: true },
    extra: process.env.EXPO_PUBLIC_EAS_PROJECT_ID ? { eas: { projectId: process.env.EXPO_PUBLIC_EAS_PROJECT_ID } } : {},
  },
}
