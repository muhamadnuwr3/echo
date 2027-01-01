// ---------------------------------------------------------------------------
// ECHO — push notifications on the phone.
//
// Firebase Cloud Messaging, which is free on the Spark plan. The browser only
// ever asks for permission at a moment the person chose (after they posted or
// commented, or from Settings), never on page load. What is stored per device
// is the FCM token and a short user-agent string, nothing about the person.
//
// Sending is not done here and cannot be: the message that reaches a closed app
// is produced by the sender in push/echo-push.gs, which runs on Google's side
// with a service account. A page that could send its own notifications could
// send anyone's.
// ---------------------------------------------------------------------------
import { app, auth, db } from "./api.js";
import { doc, setDoc, updateDoc, serverTimestamp, deleteField } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";
import { push as pushConfig } from "./config.js";

let messagingPromise = null;
let tokenCache = null;

const DEVICE_KEY = "echo.device.id";

function deviceId() {
  try {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) {
      id = "d" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
      localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  } catch (e) {
    return "d" + Math.random().toString(36).slice(2, 10);
  }
}

function configured() {
  return Boolean(pushConfig && pushConfig.vapidKey && String(pushConfig.vapidKey).length > 40);
}

export function status() {
  const hasApi = typeof window !== "undefined" && "Notification" in window &&
    "serviceWorker" in navigator && "PushManager" in window;
  return {
    supported: hasApi,
    configured: configured(),
    permission: hasApi ? Notification.permission : "unsupported",
    deviceId: deviceId()
  };
}

async function getMessagingModule() {
  if (!messagingPromise) {
    messagingPromise = import("https://www.gstatic.com/firebasejs/11.0.2/firebase-messaging.js")
      .then((mod) => mod)
      .catch((e) => { messagingPromise = null; throw e; });
  }
  return messagingPromise;
}

async function messaging() {
  const mod = await getMessagingModule();
  const ok = await mod.isSupported().catch(() => false);
  if (!ok) return null;
  return mod.getMessaging(app);
}

// A registration that is installed but not yet active would leave the caller
// waiting on navigator.serviceWorker.ready forever, which reads as a button that
// does nothing. The wait is bounded, and a worker that is already active is used
// straight away.
async function registerWorker() {
  const reg = await navigator.serviceWorker.register("./sw.js", { scope: "./" });
  if (reg.active) return reg;
  await Promise.race([
    navigator.serviceWorker.ready,
    new Promise((resolve) => setTimeout(resolve, 12000))
  ]);
  return reg;
}

// Where a device keeps its token: inside the person's own settings document,
// one key per device. A separate collection would have been tidier, but the
// project's rules allow a person to write only a few places under their own
// account (settings, sessions), and a token in a place the rules refuse is a
// token that never arrives. This is the place that is both allowed and private
// to its owner: nobody else can read it, including other signed-in people.
function prefsRef() {
  const user = auth.currentUser;
  if (!user) throw new Error("no user");
  return doc(db, "users", user.uid, "prefs", "app");
}

async function saveDevice(token) {
  const ref = prefsRef();
  const id = deviceId();
  // One write, not two: a create followed by a field update is two chances to
  // fail, and a token that never lands is a phone that never rings. A merge on
  // a nested map keeps the other devices' tokens.
  await setDoc(ref, {
    updatedAt: serverTimestamp(),
    pushTokens: {
      [id]: {
        token,
        ua: String(navigator.userAgent || "").slice(0, 200),
        platform: /Android/i.test(navigator.userAgent) ? "android" : (/iPhone|iPad/i.test(navigator.userAgent) ? "ios" : "web"),
        at: Date.now()
      }
    }
  }, { merge: true });
}

async function dropDevice() {
  try {
    await updateDoc(prefsRef(), { [`pushTokens.${deviceId()}`]: deleteField() });
  } catch (e) { /* already gone, or never saved */ }
}

/**
 * Ask for permission and get a token. Must be called from a tap: browsers
 * ignore a permission request that came out of nowhere.
 * @returns {Promise<{ok:boolean, error?:string, detail?:string}>}
 */
export async function enable({ quiet = false } = {}) {
  const st = status();
  if (!st.supported) return { ok: false, error: "unsupported" };
  if (!st.configured) return { ok: false, error: "not-configured" };
  if (!auth.currentUser) return { ok: false, error: "no-user" };
  try {
    // A quiet call is the app keeping an already-allowed device's token fresh:
    // it never raises a prompt, it only re-reads the token.
    if (Notification.permission !== "granted") {
      if (quiet) return { ok: false, error: "not-granted" };
      const asked = await Notification.requestPermission();
      if (asked !== "granted") return { ok: false, error: asked };
    }
    // Nothing here may wait forever. A promise that never settles would leave
    // the person looking at a button that did nothing at all.
    const work = (async () => {
      const mod = await getMessagingModule();
      const m = await messaging();
      if (!m) return { ok: false, error: "unsupported" };
      const reg = await registerWorker();
      const token = await mod.getToken(m, {
        vapidKey: pushConfig.vapidKey,
        serviceWorkerRegistration: reg
      });
      if (!token) return { ok: false, error: "no-token" };
      tokenCache = token;
      await saveDevice(token);
      return { ok: true, token };
    })();
    const timeout = new Promise((resolve) =>
      setTimeout(() => resolve({ ok: false, error: "timeout" }), 25000));
    return await Promise.race([work, timeout]);
  } catch (ex) {
    return { ok: false, error: "failed", detail: String(ex && (ex.code || ex.message || ex)).slice(0, 200) };
  }
}

export async function disable() {
  try {
    const mod = await getMessagingModule();
    const m = await messaging();
    if (m && mod.deleteToken) { try { await mod.deleteToken(m); } catch (e) {} }
  } catch (e) { /* nothing to delete */ }
  tokenCache = null;
  await dropDevice();
  return { ok: true };
}

// A message that arrives while the app is open comes here instead of to the
// service worker. The app shows it in its own words.
export async function onForeground(handler) {
  const mod = await getMessagingModule();
  const m = await messaging();
  if (!m) return null;
  return mod.onMessage(m, (payload) => {
    const d = (payload && payload.data) || {};
    const n = (payload && payload.notification) || {};
    handler({
      title: d.title || n.title || "إيكو",
      body: d.body || n.body || "",
      url: d.url || "./"
    });
  });
}

// The worker tells the page when a push landed while the app was open.
export function onWorkerMessage(handler) {
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.addEventListener("message", (event) => {
    const d = event.data || {};
    if (d.type === "echo-push") handler({ title: d.title, body: d.body, url: d.url });
  });
}

export async function register() {
  if (!("serviceWorker" in navigator)) return null;
  try { return await registerWorker(); } catch (e) { return null; }
}
