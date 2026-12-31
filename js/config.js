// Firebase web config for the WASLA project (public identifiers, safe in a page).
// Filled in from the Firebase console when the web app was registered.
export const firebaseConfig = {
  apiKey: "AIzaSyCauL_mRD8719HrUg0Hdpkr4chQUhIINeE",
  authDomain: "wasla-52d67.firebaseapp.com",
  projectId: "wasla-52d67",
  storageBucket: "wasla-52d67.firebasestorage.app",
  messagingSenderId: "418562069586",
  appId: "1:418562069586:web:1a358ef40022b0daafbb8b"
};

// The summary goes through the Apps Script proxy below and nowhere else. There
// is no key field here on purpose: a browser-side key is public by definition,
// and an empty field is an invitation to fill it in.
export const gemini = {
  endpoint: "https://script.google.com/macros/s/AKfycbwinyhOtYIuv-iyndalOzzIC3_4-moj_XsinzyFaJyTgzi05rnoHNueL9kvPYr4TAL4bw/exec",
  token: "echo_KIWyKoG-pzR8wrl3dvV0wGCi7xS_IY7Y",
  model: "gemini-3.1-flash-lite",
  fallbackModel: "gemini-3.5-flash"
};

// Push notifications (Firebase Cloud Messaging). The VAPID key is the public
// half of the Web Push key pair from the Firebase console:
//   Project settings -> Cloud Messaging -> Web Push certificates -> Key pair.
// It is public by design and safe in a page. While it is empty the app shows no
// notification controls at all rather than a switch that cannot work.
export const push = {
  vapidKey: "BL-3IhFO8S2raM9D7eyv3mrI1XEOybkylvaV-tFa3d6YhHJnElCFvvnwoZjjui70rAzZIAylpfhYd50EXPWgKxY"
};

// Image host. Only the cloud name and the public upload preset live in the page:
// neither is a secret, and the preset carries the guardrails. The API secret is
// never here and must never be added.
export const cloudinaryConfig = {
  cloudName: "vf3oiu7u",
  // Pictures.
  uploadPreset: "echo_upload",
  // Voice notes. A separate unsigned preset that accepts audio containers only,
  // so the video endpoint cannot be used to store anything else.
  voicePreset: "echo_audio",
  folder: "wasla/echo"
};
