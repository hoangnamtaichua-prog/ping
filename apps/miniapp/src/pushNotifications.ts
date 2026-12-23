import { PushNotifications } from '@capacitor/push-notifications';
import { Capacitor } from '@capacitor/core';
import { registerPushToken } from './pushApi';

export async function setupPushNotifications() {
  if (Capacitor.getPlatform() === 'web') {
    return;
  }

  let permStatus = await PushNotifications.checkPermissions();

  if (permStatus.receive === 'prompt') {
    permStatus = await PushNotifications.requestPermissions();
  }

  if (permStatus.receive !== 'granted') {
    return;
  }

  await PushNotifications.register();

  PushNotifications.addListener('registration', (token) => {
    registerPushToken(token.value);
  });

  PushNotifications.addListener('registrationError', (error) => {
    console.error('Error on registration: ', error);
  });

  PushNotifications.addListener('pushNotificationReceived', (notification) => {
    console.log('Push received: ', notification);
  });

  PushNotifications.addListener('pushNotificationActionPerformed', (notification) => {
    const data = notification.notification.data;
    if (data.chatId) {
      window.location.href = `#/chat/${data.chatId}`;
    } else if (data.url) {
      window.location.href = data.url;
    }
  });
}