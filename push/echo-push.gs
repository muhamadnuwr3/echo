/**
 * ECHO | إيكو — the thing that actually sends a push.
 *
 * This runs on Google Apps Script, on a one-minute time trigger, and it is the
 * only part of push that is not in the browser. It exists because sending from
 * the page is not acceptable: a page that can send its own notifications can
 * send anyone's. Here it runs with a service account, reads the events the app
 * already writes, and calls Firebase Cloud Messaging. Nothing about a person is
 * stored here: the device tokens are read from Firestore at send time.
 *
 * Free on the Spark plan: Apps Script costs nothing, and FCM has no charge.
 *
 * SETUP (once, about five minutes, all in the owner's own accounts):
 *   1. Firebase console -> Project settings -> Service accounts -> Generate new
 *      private key. A JSON file downloads. Treat it like a password.
 *   2. script.google.com -> New project -> paste this file in as Code.gs.
 *   3. Project settings -> Script properties, add:
 *        SERVICE_ACCOUNT_JSON = the whole JSON file, one line
 *        PROJECT_ID           = wasla-52d67
 *        SITE_URL             = https://muhamadnuwr3.github.io/echo/
 *   4. Run installTrigger once and approve the permissions it asks for.
 *   5. Run testSend with a device token from the app's Settings to check it.
 */

var SITE_DEFAULT = 'https://muhamadnuwr3.github.io/echo/';

function prop_(key) {
  return PropertiesService.getScriptProperties().getProperty(key);
}

function siteUrl_() {
  return (prop_('SITE_URL') || SITE_DEFAULT).replace(/\/?$/, '/');
}

/* ------------------------------------------------------------------ auth -- */
/* Two ways in, and the first one is the one to use.

   1. The script's own Google authorization. Apps Script runs as the person who
      installed it, and can ask Google for a token limited to the two
      permissions declared in the manifest (Firestore and Cloud Messaging).
      No key material exists anywhere, so there is nothing to leak, rotate or
      clean up. This is what installTrigger sets up.

   2. A service account, if SERVICE_ACCOUNT_JSON is set in Script properties.
      Same access, but it means keeping a private key alive, so it is only the
      fallback for an account where the first route is refused.

   Either token is cached for 45 minutes so a run every minute does not re-mint
   it. */

function accessToken_() {
  var cache = CacheService.getScriptCache();
  var hit = cache.get('echo_access_token');
  if (hit) return hit;

  var raw = prop_('SERVICE_ACCOUNT_JSON');
  if (!raw) {
    var own = ScriptApp.getOAuthToken();
    if (!own) throw new Error('no script authorization; run installTrigger once and approve the permissions');
    cache.put('echo_access_token', own, 2700);
    return own;
  }
  if (!raw) throw new Error('SERVICE_ACCOUNT_JSON is not set in Script properties');
  var sa = JSON.parse(raw);
  var now = Math.floor(Date.now() / 1000);
  var header = { alg: 'RS256', typ: 'JWT' };
  var claim = {
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600
  };
  var enc = function (o) {
    return Utilities.base64EncodeWebSafe(JSON.stringify(o)).replace(/=+$/, '');
  };
  var unsigned = enc(header) + '.' + enc(claim);
  var signature = Utilities.computeRsaSha256Signature(unsigned, sa.private_key);
  var jwt = unsigned + '.' + Utilities.base64EncodeWebSafe(signature).replace(/=+$/, '');

  var res = UrlFetchApp.fetch('https://oauth2.googleapis.com/token', {
    method: 'post',
    payload: {
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt
    },
    muteHttpExceptions: true
  });
  var body = JSON.parse(res.getContentText());
  if (!body.access_token) throw new Error('token request failed: ' + res.getContentText());
  cache.put('echo_access_token', body.access_token, 2700);
  return body.access_token;
}

/* ------------------------------------------------------------ firestore -- */

function fsBase_() {
  var project = prop_('PROJECT_ID');
  if (!project) throw new Error('PROJECT_ID is not set in Script properties');
  return 'https://firestore.googleapis.com/v1/projects/' + project + '/databases/(default)/documents';
}

function headers_(token) {
  return { Authorization: 'Bearer ' + token };
}

// Firestore REST wraps every value in a type tag. This reads the ones the app
// writes and turns them into ordinary JavaScript.
function plain_(value) {
  if (!value) return null;
  if (value.stringValue !== undefined) return value.stringValue;
  if (value.booleanValue !== undefined) return value.booleanValue;
  if (value.integerValue !== undefined) return Number(value.integerValue);
  if (value.doubleValue !== undefined) return Number(value.doubleValue);
  if (value.timestampValue !== undefined) return value.timestampValue;
  if (value.nullValue !== undefined) return null;
  if (value.arrayValue) return (value.arrayValue.values || []).map(plain_);
  if (value.mapValue) return plainFields_(value.mapValue.fields || {});
  return null;
}

function plainFields_(fields) {
  var out = {};
  Object.keys(fields || {}).forEach(function (k) { out[k] = plain_(fields[k]); });
  return out;
}

function fsQuery_(token, structuredQuery) {
  var res = UrlFetchApp.fetch(fsBase_() + ':runQuery', {
    method: 'post',
    contentType: 'application/json',
    headers: headers_(token),
    payload: JSON.stringify({ structuredQuery: structuredQuery }),
    muteHttpExceptions: true
  });
  var text = res.getContentText();
  if (res.getResponseCode() !== 200) throw new Error('query failed: ' + text);
  var rows = JSON.parse(text);
  return rows.filter(function (r) { return r.document; });
}

function fsGet_(token, path) {
  var res = UrlFetchApp.fetch(fsBase_() + '/' + path, {
    method: 'get',
    headers: headers_(token),
    muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) return null;
  var doc = JSON.parse(res.getContentText());
  return plainFields_(doc.fields || {});
}

function fsList_(token, path) {
  var res = UrlFetchApp.fetch(fsBase_() + '/' + path + '?pageSize=100', {
    method: 'get',
    headers: headers_(token),
    muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) return [];
  var body = JSON.parse(res.getContentText());
  return (body.documents || []).map(function (d) {
    return { name: d.name, data: plainFields_(d.fields || {}) };
  });
}

function fsPatch_(token, name, fields) {
  var mask = Object.keys(fields).map(function (k) {
    return 'updateMask.fieldPaths=' + encodeURIComponent(k);
  }).join('&');
  var body = {};
  body.fields = {};
  Object.keys(fields).forEach(function (k) {
    body.fields[k] = { timestampValue: fields[k] };
  });
  var res = UrlFetchApp.fetch('https://firestore.googleapis.com/v1/' + name + '?' + mask, {
    method: 'patch',
    contentType: 'application/json',
    headers: headers_(token),
    payload: JSON.stringify(body),
    muteHttpExceptions: true
  });
  return res.getResponseCode() === 200;
}

// The same patch, but for fields whose Firestore value is not a timestamp: the
// device token map is written back whole, so its values go through untouched.
function fsPatchValue_(token, path, values) {
  var mask = Object.keys(values).map(function (k) {
    return 'updateMask.fieldPaths=' + encodeURIComponent(k);
  }).join('&');
  var res = UrlFetchApp.fetch(fsBase_() + '/' + path + '?' + mask, {
    method: 'patch',
    contentType: 'application/json',
    headers: headers_(token),
    payload: JSON.stringify({ fields: values }),
    muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) {
    console.error('token cleanup failed ' + res.getResponseCode() + ' ' + res.getContentText());
    return false;
  }
  return true;
}

// A token FCM has retired is taken out of that person's settings in the same
// pass. Left in, it is retried every minute forever: the dead ones pile up
// until a run hits the six minute ceiling and the people after it silently
// stop hearing from us. The map is read raw and written back whole so the
// entries that stay keep their own types.
function dropTokens_(token, uid, dead) {
  if (!dead.length) return false;
  var res = UrlFetchApp.fetch(fsBase_() + '/users/' + uid + '/prefs/app', {
    method: 'get',
    headers: headers_(token),
    muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) return false;
  var doc = JSON.parse(res.getContentText());
  var mapValue = doc.fields && doc.fields.pushTokens && doc.fields.pushTokens.mapValue;
  if (!mapValue || !mapValue.fields) return false;
  var fields = mapValue.fields;
  var changed = false;
  Object.keys(fields).forEach(function (k) {
    var entry = fields[k] && fields[k].mapValue && fields[k].mapValue.fields;
    var t = entry && entry.token && entry.token.stringValue;
    if (t && dead.indexOf(t) >= 0) {
      delete fields[k];
      changed = true;
    }
  });
  if (!changed) return false;
  return fsPatchValue_(token, 'users/' + uid + '/prefs/app', {
    pushTokens: { mapValue: { fields: fields } }
  });
}

/* ------------------------------------------------------------------ fcm -- */

function sendToToken_(token, deviceToken, title, body, url) {
  var project = prop_('PROJECT_ID');
  var message = {
    message: {
      token: deviceToken,
      // Data-only on purpose: the app's own service worker decides what the
      // phone shows, in Arabic, right to left, and what a tap opens.
      data: { title: String(title), body: String(body), url: String(url) },
      webpush: {
        headers: { Urgency: 'high' },
        fcm_options: { link: String(url) }
      }
    }
  };
  var res = UrlFetchApp.fetch('https://fcm.googleapis.com/v1/projects/' + project + '/messages:send', {
    method: 'post',
    contentType: 'application/json',
    headers: headers_(token),
    payload: JSON.stringify(message),
    muteHttpExceptions: true
  });
  var code = res.getResponseCode();
  if (code === 200) return 'ok';
  var why = res.getContentText();
  console.error('fcm ' + code + ' ' + why);
  // 404 with UNREGISTERED is FCM saying the phone is gone: the browser data was
  // cleared, the subscription rotated or the app was reinstalled. That token
  // will never work again, so the caller drops it instead of retrying.
  if (code === 404 || why.indexOf('UNREGISTERED') >= 0) return 'dead';
  return 'fail';
}

// Every phone that turned notifications on: the tokens live in the person's
// settings document, one key per device. One read gives both the tokens and
// whether they still want to be told.
function targetsFor_(token, uid) {
  var prefs = fsGet_(token, 'users/' + uid + '/prefs/app');
  if (!prefs) return { wanted: false, tokens: [] };
  if (prefs.push === false) return { wanted: false, tokens: [] };
  if (prefs.notifications === false) return { wanted: false, tokens: [] };
  var map = prefs.pushTokens || {};
  var tokens = Object.keys(map)
    .map(function (k) { return map[k] && map[k].token; })
    .filter(function (t) { return typeof t === 'string' && t.length > 20; });
  // Two keys can hold the same token after a re-install; sending twice would
  // show the same notification twice.
  var seen = {};
  tokens = tokens.filter(function (t) {
    if (seen[t]) return false;
    seen[t] = true;
    return true;
  });
  return { wanted: true, tokens: tokens };
}

/* ------------------------------------------------------- what to say ----- */

function notificationText_(data) {
  var who = data.actorName || 'حد';
  var title = data.postTitle || '';
  var snippet = data.body ? String(data.body).slice(0, 90) : '';
  var site = siteUrl_();
  switch (data.type) {
    case 'comment':
      return { title: who + ' علّق على نقاشك', body: title, url: site + '?post=' + data.postId };
    case 'reply':
      return { title: who + ' رد عليك', body: title || snippet, url: site + '?post=' + data.postId };
    case 'like':
      return { title: who + ' عمل لايك على نقاشك', body: title, url: site + '?post=' + data.postId };
    case 'follow':
      return { title: who + ' بقى يتابعك', body: 'افتح إيكو تشوف نقاشاته', url: site };
    default:
      return { title: 'إيكو', body: title || snippet, url: site };
  }
}

/* -------------------------------------------------------------- the run -- */

// Everything the app already records as an event: comments, replies, likes,
// follows. They are documents under notifications/{uid}/items.
function sendNotifications_(token) {
  var rows = fsQuery_(token, {
    from: [{ collectionId: 'items', allDescendants: true }],
    orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
    limit: 60
  });
  var cutoff = Date.now() - 6 * 60 * 60 * 1000;
  var sent = 0;
  rows.forEach(function (row) {
    var doc = row.document;
    var data = plainFields_(doc.fields || {});
    if (data.pushedAt || data.read === true) return;
    var when = Date.parse(data.createdAt || '');
    if (!when || when < cutoff) return;

    var parts = doc.name.split('/documents/')[1].split('/');
    var uid = parts[1];
    if (!uid) return;

    var ok = false;
    var target = targetsFor_(token, uid);
    if (target.wanted && target.tokens.length) {
      var text = notificationText_(data);
      var dead = [];
      target.tokens.forEach(function (d) {
        var r = sendToToken_(token, d, text.title, text.body, text.url);
        if (r === 'ok') ok = true;
        if (r === 'dead') dead.push(d);
      });
      if (dead.length) dropTokens_(token, uid, dead);
      sent += ok ? 1 : 0;
    }
    // Marked either way: a notification that can never be delivered must not be
    // retried every minute forever.
    fsPatch_(token, doc.name, { pushedAt: new Date().toISOString() });
  });
  return sent;
}

// Messages are not in the notification list: the app keeps them in the chat
// itself, with an unread counter. This reads the chats that moved since the
// last run and tells the other side.
function sendMessages_(token) {
  var rows = fsQuery_(token, {
    from: [{ collectionId: 'chats' }],
    orderBy: [{ field: { fieldPath: 'lastAt' }, direction: 'DESCENDING' }],
    limit: 25
  });
  var props = PropertiesService.getScriptProperties();
  var cursorRaw = props.getProperty('lastChatAt');
  var cursor = cursorRaw ? Date.parse(cursorRaw) : Date.now() - 10 * 60 * 1000;
  var newest = cursor;
  var site = siteUrl_();
  var sent = 0;

  rows.forEach(function (row) {
    var chat = plainFields_(row.document.fields || {});
    var when = Date.parse(chat.lastAt || '');
    if (!when || when <= cursor) return;
    if (when > newest) newest = when;
    var sender = chat.lastSender;
    var members = chat.members || [];
    if (!sender || members.length < 2) return;
    var recipient = members.filter(function (m) { return m !== sender; })[0];
    if (!recipient) return;
    var target = targetsFor_(token, recipient);
    if (!target.wanted || !target.tokens.length) return;

    var names = chat.names || {};
    var who = names[sender] || 'حد';
    var preview = chat.lastText ? String(chat.lastText).slice(0, 90) : '';
    var title = who + ' بعتلك رسالة';
    var url = site + '?dm=' + encodeURIComponent(sender);
    var ok = false;
    var dead = [];
    target.tokens.forEach(function (d) {
      var r = sendToToken_(token, d, title, preview, url);
      if (r === 'ok') ok = true;
      if (r === 'dead') dead.push(d);
    });
    if (dead.length) dropTokens_(token, recipient, dead);
    if (ok) sent += 1;
  });

  if (newest > cursor) props.setProperty('lastChatAt', new Date(newest).toISOString());
  return sent;
}

/**
 * The trigger's entry point. One minute apart. Everything is wrapped so a bad
 * night (a revoked key, a deleted device) cannot kill the trigger.
 */
function poll() {
  try {
    var token = accessToken_();
    var notes = sendNotifications_(token);
    var msgs = sendMessages_(token);
    if (notes || msgs) console.log('sent ' + notes + ' notifications, ' + msgs + ' messages');
  } catch (e) {
    console.error('echo push: ' + (e && e.stack ? e.stack : String(e)));
  }
}

function installTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'poll') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('poll').timeBased().everyMinutes(1).create();
  Logger.log('trigger installed: poll every minute');
}

/** Send one message to one device token, to check the whole chain by hand. */
function testSend(deviceToken) {
  var token = accessToken_();
  var ok = sendToToken_(token, deviceToken, 'إيكو', 'دي تجربة. لو وصلتك، التنبيهات شغالة.', siteUrl_());
  Logger.log(ok ? 'sent' : 'failed, see the log');
  return ok;
}
