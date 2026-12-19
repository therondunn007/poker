// Vercel serverless function: send a "the host started the game" push
// notification to the other players seated at a Poker table.
// Called by the host's client right after they start the game from the
// lobby (mpHostStart). Mirrors api/notify.js (join notifications) and
// api/queue-notify.js (seat-open notifications).
// The Firebase service account JSON lives in the FIREBASE_SERVICE_ACCOUNT
// environment variable (set in the Vercel dashboard). It is never committed
// to the repo, and the key value never appears in logs or responses.
const admin = require('firebase-admin');
const { sendPush, errorCode } = require('./_push');

let app = null;
function getApp() {
  if (app) return app;
  const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || '{}');
  app = admin.initializeApp({
    credential: admin.credential.cert(sa),
    databaseURL: 'https://spades-multiplayer-65d6c-default-rtdb.firebaseio.com',
  });
  return app;
}

// players node shape: pokerRooms/{code}/players/{seat} = {uid, name, ...}
// Be tolerant: also accept a uid-keyed map.
function seatedUids(roomData) {
  const players = roomData.players || {};
  const uids = [];
  for (const key of Object.keys(players)) {
    const p = players[key];
    if (p && typeof p === 'object' && typeof p.uid === 'string') uids.push(p.uid);
    else if (p && typeof p === 'object' && typeof p.name === 'string') uids.push(key);
    else if (typeof p === 'string') uids.push(p);
  }
  return uids;
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  try {
    const body = req.body || {};
    const room = body.room;
    const hostUid = body.hostUid;
    const hostName = body.hostName;
    if (!room || !hostUid) return res.status(400).json({ error: 'room and hostUid required' });

    const db = getApp().database();
    const roomSnap = await db.ref('pokerRooms/' + room).get();
    if (!roomSnap.exists()) return res.status(404).json({ error: 'no such room' });
    const roomData = roomSnap.val();

    // Only the room's actual host may trigger this, or nobody can spam
    // notifications at strangers by guessing room codes.
    const host = roomData.meta && roomData.meta.hostUid;
    if (host !== hostUid) return res.status(403).json({ error: 'caller is not the host of this table' });

    const code = (roomData.meta && roomData.meta.code) || room;
    const url = 'https://poker-two-kappa.vercel.app?room=' + code;
    const name = String(hostName || 'The host').slice(0, 40);

    const out = await sendPush(admin, db, seatedUids(roomData).filter((u) => u !== hostUid), {
      // Data-only on purpose: a notification payload is auto-displayed by
      // FCM in the background AND shown again by firebase-messaging-sw.js,
      // which buzzed players twice for one event. Title/body ride in data;
      // the service worker shows the single notification.
      data: { title: name + ' started the game', body: 'Tap to jump in.', room: code, url: url, type: 'start', hostName: name, tag: 'poker-game-start' },
    }, 'game-start');
    return res.status(200).json(out);
  } catch (e) {
    console.error('game-start error', e && e.message ? e.message : e);
    return res.status(500).json({ error: 'game-start failed: ' + errorCode(e) });
  }
};
