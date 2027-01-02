// ---------------------------------------------------------------------------
// WASLA data layer (ECHO is the first feature).
// Everything the UI needs goes through this module so the rest of the network
// can be added beside it: profiles, communities, feeds, notifications.
// Collection layout:
//   users/{uid}
//   posts/{postId}                        (a discussion today, kind: 'discussion')
//   posts/{postId}/comments/{commentId}   (parentId/rootId for replies)
//   posts/{postId}/ai/summary             (latest generated summary)
// ---------------------------------------------------------------------------
import { initializeApp } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js";
import {
  getAuth, onAuthStateChanged, createUserWithEmailAndPassword,
  signInWithEmailAndPassword, signOut, updateProfile,
  sendEmailVerification, reload, deleteUser,
  reauthenticateWithCredential, reauthenticateWithPopup, reauthenticateWithRedirect, EmailAuthProvider,
  GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";
import {
  getFirestore, collection, doc, setDoc, onSnapshot, query, orderBy, limit,
  serverTimestamp, Timestamp, runTransaction, writeBatch, updateDoc, deleteDoc,
  arrayUnion, arrayRemove, where, getDoc, getDocs, increment, collectionGroup
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";
import { firebaseConfig } from "./config.js";

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);

/* ------------------------------- identity ------------------------------- */
export function watchAuth(cb) { return onAuthStateChanged(auth, cb); }

/* ------------------------------ with Google -----------------------------
// A phone blocks popups often, so a phone gets the redirect flow and a desktop
// gets the popup. The redirect return is finished explicitly, because landing
// back on the page with nothing done is worse than not having the button.
*/
function isPhone() {
  try { return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || ""); }
  catch (e) { return false; }
}

// A first-time Google user has no profile document, and the rest of the app
// assumes one exists. This makes it the same way the email path does: a name
// from the account, then a handle nobody else holds.
async function ensureGoogleProfile(user) {
  const ref = doc(db, "users", user.uid);
  const snap = await getDoc(ref);
  if (snap.exists()) return;
  const name = (user.displayName || (user.email || "عضو").split("@")[0] || "عضو").slice(0, 60);
  await setDoc(ref, { displayName: name, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
  const base = String(user.email || "").split("@")[0].toLowerCase().replace(/[^a-z0-9_]/g, "").slice(0, 15);
  const stem = base.length >= 3 ? base : (base + "1234").slice(0, 6);
  for (let i = 0; i < 4; i++) {
    const tryH = i === 0 ? stem : (stem.slice(0, 11) + Math.floor(1000 + Math.random() * 9000));
    try {
      await claimUsername(tryH);
      await updateProfileFields(user.uid, { username: tryH });
      return;
    } catch (e) {
      if (e && e.code !== "username-taken") return;
    }
  }
}

export async function signInWithGoogle() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  if (isPhone()) {
    await signInWithRedirect(auth, provider);
    return { redirected: true };
  }
  try {
    const cred = await signInWithPopup(auth, provider);
    await ensureGoogleProfile(cred.user);
    return { redirected: false, user: cred.user };
  } catch (e) {
    // A blocked popup is not a failure: the redirect is the fallback, and it is
    // only used when the browser refuses the popup, not when the person closed it.
    if (e && (e.code === "auth/popup-blocked" || e.code === "auth/operation-not-supported-in-this-environment")) {
      await signInWithRedirect(auth, provider);
      return { redirected: true };
    }
    throw e;
  }
}

export async function finishGoogleRedirect() {
  const cred = await getRedirectResult(auth);
  if (!cred || !cred.user) return null;
  await ensureGoogleProfile(cred.user);
  return cred.user;
}

export async function signUp(email, password, displayName) {
  const cred = await createUserWithEmailAndPassword(auth, email, password);
  await updateProfile(cred.user, { displayName });
  await setDoc(doc(db, "users", cred.user.uid), {
    displayName,
    handle: email.split("@")[0],
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });
  return cred.user;
}

// An account can exist in Auth without a profile document: a sign-up whose
// write failed, or an account created another way. Self-heal on sign-in so the
// profile is never missing.
export async function ensureUserDoc(user) {
  const ref = doc(db, "users", user.uid);
  const snap = await getDoc(ref);
  if (snap.exists()) return { id: snap.id, ...snap.data() };
  const displayName = (user.displayName || (user.email || "عضو").split("@")[0]).slice(0, 60) || "عضو";
  const data = { displayName, createdAt: serverTimestamp(), updatedAt: serverTimestamp() };
  await setDoc(ref, data);
  return { id: user.uid, ...data, displayName };
}

export async function signIn(email, password) {
  return (await signInWithEmailAndPassword(auth, email, password)).user;
}

export function signOutUser() { return signOut(auth); }

export async function setAuthName(name) {
  if (auth.currentUser) await updateProfile(auth.currentUser, { displayName: name });
}

/* ----------------------------- discussions ------------------------------ */
// The feed is two reads now, because a circle post is not readable by everyone
// and one query cannot prove both. Public posts come from one listener, the
// circle posts that name me come from another, and the two are merged and
// ordered here so the rest of the app sees one list, newest first.
export function watchDiscussions(cb) {
  const u = auth.currentUser;
  const rows = new Map();
  let err = null;
  let ready = 0;
  const emit = () => {
    const list = [...rows.values()].sort(
      (a, b) => (b.lastActivityAt?.toMillis?.() || 0) - (a.lastActivityAt?.toMillis?.() || 0)
    );
    cb(list, err);
  };
  const take = (snap) => {
    snap.docChanges().forEach((ch) => {
      if (ch.type === "removed") rows.delete(ch.doc.id);
      else rows.set(ch.doc.id, { id: ch.doc.id, ...ch.doc.data() });
    });
    emit();
  };
  const unsubs = [];
  unsubs.push(onSnapshot(
    query(collection(db, "posts"), where("audience", "==", "everyone"), limit(200)),
    take,
    (e) => { err = e; emit(); }
  ));
  if (u) {
    unsubs.push(onSnapshot(
      query(collection(db, "posts"), where("audience.ids", "array-contains", u.uid), limit(100)),
      take,
      (e) => { err = e; emit(); }
    ));
  }
  return () => unsubs.forEach((f) => { try { f(); } catch {} });
}

export async function createDiscussion({ title, body, communityId, kind = "discussion", poll = null, video = null, voice = null, dailyKey = null, postType = "discussion", audience = "everyone", ai = false }) {
  const u = auth.currentUser;
  const ref = doc(collection(db, "posts"));
  const batch = writeBatch(db);
  batch.set(doc(db, "rate", u.uid), { lastPost: serverTimestamp() }, { merge: true });
  batch.set(ref, {
    kind,
    title: title.trim(),
    body: body.trim(),
    authorId: u.uid,
    authorName: u.displayName || "مستخدم",
    commentCount: 0,
    createdAt: serverTimestamp(),
    lastActivityAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    communityId: communityId || null,
    visibility: "public",
    ...(poll && poll.length ? { poll: { options: poll } } : {}),
    ...(video && video.id ? { video: { id: video.id, url: video.url } } : {}),
    ...(voice && voice.url ? { voice: { url: voice.url, secs: Number(voice.secs) || 0, path: voice.path || "" } } : {}),
    // The type is what a community can be sorted by, and the audience is who
    // the poster says this is for. Neither is checked by the rules beyond the
    // shape, so the client keeps them honest.
    postType: postType || "discussion",
    audience: audience || "everyone",
    ...(ai === true ? { ai: true } : {}),
    // Which day's question this discussion answers, when it came from the card
    // on the feed. Absent on every other discussion.
    ...(dailyKey ? { dailyKey } : {})
  });
  await batch.commit();
  return ref.id;
}

/* ---------------------- following one discussion ------------------------ */
// The list lives per discussion and per person. It is readable by anyone signed
// in because the person who writes a comment is the one who sends the
// notification, and they cannot notify a list they cannot read.
export function setPostFollow(postId, uid, on) {
  const ref = doc(db, "postFollows", postId, "people", uid);
  return on ? setDoc(ref, { uid, at: serverTimestamp() }) : deleteDoc(ref);
}

export function watchPostFollow(postId, uid, cb) {
  if (!uid) { cb(false); return () => {}; }
  return onSnapshot(doc(db, "postFollows", postId, "people", uid),
    (s) => cb(s.exists()), () => cb(false));
}

export async function postFollowers(postId, limitN = 20) {
  try {
    const snap = await getDocs(query(collection(db, "postFollows", postId, "people"), limit(limitN)));
    return snap.docs.map((d) => d.id);
  } catch (e) { return []; }
}

// How many documents a collection holds, for the owner's numbers. A count is
// read, not guessed: if the collection cannot be read, the answer is null and
// the screen says so instead of showing a zero that means nothing.
export async function countCollection(name, limitN = 500) {
  try {
    const snap = await getDocs(query(collection(db, name), limit(limitN)));
    return { n: snap.size, capped: snap.size >= limitN };
  } catch (e) {
    return { n: null, error: (e && e.code) || "denied" };
  }
}

/* ------------------------------ time capsule ---------------------------- */
// A capsule is written now and opens on a date. The date is enforced by the
// rules against the server's clock, so nothing can read it early, including the
// person who wrote it from another device signed in as someone else.
export async function createCapsule({ title, body, publishAt }) {
  const u = auth.currentUser;
  if (!u) throw new Error("سجّل دخولك الأول");
  const when = publishAt instanceof Date ? publishAt : new Date(publishAt);
  if (!(when instanceof Date) || isNaN(when.getTime())) throw new Error("اختار تاريخ صحيح.");
  if (when.getTime() <= Date.now()) throw new Error("التاريخ لازم يكون في المستقبل.");
  const ref = doc(collection(db, "capsules"));
  await setDoc(ref, {
    authorId: u.uid,
    authorName: u.displayName || "مستخدم",
    title: String(title || "").slice(0, 200),
    body: String(body || "").slice(0, 5000),
    publishAt: Timestamp.fromDate(when),
    createdAt: serverTimestamp()
  });
  return ref.id;
}

// Only my own capsules can be listed, because only that query can be proven
// against the rules. A capsule becomes readable by others at its date, by link.
export function watchMyCapsules(uid, cb) {
  const q = query(collection(db, "capsules"), where("authorId", "==", uid), limit(50));
  return onSnapshot(q, (snap) => {
    const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    rows.sort((a, b) => (b.publishAt?.toMillis?.() || 0) - (a.publishAt?.toMillis?.() || 0));
    cb(rows);
  }, () => cb([]));
}

export async function getCapsule(id) {
  const snap = await getDoc(doc(db, "capsules", id));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
}

export function watchPost(postId, cb, onError) {
  return onSnapshot(
    doc(db, "posts", postId),
    (s) => cb(s.exists() ? { id: s.id, ...s.data() } : null),
    // A refused read is not the same as a missing one. The caller decides what
    // to say, and the two answers never share a message on screen.
    (err) => { if (onError) onError(err); else cb(null); }
  );
}

// One read of a discussion's comments, for the search index. Used once per
// session per discussion, never per keystroke: the index is what search reads.
export async function fetchCommentsOnce(postId) {
  const q = query(collection(db, "posts", postId, "comments"), orderBy("createdAt", "asc"), limit(500));
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export function watchComments(postId, cb) {
  const q = query(
    collection(db, "posts", postId, "comments"),
    orderBy("createdAt", "asc"),
    limit(500)
  );
  return onSnapshot(q, (snap) =>
    cb(snap.docs.map((d) => ({ id: d.id, ...d.data() })))
  );
}

// A comment can be a voice note. The rules still demand words, so a voice-only
// comment carries a short marker as its body: nothing is loosened at the rules
// layer, and everything that already shows a comment's text (notifications, the
// summary source list, search) keeps working instead of showing a blank line.
export const VOICE_COMMENT_BODY = "🎙️ تعليق صوتي";
export function isVoiceOnly(body) {
  return String(body || "").trim() === VOICE_COMMENT_BODY;
}

export async function addComment(postId, { body, parentId = null, rootId = null, voice = null }) {
  const u = auth.currentUser;
  const postRef = doc(db, "posts", postId);
  const cRef = doc(collection(db, "posts", postId, "comments"));
  // One transaction so the counter and the comment land together; the rules
  // require the counter to move by exactly one.
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(postRef);
    const n = (snap.data()?.commentCount || 0) + 1;
    tx.set(cRef, {
      authorId: u.uid,
      authorName: u.displayName || "مستخدم",
      body: body.trim() || (voice && voice.url ? VOICE_COMMENT_BODY : ""),
      ...(voice && voice.url
        ? { voice: { url: voice.url, secs: Number(voice.secs) || 0, path: voice.path || "" } }
        : {}),
      parentId,
      rootId,
      likedBy: [],
      createdAt: serverTimestamp()
    });
    tx.update(postRef, { commentCount: n, lastActivityAt: serverTimestamp() });
    // The rate limit reads this timestamp, and it moves in the same commit as
    // the comment, so it cannot be skipped.
    tx.set(doc(db, "rate", u.uid), { lastComment: serverTimestamp() }, { merge: true });
  });
  return cRef.id;
}

// One tap, one write: the liker adds or removes themselves from the list, and the
// rules refuse anything that is not exactly that.
export async function toggleLike(postId, commentId, like) {
  const u = auth.currentUser;
  if (!u) throw new Error("سجّل دخولك الأول");
  await updateDoc(doc(db, "posts", postId, "comments", commentId), {
    likedBy: like ? arrayUnion(u.uid) : arrayRemove(u.uid)
  });
}


/* ------------------------- messages, blocks, reports ---------------------- */
//
// A chat id is the two uids sorted and joined by "__", so both people compute
// the same document without a lookup and a rule can read the pair back out.
// Nothing here listens in the background: the conversation list listens while
// the messages screen is open, a thread listens while it is open, and both stop
// when they close. Sending is two writes, one message and one chat summary.

export function chatIdFor(a, b) {
  return [a, b].sort().join("__");
}

export function watchChats(uid, cb) {
  const q = query(collection(db, "chats"), where("members", "array-contains", uid), limit(50));
  return onSnapshot(q, (snap) => {
    const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const ms = (v) => (v && typeof v.toMillis === "function" ? v.toMillis() : 0);
    rows.sort((x, y) => ms(y.lastAt) - ms(x.lastAt));
    cb(rows);
  });
}

// One chat, live. The read receipts ride on this document, so the sender sees
// the other side's stamp move without reloading anything.
export function watchChat(cid, cb) {
  return onSnapshot(doc(db, "chats", cid),
    (s) => cb(s.exists() ? { id: s.id, ...s.data() } : null),
    () => cb(null));
}

// My own read position in this chat, and only mine: the rules refuse a write
// that would move the other member's stamp.
export async function markChatReadTo(cid, uid) {
  try {
    await updateDoc(doc(db, "chats", cid), { [`readAt.${uid}`]: serverTimestamp() });
  } catch (e) { /* a receipt is never worth an error on screen */ }
}

export function watchMessages(cid, cb) {
  const q = query(collection(db, "chats", cid, "messages"), orderBy("createdAt", "asc"), limit(100));
  return onSnapshot(q, (snap) => cb(snap.docs.map((d) => ({ id: d.id, ...d.data() }))));
}

let lastSentAt = 0;

export const VOICE_MSG_TEXT = "🎙️ رسالة صوتية";
export function isVoiceMsg(text) {
  return String(text || "").trim() === VOICE_MSG_TEXT;
}

export async function sendMessage(cid, otherUid, text, names, image, voice = null, replyTo = null) {
  const u = auth.currentUser;
  if (!u) throw new Error("سجّل دخولك الأول");
  const clean = String(text || "").trim().slice(0, 2000);
  if (!clean && !image && !voice) return;
  // A voice message keeps the words the rules require, as a marker, so nothing
  // is loosened at the rules layer and the chat's own bookkeeping (last text,
  // notification, sorting, read receipt) works exactly as it does for a typed
  // message. The marker is never shown in the thread: the player is.
  const shown = clean || (voice ? VOICE_MSG_TEXT : "");
  // One message a second, checked here so the person gets a sentence instead of
  // a permission error, and again in the rules so a script cannot skip it.
  const now = Date.now();
  if (now - lastSentAt < 1000) {
    const err = new Error("استنى لحظة قبل ما تبعت رسالة تانية.");
    err.code = "app/message-too-fast";
    throw err;
  }
  const chatRef = doc(db, "chats", cid);
  const batch = writeBatch(db);
  batch.set(doc(db, "rate", u.uid), { lastMessage: serverTimestamp() }, { merge: true });
  batch.set(doc(collection(db, "chats", cid, "messages")), {
    senderId: u.uid, text: shown, createdAt: serverTimestamp(), image: image || null,
    ...(voice && voice.url ? { voice: { url: voice.url, secs: Number(voice.secs) || 0, path: voice.path || "" } } : {}),
    // The reply keeps a short copy of what it answers, so the quote still reads
    // after the original is deleted. The id is kept too, so the thread can say
    // when the original is gone instead of pretending it is still there.
    ...(replyTo && replyTo.id
      ? { replyTo: { id: String(replyTo.id), preview: String(replyTo.preview || "").slice(0, 120), from: String(replyTo.from || "").slice(0, 60) } }
      : {})
  });
  // The chat document is created by the first message, so an empty conversation
  // never exists and costs nothing.
  batch.set(chatRef, {
    // Sorted, exactly like the chat id. The first message creates this document
    // and every later message updates it, and the rules refuse an update that
    // changes who is in the chat. Writing the two ids in whatever order the
    // sender happened to be in meant the other person's first reply looked like
    // a change of members and was refused, which the app then reported as a
    // block. Sorting here keeps the array identical for both sides.
    members: [u.uid, otherUid].sort(),
    names: names || {},
    lastText: clean ? clean.slice(0, 120) : (voice ? VOICE_MSG_TEXT : "📷 صورة"),
    lastAt: serverTimestamp(),
    lastSender: u.uid,
    unread: { [otherUid]: increment(1) }
  }, { merge: true });
  await batch.commit();
  lastSentAt = Date.now();
}

// Clearing a message from one person's own view. The other side keeps theirs:
// deleting for both would silently rewrite someone else's history.
export async function deleteMessageForMe(cid, messageId, uid) {
  await updateDoc(doc(db, "chats", cid, "messages", messageId), {
    deletedFor: arrayUnion(uid)
  });
}

export async function markChatRead(cid, uid) {
  await setDoc(doc(db, "chats", cid), { unread: { [uid]: 0 } }, { merge: true });
}

export async function blockUser(blockerUid, targetUid) {
  await setDoc(doc(db, "blocks", blockerUid, "targets", targetUid), { createdAt: serverTimestamp() });
}

export async function unblockUser(blockerUid, targetUid) {
  await deleteDoc(doc(db, "blocks", blockerUid, "targets", targetUid));
}

export function watchBlocked(uid, cb) {
  return onSnapshot(collection(db, "blocks", uid, "targets"), (snap) => {
    cb(new Set(snap.docs.map((d) => d.id)));
  }, () => cb(new Set()));
}

export async function fileReport({ targetType, targetId, targetOwnerId, reason }) {
  const u = auth.currentUser;
  if (!u) throw new Error("سجّل دخولك الأول");
  const ref = doc(collection(db, "reports"));
  await setDoc(ref, {
    reporterId: u.uid,
    reporterName: u.displayName || "مستخدم",
    targetType, targetId, targetOwnerId: targetOwnerId || null,
    reason: String(reason || "").trim().slice(0, 500),
    status: "open",
    createdAt: serverTimestamp()
  });
  return ref.id;
}


/* ------------------------------- moderation ------------------------------ */
export function watchSuspended(uid, cb) {
  return onSnapshot(doc(db, "suspended", uid), (s) => cb(s.exists() ? s.data() : null), () => cb(null));
}

export function watchReports(cb) {
  const q = query(collection(db, "reports"), where("status", "==", "open"), limit(100));
  return onSnapshot(q, (snap) => {
    const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const ms = (v) => (v && typeof v.toMillis === "function" ? v.toMillis() : 0);
    rows.sort((x, y) => ms(y.createdAt) - ms(x.createdAt));
    cb(rows);
  }, () => cb([]));
}

// Hiding keeps the words but takes them out of sight; removing deletes them.
export async function hideContent({ postId, commentId }) {
  const ref = commentId ? doc(db, "posts", postId, "comments", commentId) : doc(db, "posts", postId);
  await updateDoc(ref, { hidden: true, hiddenAt: serverTimestamp() });
}

export async function unhideContent({ postId, commentId }) {
  const ref = commentId ? doc(db, "posts", postId, "comments", commentId) : doc(db, "posts", postId);
  await updateDoc(ref, { hidden: false });
}

export async function removeContent({ postId, commentId }) {
  const ref = commentId ? doc(db, "posts", postId, "comments", commentId) : doc(db, "posts", postId);
  await deleteDoc(ref);
}

export async function suspendUser(uid, reason) {
  await setDoc(doc(db, "suspended", uid), {
    reason: String(reason || "").slice(0, 300),
    by: auth.currentUser?.uid || null,
    at: serverTimestamp()
  });
}

export async function unsuspendUser(uid) {
  await deleteDoc(doc(db, "suspended", uid));
}

export async function resolveReport(id, status) {
  await updateDoc(doc(db, "reports", id), { status: status || "closed" });
}

/* ------------------------------ communities ------------------------------ */
// A community is a name, a description and a member list. Its discussions are
// ordinary posts that carry a communityId, so the summary, the comments, the
// likes and the notifications inside a community are the same code as outside.
export function watchCommunities(cb) {
  const q = query(collection(db, "communities"), orderBy("createdAt", "desc"), limit(100));
  return onSnapshot(q, (snap) => cb(snap.docs.map((d) => ({ id: d.id, ...d.data() })), null),
    (err) => cb([], err));
}

export function watchCommunity(id, cb) {
  return onSnapshot(doc(db, "communities", id), (s) => cb(s.exists() ? { id: s.id, ...s.data() } : null));
}

export function watchCommunityMembers(id, cb) {
  const q = query(collection(db, "communities", id, "members"), limit(200));
  return onSnapshot(q, (snap) => cb(snap.docs.map((d) => ({ id: d.id, ...d.data() }))));
}

// One equality filter and no orderBy, so there is no composite index to create;
// at most 50 discussions come back and the newest activity is sorted in memory.
export function watchCommunityPosts(id, cb) {
  // Read the posts this person is allowed to read, then keep the ones in this
  // community. Filtering on communityId at the server would ask for posts the
  // rules may refuse, and a query that cannot be proven is refused whole.
  const q = query(collection(db, "posts"), where("audience", "==", "everyone"), limit(200));
  return onSnapshot(q, (snap) => {
    const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((d) => d.communityId === id);
    const ms = (v) => (v && typeof v.toMillis === "function" ? v.toMillis() : 0);
    rows.sort((x, y) => ms(y.lastActivityAt) - ms(x.lastActivityAt));
    cb(rows);
  });
}

export async function createCommunity({ name, description }) {
  const u = auth.currentUser;
  if (!u) throw new Error("سجّل دخولك الأول");
  const ref = doc(collection(db, "communities"));
  const batch = writeBatch(db);
  batch.set(ref, {
    name: name.trim(),
    description: description.trim(),
    ownerId: u.uid,
    ownerName: u.displayName || "مستخدم",
    memberCount: 1,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });
  // The creator is the first member, in the same commit, so a community can
  // never exist with a count that disagrees with its member list.
  batch.set(doc(db, "communities", ref.id, "members", u.uid), {
    displayName: u.displayName || "مستخدم",
    joinedAt: serverTimestamp()
  });
  await batch.commit();
  return ref.id;
}

export async function joinCommunity(id) {
  const u = auth.currentUser;
  if (!u) throw new Error("سجّل دخولك الأول");
  const batch = writeBatch(db);
  batch.set(doc(db, "communities", id, "members", u.uid), {
    displayName: u.displayName || "مستخدم",
    joinedAt: serverTimestamp()
  });
  batch.update(doc(db, "communities", id), { memberCount: increment(1) });
  await batch.commit();
}

export async function leaveCommunity(id) {
  const u = auth.currentUser;
  if (!u) throw new Error("سجّل دخولك الأول");
  const batch = writeBatch(db);
  batch.delete(doc(db, "communities", id, "members", u.uid));
  batch.update(doc(db, "communities", id), { memberCount: increment(-1) });
  await batch.commit();
}

export async function editCommunity(id, { name, description }) {
  await updateDoc(doc(db, "communities", id), {
    name: name.trim(), description: description.trim(), updatedAt: serverTimestamp()
  });
}

// Firestore never deletes a subcollection with its parent, so the member list
// goes first. The discussions inside stay: they are public discussions, and
// deleting a community should not quietly destroy other people's words.
export async function deleteCommunity(id) {
  const snap = await getDocs(query(collection(db, "communities", id, "members"), limit(400)));
  const batch = writeBatch(db);
  snap.docs.forEach((d) => batch.delete(d.ref));
  batch.delete(doc(db, "communities", id));
  await batch.commit();
}

/* ------------------------- profiles and following ------------------------ */
export function watchUser(uid, cb) {
  return onSnapshot(doc(db, "users", uid), (s) => cb(s.exists() ? { id: s.id, ...s.data() } : null));
}

// Everyone's public card, kept small: it carries a 96px thumbnail, not the photo.
export function watchUsers(cb) {
  const q = query(collection(db, "users"), limit(300));
  return onSnapshot(q, (snap) => {
    const map = {};
    snap.docs.forEach((d) => { map[d.id] = d.data(); });
    cb(map);
  });
}

export async function updateProfileFields(uid, fields) {
  await setDoc(doc(db, "users", uid), { ...fields, updatedAt: serverTimestamp() }, { merge: true });
}

// A handle is owned by the usernames/{handle} document, not by the copy of the
// name on the profile. The claim document is the only thing that decides who
// owns a handle, so it is the only thing this function consults.
// Idempotent on purpose: claiming a handle you already own is a success, not a
// conflict. That is what lets someone save their profile twice, or recover a
// profile whose name field never got written.
export async function claimUsername(handle) {
  const u = auth.currentUser;
  if (!u) throw new Error("سجّل دخولك الأول");
  const ref = doc(db, "usernames", handle);
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists()) {
      const owner = snap.data().uid;
      if (owner === u.uid) return { handle, alreadyMine: true };
      const err = new Error("taken");
      err.code = "username-taken";
      throw err;
    }
    tx.set(ref, { uid: u.uid, createdAt: serverTimestamp() });
    return { handle, alreadyMine: false };
  });
}

// Renaming frees the old handle, otherwise it would be held forever by someone
// who no longer uses it.
export async function releaseUsername(handle) {
  const u = auth.currentUser;
  if (!u || !handle) return;
  const ref = doc(db, "usernames", handle);
  const snap = await getDoc(ref);
  if (snap.exists() && snap.data().uid === u.uid) await deleteDoc(ref);
}

// Every handle that exists, read once and kept for the session. A handle is
// the only thing a mention needs, and the claim documents are readable by
// anyone: that is what makes a quiet person nameable instead of only the
// people this browser happens to have seen.
export async function listHandles(limitN = 500) {
  try {
    const snap = await getDocs(query(collection(db, "usernames"), limit(limitN)));
    return snap.docs.map((d) => ({ username: d.id, uid: d.data().uid }));
  } catch (e) { return []; }
}

// Who owns a handle, for a person filling their own circles. The claim document
// is public because a handle has to be checkable before it is taken.
export async function uidForHandle(handle) {
  const h = String(handle || "").trim().toLowerCase().replace(/^@/, "");
  if (!h) return null;
  const snap = await getDoc(doc(db, "usernames", h));
  return snap.exists() ? snap.data().uid : null;
}

export function watchMedia(uid, kind, cb) {
  return onSnapshot(doc(db, "users", uid, "media", kind), (s) =>
    cb(s.exists() ? s.data().data || null : null)
  );
}

export async function saveMedia(uid, kind, dataUrl) {
  await setDoc(doc(db, "users", uid, "media", kind), { data: dataUrl, updatedAt: serverTimestamp() });
}

export function watchFollowing(uid, cb) {
  return onSnapshot(collection(db, "users", uid, "following"), (snap) =>
    cb(snap.docs.map((d) => d.id))
  );
}

export function watchFollowers(uid, cb) {
  return onSnapshot(collection(db, "users", uid, "followers"), (snap) =>
    cb(snap.docs.map((d) => d.id))
  );
}

export async function setFollow(targetId, on) {
  const me = auth.currentUser;
  if (!me) throw new Error("سجّل دخولك الأول");
  if (me.uid === targetId) throw new Error("مش ممكن تتابع نفسك");
  const batch = writeBatch(db);
  const mine = doc(db, "users", me.uid, "following", targetId);
  const theirs = doc(db, "users", targetId, "followers", me.uid);
  if (on) {
    batch.set(mine, { createdAt: serverTimestamp() });
    batch.set(theirs, { createdAt: serverTimestamp() });
  } else {
    batch.delete(mine);
    batch.delete(theirs);
  }
  await batch.commit();
}

export function watchUserPosts(uid, cb) {
  // Public posts only: a query that also asked for someone's circle posts could
  // not be proven against the rules for a reader who is not in them, and would
  // be refused outright. Circle posts are shown in the feed to the people they
  // are for, not on a public profile.
  const q = query(collection(db, "posts"), where("audience", "==", "everyone"), limit(200));
  return onSnapshot(q, (snap) => {
    const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((d) => d.authorId === uid);
    rows.sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0));
    cb(rows);
  });
}

/* ------------------------------ AI summary ------------------------------ */
const summaryRef = (postId) => doc(db, "posts", postId, "ai", "summary");

export function watchSummary(postId, cb) {
  return onSnapshot(summaryRef(postId), (s) => cb(s.exists() ? s.data() : null));
}

// Short lease so two phones don't pay for the same generation at the same time.
export async function lockSummary(postId, ttlMs = 90000) {
  const ref = summaryRef(postId);
  const now = Date.now();
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    const held = snap.exists() ? snap.data().lockUntil?.toMillis?.() || 0 : 0;
    if (held > now) {
      const err = new Error("locked");
      err.code = "locked";
      throw err;
    }
    tx.set(ref, { lockUntil: Timestamp.fromMillis(now + ttlMs) }, { merge: true });
  });
}

export async function saveSummary(postId, payload) {
  await setDoc(
    summaryRef(postId),
    { ...payload, lockUntil: null, updatedAt: serverTimestamp() },
    { merge: true }
  );
}

export async function releaseLock(postId) {
  await setDoc(summaryRef(postId), { lockUntil: null }, { merge: true });
}


/* ------------------------------ post likes ------------------------------ */
// The liker adds themselves and the count moves by exactly one, in a single
// write. The rules refuse anything else, so the count cannot be forged.
export async function setPostLike(postId, like) {
  const u = auth.currentUser;
  if (!u) throw new Error("سجّل دخولك الأول");
  await updateDoc(doc(db, "posts", postId), {
    likedBy: like ? arrayUnion(u.uid) : arrayRemove(u.uid),
    likeCount: increment(like ? 1 : -1)
  });
}

/* --------------------------- edit and delete ---------------------------- */
export async function editPost(postId, { title, body }) {
  await updateDoc(doc(db, "posts", postId), { title, body, updatedAt: serverTimestamp() });
}

// Firestore never deletes a subcollection with its parent, so the comments go
// first. If this is interrupted the post survives with some comments already
// gone, which is visible and recoverable; the reverse would leave comments no
// one can reach.
export async function deletePost(postId) {
  for (let round = 0; round < 20; round++) {
    const snap = await getDocs(query(collection(db, "posts", postId, "comments"), limit(400)));
    if (snap.empty) break;
    const batch = writeBatch(db);
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
    if (snap.size < 400) break;
  }
  await deleteDoc(doc(db, "posts", postId));
}

export async function editComment(postId, commentId, body) {
  await updateDoc(doc(db, "posts", postId, "comments", commentId), { body, editedAt: serverTimestamp() });
}

export async function deleteComment(postId, commentId) {
  await deleteDoc(doc(db, "posts", postId, "comments", commentId));
  await updateDoc(doc(db, "posts", postId), {
    commentCount: increment(-1),
    lastActivityAt: serverTimestamp()
  });
}

/* ----------------------------- notifications ---------------------------- */
// One document per event per actor, with a deterministic id, so liking twice or
// following twice cannot produce two notifications for the same thing.
function notifKey(type, actorId, target) {
  return `${type}_${actorId}_${target}`.replace(/[^A-Za-z0-9_]/g, "").slice(0, 200);
}

export async function notify(recipientId, { type, targetId, postId, postTitle, commentId, body, actorName }) {
  const u = auth.currentUser;
  if (!u || !recipientId || recipientId === u.uid) return;
  const id = notifKey(type, u.uid, targetId || postId || commentId || "");
  await setDoc(doc(db, "notifications", recipientId, "items", id), {
    type,
    actorId: u.uid,
    actorName: actorName || "",
    postId: postId || "",
    postTitle: postTitle || "",
    commentId: commentId || "",
    body: (body || "").slice(0, 160),
    read: false,
    createdAt: serverTimestamp()
  }, { merge: true });
}

export function watchNotifications(uid, cb) {
  const q = query(collection(db, "notifications", uid, "items"), orderBy("createdAt", "desc"), limit(60));
  return onSnapshot(q, (snap) => cb(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
    (err) => { console.error(err); cb([]); });
}

export async function markNotificationRead(uid, id) {
  await updateDoc(doc(db, "notifications", uid, "items", id), { read: true });
}

export async function markAllNotificationsRead(uid, ids) {
  if (!ids.length) return;
  const batch = writeBatch(db);
  ids.forEach((id) => batch.update(doc(db, "notifications", uid, "items", id), { read: true }));
  await batch.commit();
}

export async function deleteNotification(uid, id) {
  await deleteDoc(doc(db, "notifications", uid, "items", id));
}

// ---- saved discussions (stage C) ------------------------------------------
//
// A bookmark lives under the person who made it, so what someone saved is
// theirs alone and the discussion itself is never touched.
export function watchBookmarks(uid, cb) {
  const q = query(collection(db, "bookmarks", uid, "items"), orderBy("createdAt", "desc"), limit(100));
  return onSnapshot(q, (snap) => cb(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
    (err) => { console.error(err); cb([]); });
}

export async function setBookmark(postId, on) {
  const u = auth.currentUser;
  if (!u) throw new Error("سجّل دخولك الأول");
  const ref = doc(db, "bookmarks", u.uid, "items", postId);
  if (on) await setDoc(ref, { postId, createdAt: serverTimestamp() });
  else await deleteDoc(ref);
}

export async function fetchPostsByIds(ids) {
  const out = [];
  for (const id of ids) {
    try {
      const s = await getDoc(doc(db, "posts", id));
      if (s.exists()) out.push({ id: s.id, ...s.data() });
    } catch (e) { console.error(e); }
  }
  return out;
}

// ---- polls (stage C) ------------------------------------------------------
//
// A vote is a document per voter, not a counter, so a tally is counted from the
// people who voted and no client can set a number. You may change your vote.
export function watchVotes(postId, cb) {
  return onSnapshot(collection(db, "posts", postId, "votes"),
    (snap) => cb(snap.docs.map((d) => ({ uid: d.id, ...d.data() }))),
    (err) => { console.error(err); cb([]); });
}

export async function castVote(postId, optionIndex) {
  const u = auth.currentUser;
  if (!u) throw new Error("سجّل دخولك الأول");
  await setDoc(doc(db, "posts", postId, "votes", u.uid),
    { optionIndex, createdAt: serverTimestamp() }, { merge: true });
}

// ---- settings (stage E) ---------------------------------------------------
//
// Dialect, text size, motion and what the person wants to be told about. Kept
// beside the profile rather than inside it, so the profile document keeps its
// narrow update rule.
export function watchPrefs(uid, cb) {
  return onSnapshot(doc(db, "users", uid, "prefs", "app"),
    (s) => cb(s.exists() ? s.data() : {}),
    (err) => { console.error(err); cb({}); });
}

export async function savePrefs(uid, prefs) {
  await setDoc(doc(db, "users", uid, "prefs", "app"),
    { ...prefs, updatedAt: serverTimestamp() }, { merge: true });
}

// ---- community roles, rules and a pinned discussion (stage F) -------------
//
// A member document carries a role. Only the owner hands out roles, and a mod
// can never touch the owner or another mod's role.
export async function setMemberRole(cid, uid, role) {
  // The role list lives on the community itself: adding someone to it is the
  // whole act, and taking them out is removing them from the array.
  await updateDoc(doc(db, "communities", cid),
    { mods: role === "mod" ? arrayUnion(uid) : arrayRemove(uid) });
}

export async function removeMember(cid, uid) {
  const batch = writeBatch(db);
  batch.delete(doc(db, "communities", cid, "members", uid));
  batch.update(doc(db, "communities", cid), { memberCount: increment(-1) });
  await batch.commit();
}

export async function saveCommunityMeta(cid, patch) {
  const out = { updatedAt: serverTimestamp() };
  if (patch.rules !== undefined) out.rules = String(patch.rules).slice(0, 1000);
  if (patch.pinnedPostId !== undefined) out.pinnedPostId = patch.pinnedPostId;
  await updateDoc(doc(db, "communities", cid), out);
}

// ---- moderation with a duration, and a log of what was done (stage G) ----
//
// A suspension may carry an end. An expired one stops applying on its own,
// because the rules compare it with the request time rather than trusting the
// client to clear it.
export async function suspendUserFor(uid, reason, days) {
  const doc = {
    reason: String(reason || "").slice(0, 300),
    by: auth.currentUser?.uid || null,
    at: serverTimestamp()
  };
  // A permanent suspension carries no end date at all, so the rule's comparison
  // never sees a null where it expects a time.
  if (days) doc.until = Timestamp.fromMillis(Date.now() + days * 86400000);
  await setDoc(doc(db, "suspended", uid), doc);
}

export function watchModlog(cb) {
  const q = query(collection(db, "modlog"), orderBy("at", "desc"), limit(50));
  return onSnapshot(q, (snap) => cb(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
    (err) => { console.error(err); cb([]); });
}

export async function logMod(action, target, note) {
  const ref = doc(collection(db, "modlog"));
  await setDoc(ref, {
    action: String(action || "").slice(0, 40),
    target: String(target || "").slice(0, 200),
    note: String(note || "").slice(0, 300),
    by: auth.currentUser?.uid || null,
    byName: auth.currentUser?.displayName || "",
    at: serverTimestamp()
  });
}

// ---- owner backup (stage H) ----------------------------------------------
//
// A backup is taken by the owner's own browser, so it costs nothing and needs
// no paid export. It reads every collection the owner is allowed to read and
// returns one object; the caller turns it into a file. Firebase's automated
// backups are a paid feature, which is why this exists.
export async function exportEverything() {
  const out = { takenAt: new Date().toISOString(), users: [], posts: [], communities: [], reports: [], usernames: [] };
  const grab = async (path, limitN = 500) => {
    const snap = await getDocs(query(collection(db, path), limit(limitN)));
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  };
  out.users = await grab("users");
  out.communities = await grab("communities");
  out.usernames = await grab("usernames");
  const posts = await grab("posts");
  for (const p of posts) {
    let comments = [];
    try { comments = await grab(`posts/${p.id}/comments`); } catch (e) { console.error(e); }
    out.posts.push({ ...p, comments });
  }
  try { out.reports = await grab("reports"); } catch (e) { console.error(e); }
  out.counts = {
    users: out.users.length,
    posts: out.posts.length,
    comments: out.posts.reduce((n, p) => n + p.comments.length, 0),
    communities: out.communities.length,
    reports: out.reports.length
  };
  return out;
}

// ---- my own data, as one file -------------------------------------------
// Only what the rules let a person read about themselves: their profile, the
// discussions they wrote, the comments they wrote (a collection-group query the
// rules answer only for the caller's own authorId), their capsules, the
// messages they sent, the people they follow and who follows them, and their
// saves. Nothing written by anyone else, and no password or token.
export async function exportMyData() {
  const u = auth.currentUser;
  if (!u) throw new Error("سجّل دخولك الأول");
  const uid = u.uid;
  const out = {
    takenAt: new Date().toISOString(),
    account: { uid, email: u.email || "", created: u.metadata?.creationTime || "" },
    profile: null, discussions: [], comments: [], capsules: [], messages: [],
    following: [], followers: [], bookmarks: [], communitiesOwned: []
  };
  const plain = (d) => {
    const o = { id: d.id };
    const data = d.data() || {};
    Object.keys(data).forEach((k) => {
      const v = data[k];
      if (v && typeof v.toDate === "function") o[k] = v.toDate().toISOString();
      else if (Array.isArray(v)) o[k] = v.map((x) => (x && typeof x === "object" ? JSON.parse(JSON.stringify(x)) : x));
      else if (v && typeof v === "object") o[k] = JSON.parse(JSON.stringify(v));
      else o[k] = v;
    });
    return o;
  };
  const grab = async (make) => {
    try { return (await getDocs(make())).docs.map(plain); }
    catch (e) { console.warn("export skipped one part", e?.code || e?.message); return []; }
  };
  try {
    const me = await getDoc(doc(db, "users", uid));
    out.profile = me.exists() ? plain(me) : null;
  } catch (e) { console.warn("export profile", e?.code || e?.message); }
  out.discussions = await grab(() => query(collection(db, "posts"), where("authorId", "==", uid), limit(500)));
  out.comments = await grab(() => query(collectionGroup(db, "comments"), where("authorId", "==", uid), limit(500)));
  out.capsules = await grab(() => query(collection(db, "capsules"), where("authorId", "==", uid), limit(200)));
  out.communitiesOwned = await grab(() => query(collection(db, "communities"), where("ownerId", "==", uid), limit(200)));
  out.following = await grab(() => collection(db, "users", uid, "following"));
  out.followers = await grab(() => collection(db, "users", uid, "followers"));
  out.bookmarks = await grab(() => collection(db, "bookmarks", uid, "items"));
  // The messages I sent, from the chats I am in. A chat's messages are readable
  // by both members, so the filter to my own senderId is a courtesy, not a rule.
  const chats = await grab(() => query(collection(db, "chats"), where("members", "array-contains", uid), limit(200)));
  for (const c of chats) {
    const mine = await grab(() => query(collection(db, "chats", c.id, "messages"), where("senderId", "==", uid), limit(500)));
    mine.forEach((m) => out.messages.push({ chatId: c.id, ...m }));
  }
  out.counts = {
    discussions: out.discussions.length,
    comments: out.comments.length,
    capsules: out.capsules.length,
    messages: out.messages.length,
    following: out.following.length,
    followers: out.followers.length,
    bookmarks: out.bookmarks.length,
    communitiesOwned: out.communitiesOwned.length
  };
  return out;
}

// ---- stories (text on a colour, 24 hours) --------------------------------
export function watchStories(cb) {
  const q = query(collection(db, "stories"), orderBy("createdAt", "desc"), limit(60));
  return onSnapshot(q, (snap) => {
    const now = Date.now();
    const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
      .filter((s) => {
        const end = s.expiresAt && typeof s.expiresAt.toMillis === "function" ? s.expiresAt.toMillis() : 0;
        return end > now;
      });
    cb(rows);
  }, (err) => { console.error(err); cb([]); });
}

export async function addStory({ text, color, image, music }) {
  const u = auth.currentUser;
  if (!u) throw new Error("سجّل دخولك الأول");
  const ref = doc(collection(db, "stories"));
  const body = {
    authorId: u.uid,
    authorName: u.displayName || "مستخدم",
    text: String(text || "").slice(0, 280),
    color: String(color || "#7c3aed").slice(0, 20),
    createdAt: serverTimestamp(),
    expiresAt: Timestamp.fromMillis(Date.now() + 24 * 3600 * 1000)
  };
  // A story may carry one picture and one song link, the same two the app puts
  // on it: the picture is the descriptor storage.js returns, the song is a link
  // that stays where it lives.
  if (image) body.image = image;
  if (music) body.music = { url: music.url, host: music.host, label: music.label };
  await setDoc(ref, body);
  return ref.id;
}

export async function deleteStory(id) {
  await deleteDoc(doc(db, "stories", id));
}

// ---- live text rooms -----------------------------------------------------
export function watchRooms(cb) {
  const q = query(collection(db, "rooms"), orderBy("lastAt", "desc"), limit(50));
  return onSnapshot(q, (snap) => cb(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
    (err) => { console.error(err); cb([]); });
}

export async function createRoom({ name, topic }) {
  const u = auth.currentUser;
  if (!u) throw new Error("سجّل دخولك الأول");
  const ref = doc(collection(db, "rooms"));
  await setDoc(ref, {
    name: String(name || "").trim().slice(0, 60),
    topic: String(topic || "").trim().slice(0, 200),
    ownerId: u.uid,
    ownerName: u.displayName || "مستخدم",
    closed: false,
    createdAt: serverTimestamp(),
    lastAt: serverTimestamp()
  });
  return ref.id;
}

export function watchRoom(id, cb) {
  return onSnapshot(doc(db, "rooms", id), (s) => cb(s.exists() ? { id: s.id, ...s.data() } : null));
}

export function watchRoomMessages(id, cb) {
  const q = query(collection(db, "rooms", id, "messages"), orderBy("createdAt", "asc"), limit(300));
  return onSnapshot(q, (snap) => cb(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
    (err) => { console.error(err); cb([]); });
}

export async function sendRoomMessage(id, text, isOwner) {
  const u = auth.currentUser;
  if (!u) throw new Error("سجّل دخولك الأول");
  const ref = doc(collection(db, "rooms", id, "messages"));
  // The message is written on its own, never batched with the room document.
  // lastAt on the room is owner-only in the rules, so putting both in one batch
  // meant the whole write was refused for everybody except the person who
  // opened the room: a room only its owner could speak in.
  await setDoc(ref, {
    authorId: u.uid,
    authorName: u.displayName || "مستخدم",
    text: String(text || "").trim().slice(0, 1000),
    createdAt: serverTimestamp()
  });
  if (!isOwner) return;
  try { await updateDoc(doc(db, "rooms", id), { lastAt: serverTimestamp() }); }
  catch (e) { console.warn("room lastAt not updated", e && e.code); }
}

export async function setRoomClosed(id, closed) {
  await updateDoc(doc(db, "rooms", id), { closed: Boolean(closed), lastAt: serverTimestamp() });
}

// ---- sessions and devices (pre-launch gate) ------------------------------
//
// Every signed-in device keeps one document under its own account. Clearing
// them all is "log out everywhere": the other devices are watching their own
// document, and when it disappears they sign themselves out. No server, no
// admin key, and nothing that costs money.
export function watchSessions(uid, cb) {
  const q = query(collection(db, "users", uid, "sessions"), limit(20));
  return onSnapshot(q, (snap) => cb(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
    (err) => { console.error(err); cb([]); });
}

export function watchMySession(uid, sid, cb) {
  return onSnapshot(doc(db, "users", uid, "sessions", sid),
    (s) => cb(s.exists() ? { id: s.id, ...s.data() } : null),
    (err) => { console.error(err); cb(null); });
}

function deviceLabel() {
  const ua = navigator.userAgent || "";
  if (/Android/i.test(ua)) return "أندرويد";
  if (/iPhone|iPad|iPod/i.test(ua)) return "آيفون";
  if (/Windows/i.test(ua)) return "ويندوز";
  if (/Mac OS X/i.test(ua)) return "ماك";
  if (/Linux/i.test(ua)) return "لينكس";
  return "جهاز";
}

export async function startSession(uid) {
  const ref = doc(collection(db, "users", uid, "sessions"));
  await setDoc(ref, {
    device: deviceLabel(),
    ua: (navigator.userAgent || "").slice(0, 180),
    createdAt: serverTimestamp(),
    lastSeen: serverTimestamp()
  });
  return ref.id;
}

export async function touchSession(uid, sid) {
  try { await updateDoc(doc(db, "users", uid, "sessions", sid), { lastSeen: serverTimestamp() }); }
  catch (e) { /* the session was cleared elsewhere; the watcher signs us out */ }
}

export async function endSession(uid, sid) {
  try { await deleteDoc(doc(db, "users", uid, "sessions", sid)); } catch (e) { console.error(e); }
}

export async function clearAllSessions(uid) {
  const snap = await getDocs(query(collection(db, "users", uid, "sessions"), limit(50)));
  const batch = writeBatch(db);
  snap.docs.forEach((d) => batch.delete(d.ref));
  await batch.commit();
}

// ---- email verification (pre-launch gate) --------------------------------
// Firebase sends the mail itself, which is free on the Spark plan. The account
// works while unverified, but the app says so plainly and offers to send again.
export async function sendVerification() {
  const u = auth.currentUser;
  if (!u) throw new Error("سجّل دخولك الأول");
  await sendEmailVerification(u);
}

export async function refreshVerification() {
  const u = auth.currentUser;
  if (!u) return false;
  await reload(u);
  return Boolean(u.emailVerified);
}

/* -------------------------- leaving the place ---------------------------
// Deleting an account is a real deletion, not a request: the person clears
// their own profile, settings, sessions, saved discussions, notifications,
// votes and blocks, then removes the login itself. Discussions and comments
// stay, without a name, because they are already part of someone else's
// conversation. The clearing steps are best-effort and independent, so one
// stubborn document cannot leave the account half gone - with one exception:
// the profile. If the profile survives, the login is not touched, because a
// deleted login with a public profile is the worst of both.
*/
export async function deleteAccountData(uid, handle) {
  const tried = [];
  const nuke = async (label, ref) => {
    tried.push(label);
    try { await deleteDoc(ref); }
    catch (e) { console.warn("delete failed", label, e && e.code); }
  };
  const nukeCollection = async (label, coll) => {
    try {
      const snap = await getDocs(query(coll, limit(200)));
      for (const d of snap.docs) await nuke(label, d.ref);
    } catch (e) { /* unreadable: nothing to clear */ }
  };

  // A name must not survive the account. The name is copied into every post
  // and comment at the moment they are written, so deleting the profile alone
  // would leave it in public. Every one of them is rewritten to a neutral label
  // first; the words stay, the person does not.
  const GONE = "حساب محذوف";
  const scrub = async (ref, data) => {
    const patch = { authorName: GONE };
    if (Object.prototype.hasOwnProperty.call(data || {}, "authorPhoto")) patch.authorPhoto = "";
    try { await updateDoc(ref, patch); tried.push("scrub"); }
    catch (e) { console.warn("could not clear a name", e && e.code); }
  };

  try {
    const mine = await getDocs(query(collection(db, "posts"), where("authorId", "==", uid), limit(200)));
    for (const d of mine.docs) await scrub(d.ref, d.data());
  } catch (e) { console.warn("posts not reachable for the name sweep", e && e.code); }

  let sweptEverywhere = false;
  try {
    // The person's own comments, wherever they sit - including under someone
    // else's circle post, which the public walk cannot reach. The rules allow a
    // collection-group read only when the author being queried is the caller,
    // so this finds their words without reopening comments to anyone else.
    const mine = await getDocs(query(collectionGroup(db, "comments"), where("authorId", "==", uid), limit(300)));
    for (const d of mine.docs) {
      const data = d.data();
      if (data && data.authorId === uid) await scrub(d.ref, data);
    }
    sweptEverywhere = true;
  } catch (e) {
    // A missing index or a refused query is not a reason to leave the name in
    // place everywhere: fall back to the discussions anyone may read, and say
    // in the console that the sweep was partial.
    console.warn("own-comments sweep fell back to public discussions", e && e.code);
  }
  if (!sweptEverywhere) {
    try {
      const posts = await getDocs(query(collection(db, "posts"), where("audience", "==", "everyone"), limit(500)));
      for (const p of posts.docs) {
        try {
          const cs = await getDocs(query(collection(db, "posts", p.id, "comments"), limit(300)));
          for (const d of cs.docs) {
            const data = d.data();
            if (data && data.authorId === uid) await scrub(d.ref, data);
          }
        } catch (e) { /* a discussion that cannot be read is skipped */ }
      }
    } catch (e) { console.warn("public walk for the name sweep failed", e && e.code); }
  }

  await nuke("profile", doc(db, "users", uid));

  // The profile is the one document that has to be gone before the login is.
  // It is read back rather than trusted: a refused delete, a dropped request or
  // a timeout would otherwise leave the login removed and the profile still on
  // the site. Unreadable counts as still there, because the safe answer is to
  // stop and let the person try again.
  let profileGone = false;
  try {
    profileGone = !(await getDoc(doc(db, "users", uid))).exists();
  } catch (e) {
    console.warn("could not confirm the profile is gone", e && e.code);
  }
  if (!profileGone) {
    const err = new Error("بروفايلك لسه موجود على الموقع، فما مسحناش الدخول. جرّب الحذف تاني بعد شوية.");
    err.code = "profile/still-there";
    throw err;
  }
  for (const sub of ["sessions", "prefs", "media", "following", "followers"]) {
    await nukeCollection(sub, collection(db, "users", uid, sub));
  }
  await nukeCollection("notifications", collection(db, "notifications", uid, "items"));
  await nukeCollection("bookmarks", collection(db, "bookmarks", uid, "items"));
  await nukeCollection("blocks", collection(db, "blocks", uid, "targets"));

  // A vote lives under the discussion it was cast in, so every discussion has
  // to be visited. Reading the list is public, so this needs no extra access.
  try {
    const posts = await getDocs(query(collection(db, "posts"), where("audience", "==", "everyone"), limit(500)));
    for (const p of posts.docs) await nuke("vote", doc(db, "posts", p.id, "votes", uid));
  } catch (e) { /* nothing readable */ }

  if (handle) await nuke("handle", doc(db, "usernames", handle));

  return { tried };
}

// The login itself. Firebase refuses this when the session is old, and says so
// with its own code, which the caller turns into plain Arabic.
export async function deleteAuthAccount() {
  const u = auth.currentUser;
  if (!u) throw new Error("الجلسة خلصت. سجّل دخولك تاني وجرّب.");
  await deleteUser(u);
}

// Firebase refuses to delete an account whose sign-in is old. Asking for the
// password once and signing in again is the fix; nothing is deleted twice.
export async function reauthenticate(password) {
  const u = auth.currentUser;
  if (!u || !u.email) throw new Error("مفيش حساب مسجّل");
  const cred = EmailAuthProvider.credential(u.email, password);
  await reauthenticateWithCredential(u, cred);
}

// A Google account has no password to type, so asking for one is a door that
// can never open. The fresh sign-in has to come from Google itself.
export function isGoogleUser() {
  const u = auth.currentUser;
  return Boolean(u && (u.providerData || []).some((p) => p.providerId === "google.com"));
}

// Picking a different account here is refused by Firebase with
// auth/user-mismatch, and the caller says so instead of continuing. A blocked
// popup falls back to the redirect, which lands back on this page and is picked
// up by finishGoogleRedirect.
export async function reauthenticateGoogle() {
  const u = auth.currentUser;
  if (!u) throw new Error("مفيش حساب مسجّل");
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  try {
    await reauthenticateWithPopup(u, provider);
    return { redirected: false };
  } catch (e) {
    if (e && (e.code === "auth/popup-blocked" || e.code === "auth/operation-not-supported-in-this-environment")) {
      await reauthenticateWithRedirect(u, provider);
      return { redirected: true };
    }
    throw e;
  }
}

