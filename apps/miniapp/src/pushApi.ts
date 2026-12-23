export async function registerPushToken(token: string) {
  const initData = (window as any).Telegram?.WebApp?.initData;
  if (!initData) return;
  
  try {
    await fetch('/api/me/push-token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-telegram-init-data': initData,
      },
      body: JSON.stringify({ token }),
    });
  } catch (err) {
    console.error('Failed to register push token', err);
  }
}