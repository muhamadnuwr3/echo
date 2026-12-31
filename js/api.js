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
  signInWithEmailAndPassword, signOut, updateProfile
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";
import {
  getFirestore, collection, doc, setDoc, onSnapshot, query, orderBy, limit,
  serverTimestamp, Timestamp, runTransaction, writeBatch, updateDoc, deleteDoc,
  arrayUnion, arrayRemove, where, getDoc, getDocs, increment
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";
import { firebaseConfig } from "./config.js";

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);

/* ------------------------------- identity ------------------------------- */
export function watchAuth(cb) { return onAuthStateChanged(auth, cb); }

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
export function watchDiscussions(cb) {
  const q = query(collection(db, "posts"), orderBy("lastActivityAt", "desc"), limit(50));
  return onSnapshot(
    q,
    (snap) => cb(snap.docs.map((d) => ({ id: d.id, ...d.data() })), null),
    (err) => cb([], err)
  );
}

export async function createDiscussion({ title, body, communityId }) {
  const u = auth.currentUser;
  const ref = doc(collection(db, "posts"));
  await setDoc(ref, {
    kind: "discussion",
    title: title.trim(),
    body: body.trim(),
    authorId: u.uid,
    authorName: u.displayName || "مستخدم",
    commentCount: 0,
    createdAt: serverTimestamp(),
    lastActivityAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    communityId: communityId || null,
    visibility: "public"
  });
  return ref.id;
}

export function watchPost(postId, cb) {
  return onSnapshot(doc(db, "posts", postId), (s) =>
    cb(s.exists() ? { id: s.id, ...s.data() } : null)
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

export async function addComment(postId, { body, parentId = null, rootId = null }) {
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
      body: body.trim(),
      parentId,
      rootId,
      likedBy: [],
      createdAt: serverTimestamp()
    });
    tx.update(postRef, { commentCount: n, lastActivityAt: serverTimestamp() });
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
  const q = query(collection(db, "posts"), where("communityId", "==", id), limit(50));
  return onSnapshot(q, (snap) => {
    const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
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
  const q = query(collection(db, "posts"), where("authorId", "==", uid), limit(50));
  return onSnapshot(q, (snap) => {
    const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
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
