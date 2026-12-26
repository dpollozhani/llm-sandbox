import * as webpush from 'web-push';

// Only real browser push services, so a member cannot make the server call arbitrary URLs.
const PUSH_HOSTS = /(^|\.)(push\.apple\.com|fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/;

export function isPushEndpoint(value) {
  const url = URL.parse(String(value));
  return url?.protocol === 'https:' && PUSH_HOSTS.test(url.hostname);
}

// The VAPID key pair identifies this server to the push services. It is created once and kept
// in the database, because a new pair would invalidate every subscription.
export async function createPush(db, subject) {
  await db.query('INSERT INTO vapid (id, keys) VALUES (1, $1) ON CONFLICT DO NOTHING',
    [JSON.stringify(webpush.generateVAPIDKeys())]);
  const keys = JSON.parse((await db.query('SELECT keys FROM vapid')).rows[0].keys);
  const options = { vapidDetails: { subject, ...keys }, TTL: 86_400, timeout: 10_000 };
  return {
    publicKey: keys.publicKey,
    send: (subscription, message) => webpush.sendNotification(subscription, JSON.stringify(message), options),
  };
}
