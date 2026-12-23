import * as admin from 'firebase-admin';

if (process.env.FIREBASE_SERVICE_ACCOUNT && admin.apps.length === 0) {
  try {
    const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount),
    });
  } catch (err) {
    console.error('Failed to initialize Firebase Admin', err);
  }
}

// In-memory store for device tokens. 
// For a production app, this should be a database table (e.g., PostgreSQL/SQLite).
const deviceTokens = new Map<string, string[]>();

export function registerToken(userId: string, token: string) {
  const tokens = deviceTokens.get(userId) || [];
  if (!tokens.includes(token)) {
    tokens.push(token);
    deviceTokens.set(userId, tokens);
  }
}

export async function sendPushNotification(userId: string, title: string, body: string, data?: any) {
  if (admin.apps.length === 0) return;
  const tokens = deviceTokens.get(userId);
  if (!tokens || tokens.length === 0) return;

  const message = {
    notification: { title, body },
    data: data || {},
    tokens: tokens,
  };

  try {
    const response = await admin.messaging().sendEachForMulticast(message);
    if (response.failureCount > 0) {
      const failedTokens: string[] = [];
      response.responses.forEach((resp, idx) => {
        if (!resp.success) {
          failedTokens.push(tokens[idx]);
        }
      });
      deviceTokens.set(userId, tokens.filter(t => !failedTokens.includes(t)));
    }
  } catch (err) {
    console.error('Error sending push notification', err);
  }
}