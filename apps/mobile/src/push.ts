import Constants from 'expo-constants'
import * as Notifications from 'expo-notifications'

export async function getSupportPushToken() {
  await Notifications.setNotificationChannelAsync('default', {
    name: 'Support alerts',
    importance: Notifications.AndroidImportance.DEFAULT,
  })
  const projectId = Constants.easConfig?.projectId || Constants.expoConfig?.extra?.eas?.projectId
  if (!projectId) throw new Error('Install a Relaydesk build connected to its Expo project.')
  const permission = await Notifications.requestPermissionsAsync()
  if (!permission.granted) throw new Error('Allow Relaydesk notifications in your device settings.')
  return (await Notifications.getExpoPushTokenAsync({ projectId })).data
}
