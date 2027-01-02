// ---------------------------------------------------------------------------
// THE STORAGE ADAPTER.
//
// Nothing outside this file may know where an image lives. The rest of the app
// only ever holds an image descriptor and asks this module to read it.
//
// Descriptor shape (stored on the document that owns the image):
//   { provider: "firestore-dataurl", path: "users/<uid>/media/<kind>",
//     bytes: 184320, width: 1440, height: 480 }
//   or, for inline thumbnails:
//   { provider: "firestore-dataurl", inline: "data:image/jpeg;base64,...",
//     bytes: 8200, width: 96, height: 96 }
//
// Swapping backends means adding one branch to put() and one to read()/watch()
// and a new provider string. Descriptors already written keep working, so old
// and new images coexist and a migration is a background job, not a rewrite.
// ---------------------------------------------------------------------------
import { db } from "./api.js";
import { cloudinaryConfig } from "./config.js";
import {
  doc, setDoc, getDoc, onSnapshot, serverTimestamp
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";

export const PROVIDER_FIRESTORE = "firestore-dataurl";
export const PROVIDER_CLOUDINARY = "cloudinary";
export const PROVIDER = PROVIDER_FIRESTORE; // the backend new images use

// Which backend new uploads go to. Flip this one line to move new images to
// Cloudinary; every image already stored keeps resolving through its own
// provider field, so old and new live side by side with no migration.
export const BACKEND = PROVIDER_CLOUDINARY;

// Limits are stated in the UI before the user picks a file, not discovered after.
export const LIMITS = {
  photo: { maxBytes: 400 * 1024, width: 480,  height: 480, targetBytes: 110 * 1024, label: "٤٠٠ كيلوبايت" },
  cover: { maxBytes: 400 * 1024, width: 1440, height: 480, targetBytes: 300 * 1024, label: "٤٠٠ كيلوبايت" },
  thumb: { maxBytes: 20 * 1024,  width: 96,   height: 96,  targetBytes: 9 * 1024,   label: "٢٠ كيلوبايت" },
  // a picture sent in a private message: shrunk on the device, and fitted inside
  // the box rather than cropped, so nothing the sender chose is cut off
  chat:  { maxBytes: 400 * 1024, width: 1280, height: 1280, targetBytes: 200 * 1024, fit: true, label: "٤٠٠ كيلوبايت" },
  // the picture on a story: as wide as the card it sits on, and the same ceiling
  // as a picture in a message so a story stays cheap on a phone connection
  story: { maxBytes: 400 * 1024, width: 1080, height: 1080, targetBytes: 250 * 1024, fit: true, label: "٤٠٠ كيلوبايت" }
};

function loadImg(src) {
  return new Promise((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = rej;
    i.src = src;
  });
}

async function toImage(source) {
  if (typeof source === "string") return loadImg(source);
  return loadImg(URL.createObjectURL(source));
}

// Best quality that fits: start near lossless, step down only as far as needed,
// and only if it still does not fit shrink the dimensions and try again.
async function encode(img, width, height, targetBytes, fit) {
  if (fit) {
    // contain: the whole picture inside the box, never upscaled, never cropped
    const scale = Math.min(width / img.width, height / img.height, 1);
    const fw = Math.max(1, Math.round(img.width * scale));
    const fh = Math.max(1, Math.round(img.height * scale));
    for (let round = 0; round < 3; round++) {
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(fw * Math.pow(0.8, round)));
      canvas.height = Math.max(1, Math.round(fh * Math.pow(0.8, round)));
      const ctx = canvas.getContext("2d");
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      for (let q = 0.9; q >= 0.4; q -= 0.06) {
        const data = canvas.toDataURL("image/jpeg", q);
        const bytes = Math.round(data.length * 0.75);
        if (bytes <= targetBytes) return { data, bytes, quality: Number(q.toFixed(2)), width: canvas.width, height: canvas.height };
      }
    }
    return { data: null, bytes: Infinity, quality: 0, width: fw, height: fh };
  }
  let w = width, h = height;
  for (let round = 0; round < 3; round++) {
    const canvas = document.createElement("canvas");
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    const scale = Math.max(w / img.width, h / img.height);
    const dw = img.width * scale, dh = img.height * scale;
    ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
    for (let q = 0.94; q >= 0.5; q -= 0.04) {
      const data = canvas.toDataURL("image/jpeg", q);
      const bytes = Math.round(data.length * 0.75);
      if (bytes <= targetBytes) return { data, bytes, quality: Number(q.toFixed(2)), width: w, height: h };
    }
    w = Math.round(w * 0.8);
    h = Math.round(h * 0.8);
  }
  const data = document.createElement("canvas").toDataURL ? null : null;
  return { data, bytes: Infinity, quality: 0, width: w, height: h };
}

// preview(fileOrDataUrl, kind) -> { dataUrl, bytes, quality, width, height }
// Encodes without saving, so the screen can show the real size before the user commits.
export async function preview(source, kind) {
  const limit = LIMITS[kind];
  const img = await toImage(source);
  const out = await encode(img, limit.width, limit.height, limit.targetBytes, !!limit.fit);
  return { dataUrl: out.data, bytes: out.bytes, quality: out.quality, width: out.width, height: out.height };
}

/* ---------------------------- cloudinary backend ----------------------------
   Unsigned uploads only: the browser never holds a secret. The preset itself
   carries the guardrails (allowed formats, server-side dimension cap), so a
   tampered client still cannot store a huge or foreign file.                  */
function cldBase() {
  return `https://res.cloudinary.com/${cloudinaryConfig.cloudName}/image/upload`;
}

export function cloudinaryUrl(publicId, transform) {
  if (!publicId) return null;
  return `${cldBase()}/${transform ? transform + "/" : ""}${publicId}`;
}

async function cloudinaryPut(uid, kind, source) {
  const limit = LIMITS[kind];
  const img = await toImage(source);
  const out = await encode(img, limit.width, limit.height, limit.targetBytes, !!limit.fit);
  if (!out.data) throw new Error("مش عارف أجهّز الصورة");
  const blob = await (await fetch(out.data)).blob();
  const form = new FormData();
  form.append("file", blob, `${uid}-${kind}.jpg`);
  form.append("upload_preset", cloudinaryConfig.uploadPreset);
  form.append("folder", cloudinaryConfig.folder || "wasla/echo");
  form.append("tags", `uid_${uid},kind_${kind}`);
  const res = await fetch(`https://api.cloudinary.com/v1_1/${cloudinaryConfig.cloudName}/image/upload`, {
    method: "POST", body: form
  });
  if (!res.ok) {
    const err = new Error("upload-failed");
    err.code = "upload-failed";
    throw err;
  }
  const j = await res.json();
  return {
    provider: PROVIDER_CLOUDINARY,
    path: j.public_id,
    bytes: j.bytes,
    width: j.width,
    height: j.height
  };
}

// A profile picture is one upload, not two: the avatar is a 96px transformation
// of the same asset, so no second file is stored and no second upload happens.
export async function putProfilePhoto(uid, file) {
  if (BACKEND === PROVIDER_CLOUDINARY) {
    const photo = await cloudinaryPut(uid, "photo", file);
    return { photo, thumb: { provider: PROVIDER_CLOUDINARY, path: photo.path, width: 96, height: 96, bytes: photo.bytes } };
  }
  const photo = await put(uid, "photo", file);
  const thumb = await put(uid, "thumb", file);
  return { photo, thumb };
}

// put(uid, kind, fileOrDataUrl) -> descriptor
export async function put(uid, kind, source) {
  const limit = LIMITS[kind];
  if (!limit) throw new Error("نوع صورة غير معروف");
  const img = await toImage(source);
  const out = await encode(img, limit.width, limit.height, limit.targetBytes);
  if (!out.data || out.bytes > limit.maxBytes) {
    const err = new Error("too-big");
    err.code = "image-too-big";
    err.bytes = out.bytes;
    throw err;
  }
  if (BACKEND === PROVIDER_CLOUDINARY) {
    return cloudinaryPut(uid, kind, source);
  }

  const base = { provider: PROVIDER_FIRESTORE, bytes: out.bytes, width: out.width, height: out.height };

  if (kind === "thumb") {
    return { ...base, inline: out.data };
  }

  const path = `users/${uid}/media/${kind}`;
  await setDoc(doc(db, "users", uid, "media", kind), {
    data: out.data,
    provider: PROVIDER_FIRESTORE,
    bytes: out.bytes,
    width: out.width,
    height: out.height,
    updatedAt: serverTimestamp()
  });
  return { ...base, path };
}

// read(descriptor) -> data url or null
export async function read(descriptor) {
  if (!descriptor) return null;
  if (descriptor.inline) return descriptor.inline;
  if (descriptor.provider === PROVIDER_CLOUDINARY) return cloudinaryUrl(descriptor.path);
  if (descriptor.provider === PROVIDER_FIRESTORE && descriptor.path) {
    const parts = String(descriptor.path).split("/");
    const snap = await getDoc(doc(db, parts[0], parts[1], parts[2], parts[3]));
    return snap.exists() ? snap.data().data || null : null;
  }
  return null; // unknown provider: nothing to show rather than a broken image
}

// watch(descriptor, cb) -> unsubscribe
export function watch(descriptor, cb) {
  if (!descriptor) { cb(null); return () => {}; }
  if (descriptor.inline) { cb(descriptor.inline); return () => {}; }
  if (descriptor.provider === PROVIDER_CLOUDINARY) { cb(cloudinaryUrl(descriptor.path)); return () => {}; }
  if (descriptor.provider === PROVIDER_FIRESTORE && descriptor.path) {
    const parts = String(descriptor.path).split("/");
    return onSnapshot(doc(db, parts[0], parts[1], parts[2], parts[3]), (s) =>
      cb(s.exists() ? s.data().data || null : null)
    );
  }
  cb(null);
  return () => {};
}

// Small helper the rest of the app uses for avatars: always the thumbnail.
export function thumbOf(userDoc) {
  const t = userDoc?.thumb;
  if (!t) return null;
  if (t.inline) return t.inline;
  if (t.provider === PROVIDER_CLOUDINARY && t.path) return cloudinaryUrl(t.path, "c_fill,w_96,h_96,q_auto,f_auto");
  return null;
}

export function limitsText() {
  return `البروفايل ${LIMITS.photo.width}×${LIMITS.photo.height} والحد ${LIMITS.photo.label} · الغلاف ${LIMITS.cover.width}×${LIMITS.cover.height} والحد ${LIMITS.cover.label}`;
}

// A voice note in a discussion: sixty seconds at most, compressed by the phone
// before it leaves, and refused rather than trimmed when it runs long.
//
// Two things matter here. Cloudinary has no separate audio endpoint: sound is
// uploaded to the video endpoint as a video resource, so the guardrail cannot
// be the path. It is the preset: voice notes use their own unsigned preset that
// allows only audio containers, so even a tampered client cannot push a video
// or a picture through it. Pictures keep their own preset.
//
// The file name follows the recording, never a guess: Safari records audio/mp4
// where Chrome records audio/webm, and naming an mp4 ".webm" gets it refused.
export const VOICE_MAX_SECONDS = 60;
export const VOICE_MAX_BYTES = 1200 * 1024;

const AUDIO_EXT = {
  "audio/webm": "webm",
  "audio/ogg": "ogg",
  "audio/mp4": "m4a",
  "audio/m4a": "m4a",
  "audio/x-m4a": "m4a",
  "audio/aac": "aac",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3"
};

export function voiceExtension(type) {
  const base = String(type || "").split(";")[0].trim().toLowerCase();
  if (AUDIO_EXT[base]) return AUDIO_EXT[base];
  if (base.startsWith("audio/")) {
    const guess = base.slice(6).replace(/^x-/, "").replace(/[^a-z0-9]/g, "");
    if (guess) return guess;
  }
  // A recorder that reports nothing still produces something; webm is what
  // every engine that stays silent about it actually writes.
  return "webm";
}

export async function putVoice(uid, blob, seconds) {
  const secs = Math.round(Number(seconds) || 0);
  if (secs < 1) throw new Error("التسجيل قصير أوي، جرّب تاني.");
  if (secs > VOICE_MAX_SECONDS) throw new Error("التسجيل أطول من ٦٠ ثانية. سجّل تاني في حدود دقيقة.");
  if (blob.size > VOICE_MAX_BYTES) throw new Error("الملف أكبر من المسموح. جرّب تسجيل أقصر.");
  const ext = voiceExtension(blob.type);
  const form = new FormData();
  form.append("file", blob, `${uid}-voice.${ext}`);
  // The voice preset allows audio containers only. If it is missing the upload
  // is refused rather than silently falling back to the picture preset, which
  // would reopen the hole this closes.
  form.append("upload_preset", cloudinaryConfig.voicePreset || "echo_audio");
  form.append("folder", cloudinaryConfig.folder || "wasla/echo");
  form.append("tags", `uid_${uid},kind_voice`);
  const res = await fetch(`https://api.cloudinary.com/v1_1/${cloudinaryConfig.cloudName}/video/upload`, {
    method: "POST", body: form
  });
  if (!res.ok) {
    let why = "";
    try { const j = await res.json(); why = (j && j.error && j.error.message) || ""; } catch {}
    throw new Error(why.includes("not allowed")
      ? "صيغة التسجيل دي مش مسموحة عندنا. جرّب متصفح تاني أو حدّث الصفحة."
      : "مش عارف أرفع التسجيل دلوقتي.");
  }
  const j = await res.json();
  return { url: j.secure_url, path: j.public_id, secs, bytes: j.bytes };
}
