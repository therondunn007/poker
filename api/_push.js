// Shared push-send helper for the Poker notify endpoints.
// Underscore-prefixed: Vercel does not expose this as a route.
// Collects tokens for the given uids (deduplicated — the same token can
// sit under several keys), sends, prunes tokens FCM says are dead, and
// LOGS per-token error codes. Before this, notify/game-start/nudge
// returned only sent/failed counts that the fire-and-forget client
// ignores, so a permission-denied service account or a pile of dead
// tokens failed completely silently. Error codes only — never tokens.
async function collectTokens(db, uids) {
  const byToken = new Map(); // token -> [[uid, key|null], ...]
  for (const uid of uids) {
    const snap = await db.ref('pushTokens/' + uid).get();
    if (!snap.exists()) continue;
    const val = snap.val();
    const add = (token, key) => {
      if (typeof token !== 'string' || !token) return;
      if (!byToken.has(token)) byToken.set(token, []);
      byToken.get(token).push([uid, key]);
    };
    if (typeof val === 'string') add(val, null);
    else if (val && typeof val === 'object') {
      for (const k of Object.keys(val)) {
        const t = val[k];
        if (typeof t === 'string') add(t, k);
        else if (t && typeof t.token === 'string') add(t.token, k);
      }
    }
  }
  return byToken;
}

async function sendPush(admin, db, uids, message, label) {
  const byToken = await collectTokens(db, uids);
  const tokens = [...byToken.keys()];
  if (!tokens.length) return { sent: 0, failed: 0, tokens: 0, reason: 'no tokens' };
  const result = await admin.messaging().sendEachForMulticast({ tokens, ...message });
  const dead = [];
  const codes = [];
  (result.responses || []).forEach((r, i) => {
    if (r.success) return;
    const code = (r.error && r.error.code) || 'unknown';
    codes.push(code);
    if (code === 'messaging/registration-token-not-registered' ||
        code === 'messaging/invalid-registration-token') {
      for (const [uid, key] of byToken.get(tokens[i]) || []) {
        dead.push(db.ref('pushTokens/' + uid + (key ? '/' + key : '')).remove().catch(() => {}));
      }
    }
  });
  if (codes.length) console.error(label + ' push failures:', codes.join(', '));
  await Promise.all(dead);
  return {
    sent: result.successCount, failed: result.failureCount, tokens: tokens.length,
    ...(codes.length ? { reason: codes[0] } : {}),
  };
}

function errorCode(e) { return (e && (e.code || e.message)) || 'unknown'; }

module.exports = { collectTokens, sendPush, errorCode };
