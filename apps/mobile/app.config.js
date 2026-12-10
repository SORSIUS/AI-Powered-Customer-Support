if (process.env.EAS_BUILD_PROFILE === 'production') {
  const origin = process.env.EXPO_PUBLIC_API_URL || ''
  const apiURL = URL.canParse(origin) ? new URL(origin) : null
  if (!apiURL || apiURL.protocol !== 'https:' || apiURL.pathname !== '/' ||
      apiURL.search || apiURL.hash || apiURL.username || apiURL.password ||
      /^(localhost$|127\.|0\.0\.0\.0$|\[::1\]$)/.test(apiURL.hostname)) {
    throw new Error('Set EXPO_PUBLIC_API_URL to the public HTTPS API origin in the EAS production environment.')
  }
}

module.exports = {
  expo: {
    name: 'Relaydesk', slug: 'relaydesk', version: '1.0.0', scheme: 'relaydesk',
    orientation: 'portrait', userInterfaceStyle: 'automatic', platforms: ['android', 'ios'],
    icon: './assets/icon.png',
    plugins: ['expo-secure-store', 'expo-notifications', 'expo-splash-screen'],
    android: {
      package: 'com.relaydesk.support',
      ...(process.env.GOOGLE_SERVICES_JSON ? { googleServicesFile: process.env.GOOGLE_SERVICES_JSON } : {}),
    },
    ios: { bundleIdentifier: 'com.relaydesk.support', supportsTablet: true },
    extra: process.env.EXPO_PUBLIC_EAS_PROJECT_ID ? { eas: { projectId: process.env.EXPO_PUBLIC_EAS_PROJECT_ID } } : {},
  },
}
