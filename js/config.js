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

// Deliberately empty in the public build. A browser-side key is public by
// definition, so the Gemini call has to move behind a server route before the
// AI summary is switched on here. Set this at build time only for a private
// deployment, never in a public repo.
export const gemini = {
  apiKey: "",
  model: "gemini-3.1-flash-lite",
  fallbackModel: "gemini-3.5-flash"
};
