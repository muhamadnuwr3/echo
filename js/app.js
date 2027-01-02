import {
  watchAuth, signUp, signIn, signOutUser, setAuthName, ensureUserDoc,
  watchDiscussions, createDiscussion, watchPost, watchComments, addComment, toggleLike,
  fetchCommentsOnce,
  watchSummary, lockSummary, saveSummary, releaseLock,
  watchUser, watchUsers, updateProfileFields, claimUsername, releaseUsername,
  watchFollowing, watchFollowers, setFollow, watchUserPosts,
  setPostLike, editPost, deletePost, editComment, deleteComment,
  notify, watchNotifications, markNotificationRead, markAllNotificationsRead, deleteNotification,
  watchCommunities, watchCommunity, watchCommunityMembers, watchCommunityPosts,
  createCommunity, joinCommunity, leaveCommunity, editCommunity, deleteCommunity,
  chatIdFor, watchChats, watchMessages, sendMessage, markChatRead, deleteMessageForMe,
  watchChat, markChatReadTo, VOICE_COMMENT_BODY, isVoiceOnly, uidForHandle, VOICE_MSG_TEXT, isVoiceMsg,
  setPostFollow, watchPostFollow, postFollowers, createCapsule, watchMyCapsules, getCapsule, countCollection, listHandles,
  blockUser, unblockUser, watchBlocked, fileReport,
  watchSuspended, watchReports, hideContent, unhideContent, removeContent, suspendUser, unsuspendUser, resolveReport,
  setMemberRole, removeMember, saveCommunityMeta, suspendUserFor, watchModlog, logMod, exportEverything, exportMyData,
  watchSessions, watchMySession, startSession, touchSession, endSession, clearAllSessions,
  sendVerification, refreshVerification,
  watchStories, addStory, deleteStory, watchRooms, createRoom, watchRoom, watchRoomMessages, sendRoomMessage, setRoomClosed,
  watchBookmarks, setBookmark, fetchPostsByIds, watchVotes, castVote, watchPrefs, savePrefs,
  deleteAccountData, deleteAuthAccount, reauthenticate, isGoogleUser, reauthenticateGoogle,
  signInWithGoogle, finishGoogleRedirect
} from "./api.js";
import { generateSummary, aiEnabled, askDiscussion, translateText } from "./ai.js";
import * as storage from "./storage.js";
import { initSound, setSoundEnabled, playChime } from "./sound.js";

const $ = (sel, root = document) => root.querySelector(sel);
// Every element is wired through here. A missing element is skipped instead of
// throwing: a page that lands without its script, or a script that lands before
// its page, then costs one feature rather than the whole app. That is exactly
// how a half-landed deploy took the site down twice.
function on(target, event, fn, opts) {
  const node = typeof target === "string" ? $(target) : target;
  if (!node) return null;
  node.addEventListener(event, fn, opts);
  return node;
}

// Any stored image resolves through the adapter, whichever backend it lives on.
function imageEl(descriptor, cls) {
  const img = document.createElement("img");
  img.className = cls || "";
  img.loading = "lazy";
  img.decoding = "async";
  img.alt = "";
  storage.read(descriptor).then((src) => { if (src) img.src = src; }).catch(() => {});
  return img;
}

// Loaded only when it is needed: a browser that never turns notifications on
// never downloads the messaging SDK, and a missing push file costs the switch
// rather than the app.
let pushMod = null;
function pushModule() {
  if (!pushMod) pushMod = import("./push.js").catch(() => null);
  return pushMod;
}

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};
const SVG = (path, size = 13) =>
  `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;
const ICON = {
  heart: '<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l8.8 8.8 8.8-8.8a5.5 5.5 0 0 0 0-7.8z"/>',
  reply: '<path d="M9 17H7a4 4 0 0 1-4-4V7a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4v2"/><path d="M13 21l4-4-4-4"/><path d="M7 13h10"/>',
  source: '<path d="M9 18l6-6-6-6"/>',
  chat: '<path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 9 9 0 0 1-3.9-.9L3 21l1.9-4.6A8.4 8.4 0 0 1 12 3.1a8.4 8.4 0 0 1 9 8.4z"/>',
  people: '<path d="M17 20v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9.5" cy="7" r="3.5"/><path d="M22 20v-2a4 4 0 0 0-3-3.9"/>',
  bookmark: '<path d="M19 21l-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>',
  bookmarkFilled: '<path fill="currentColor" d="M19 21l-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>',
  poll: '<path d="M6 20V10"/><path d="M12 20V4"/><path d="M18 20v-7"/>',
  share: '<path d="M12 15V3"/><path d="M8 7l4-4 4 4"/><path d="M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/>'
};

const MIN_COMMENTS_FOR_SUMMARY = 3;
const MIN_PARTICIPANTS_FOR_SUMMARY = 2;

const state = {
  user: null, signedOut: false, screen: "feed", discussions: [],
  postId: null, post: null, comments: [], summary: null,
  generating: false, tab: "fusha", replyTo: null,
  highlight: new Set(), pendingLikes: new Set(), unsubs: [],
  users: {}, myFollowing: new Set(),
  profileUid: null, profileUser: null, profilePosts: [],
  profilePhoto: null, profileCover: null, followers: 0, following: 0,
  editPhoto: null, editCover: null, punsubs: [],
  notifications: [], unread: 0, notifUnsub: null, postLoaded: false, handles: null, handlesLoading: false,
  soundOn: true, seenNotifs: new Set(), notifBase: false, lastUnreadMsgs: null,
  chatMeta: null, chatMetaUnsub: null, readMarked: {},
  commentVoice: null, feedFilter: "all", session: null, sessionMood: "any", replyMsg: null, followUnsub: null, capsuleUnsub: null,
  postType: "discussion", postAudience: "everyone", communityType: "all", msgVoice: null,
  calmShown: new Set(), calmShowAll: false,
  searchIndex: { comments: {}, done: false, running: false }, searchTimer: null, searchBack: "feed",
  communities: [], communityId: null, community: null, communityPosts: [], communityMembers: [],
  communityUnsubs: [], postCommunity: null, editingCommunity: null, postBack: "feed",
  dms: [], dmUnsubs: [], chatOther: null, messages: [], msgUnsub: null,
  blocked: new Set(), blockedUnsub: null, reportTarget: null,
  suspended: null, suspUnsub: null, reports: [], modUnsub: null, isOwner: false,
  modFilter: "all", modDays: 0, modlog: [], modlogUnsub: null, rulesEdit: false,
  askAnswer: null, askBusy: false, askError: "", voice: null,
  bookmarks: new Set(), savedPosts: [], votes: [], voteUnsub: null,
  stories: [], rooms: [], roomId: null, room: null, roomMessages: [], roomUnsubs: [],
  prefs: {}, savedBack: "feed", daily: null, dailyAsked: false,
  sessionId: null, sessions: [], sessionTimer: null, mySessionUnsub: null, legalBack: "feed"
};

/* ------------------------------- helpers -------------------------------- */
const timeAgo = (ts) => {
  const ms = ts?.toMillis?.() ?? (typeof ts === "number" ? ts : 0);
  if (!ms) return "الآن";
  const mins = Math.round((Date.now() - ms) / 60000);
  if (mins < 1) return "الآن";
  if (mins < 60) return `قبل ${mins} دقيقة`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `قبل ${hrs} ساعة`;
  return `قبل ${Math.round(hrs / 24)} يوم`;
};

// No photos yet: initials on a colour derived from the user id, so the same
// person always gets the same colour on every device.
const AV_COLORS = ["#7c3aed", "#c026d3", "#9333ea", "#4f46e5", "#db2777", "#6d28d9", "#a21caf", "#5b21b6"];
function avatarFor(authorId, authorName, cls) {
  const known = state.users[authorId] || {};
  const gone = Boolean(authorId) && !state.users[authorId];
  const name = (authorName || known.displayName || "مستخدم").trim();
  const parts = name.split(/\s+/).filter(Boolean);
  const initials = parts[0]?.[0] || "؟";
  let h = 0;
  for (const ch of (authorId || name)) h = (h * 31 + ch.charCodeAt(0)) % 9973;
  const a = el("div", cls || "av", initials);
  const thumb = storage.thumbOf(known);
  if (thumb) {
    a.textContent = "";
    a.style.backgroundImage = `url("${thumb}")`;
    a.style.backgroundSize = "cover";
    a.style.backgroundPosition = "center";
  } else {
    a.style.background = AV_COLORS[h % AV_COLORS.length];
  }
  if (gone) a.classList.add("av-gone");
  if (authorId) {
    a.style.cursor = "pointer";
    a.addEventListener("click", (e) => { e.stopPropagation(); openProfile(authorId); });
  }
  return a;
}


/* -------------------------------- search -------------------------------- */
//
// Arabic is written more than one way. The same word can carry a different
// alef, a hamza, a ta marbuta or an alef maqsura, and most people type it with
// no diacritics at all. So both sides of every comparison are folded to one
// shape first, and only then compared. That is the whole trick: «مصطفى» and
// «مصطفي» become the same string, and so do «بحث» and «البحث».
//
// What it costs: nothing per keystroke. Discussions and people are already in
// memory from the live listeners the app keeps open. Comments are read once per
// discussion per session, on the first search, and then searched in memory.

function normAr(s) {
  return String(s || "")
    .replace(/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u08D3-\u08E1]/g, "") // diacritics
    .replace(/\u0640/g, "")                                   // tatweel ـ
    .replace(/[\u0622\u0623\u0625\u0671\u0672\u0673]/g, "\u0627") // آ أ إ ٱ -> ا
    .replace(/\u0629/g, "\u0647")                             // ة -> ه
    .replace(/[\u0649\u0626\u06CC\u06D2]/g, "\u064A")          // ى ئ -> ي
    .replace(/\u0624/g, "\u0648")                             // ؤ -> و
    .replace(/[\u0621\u0654\u0655]/g, "")                     // ء -> dropped
    .replace(/\u06A9/g, "\u0643")                             // ک -> ك
    .replace(/[\u200B-\u200F\u202A-\u202E\uFEFF]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function searchTokens(q) {
  return normAr(q).split(" ").filter((t) => t.length > 0);
}

// «ال» and «لل» are the article. Typing «بحث» must find «البحث», and typing
// «البحث» must find «بحث», so both forms of each token are tried.
function tokenForms(t) {
  const out = [t];
  if (t.length > 3 && t.startsWith("ال")) out.push(t.slice(2));
  if (t.length > 3 && t.startsWith("لل")) out.push(t.slice(2));
  if (t.length > 4 && t.startsWith("بال")) out.push(t.slice(3));
  if (t.length > 4 && t.startsWith("كال")) out.push(t.slice(3));
  return out;
}

function matchesQuery(hay, tokens) {
  if (!tokens.length) return false;
  const h = normAr(hay);
  return tokens.every((t) => tokenForms(t).some((f) => h.includes(f)));
}

function searchSnippet(text, len = 130) {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  return t.length > len ? t.slice(0, len).trim() + "…" : t;
}

// One read per discussion per session, never per keystroke.
async function ensureCommentIndex() {
  const idx = state.searchIndex;
  if (idx.done || idx.running) return;
  idx.running = true;
  for (const d of state.discussions.slice()) {
    if (idx.comments[d.id]) continue;
    try {
      const cs = await fetchCommentsOnce(d.id);
      idx.comments[d.id] = cs.map((c) => ({ id: c.id, text: c.body || "", authorName: c.authorName || "" }));
    } catch {
      idx.comments[d.id] = [];
    }
    if (state.screen === "search" && $("#search-input").value.trim()) renderSearch();
  }
  idx.done = true;
  idx.running = false;
  if (state.screen === "search") renderSearch();
}

function searchRow(onClick) {
  const row = document.createElement("button");
  row.type = "button";
  row.className = "search-row";
  row.addEventListener("click", onClick);
  return row;
}

function renderSearch() {
  const box = $("#search-results");
  const hint = $("#search-hint");
  if (!box) return;
  const q = $("#search-input").value.trim();
  box.innerHTML = "";
  if (!q) {
    hint.hidden = false;
    hint.textContent = "اكتب كلمة، وندوّرلك عليها في النقاشات والتعليقات والناس.";
    return;
  }
  const tokens = searchTokens(q);
  const posts = [];
  state.discussions.forEach((d) => {
    const inTitle = matchesQuery(d.title || "", tokens);
    const inBody = matchesQuery(d.body || "", tokens);
    let comment = null;
    (state.searchIndex.comments[d.id] || []).some((c) => {
      if (matchesQuery(c.text, tokens)) { comment = c; return true; }
      return false;
    });
    if (inTitle || inBody || comment) {
      posts.push({ d, fromComment: !inTitle && !inBody && !!comment, comment });
    }
  });
  const people = Object.entries(state.users).map(([id, u]) => ({ id, ...u }))
    .filter((u) => u && (matchesQuery(u.displayName || "", tokens) || matchesQuery(u.username || "", tokens)))
    .sort((a, b) => String(a.displayName || "").localeCompare(String(b.displayName || ""), "ar"));

  if (!posts.length && !people.length) {
    hint.hidden = true;
    const empty = el("div", "search-empty");
    empty.append(el("b", "", "مفيش نتيجة لـ «" + q + "»"));
    empty.append(document.createTextNode(
      state.searchIndex.done
        ? "جرّب كلمة تانية، أو كلمة أقل. إحنا بندوّر في العنوان والنص والتعليقات وأسماء الناس."
        : "لسه بندوّر في تعليقات النقاشات… جرّب تاني بعد لحظة."
    ));
    box.append(empty);
    return;
  }
  hint.hidden = true;

  if (posts.length) {
    box.append(el("div", "search-group", "النقاشات · " + posts.length));
    posts.forEach(({ d, fromComment, comment }) => {
      const row = searchRow(() => openPost(d.id));
      row.append(avatarFor(d.authorId, d.authorName, "sr-av"));
      const main = el("div", "sr-main");
      main.append(el("div", "sr-title", d.title || "(بدون عنوان)"));
      const sub = fromComment ? comment.text : (d.body || "");
      if (sub) main.append(el("div", "sr-sub", searchSnippet(sub)));
      if (fromComment) main.append(el("span", "sr-tag", "ظهر في تعليق"));
      main.append(el("div", "sr-sub", (d.authorName || "مستخدم") + " · " + (d.commentCount || 0) + " تعليق"));
      row.append(main);
      box.append(row);
    });
  }
  if (people.length) {
    box.append(el("div", "search-group", "الناس · " + people.length));
    people.forEach((u) => {
      const row = searchRow(() => openProfile(u.id));
      row.append(avatarFor(u.id, u.displayName, "sr-av"));
      const main = el("div", "sr-main");
      main.append(el("div", "sr-title", u.displayName || "مستخدم"));
      const bits = [];
      if (u.username) bits.push("@" + u.username);
      if (u.bio) bits.push(searchSnippet(u.bio, 60));
      main.append(el("div", "sr-sub", bits.join(" · ") || "من غير يوزرنيم"));
      row.append(main);
      box.append(row);
    });
  }
  if (!state.searchIndex.done) {
    box.append(el("div", "search-hint", "بندوّر كمان في تعليقات النقاشات…"));
  }
}

function openSearch(from) {
  state.searchBack = from && from !== "search" ? from : "feed";
  show("search");
  const input = $("#search-input");
  $("#search-clear").hidden = !input.value;
  renderSearch();
  setTimeout(() => input.focus(), 30);
  ensureCommentIndex();
}


/* ------------------------------ communities ------------------------------ */
//
// A community is a name, a description and a member list. Its discussions are
// ordinary posts carrying a communityId, so everything inside one, the summary,
// the comments, the replies, the likes and the notifications, is the same code
// as outside. Nothing here duplicates the discussion.

function openCommunities() {
  show("communities");
  renderCommunities();
}

function renderCommunities() {
  const list = $("#comm-list");
  if (!list) return;
  list.innerHTML = "";
  $("#comm-new").hidden = !state.user;
  if (!state.communities.length) {
    list.append(el("div", "empty", "مفيش مجتمعات لسه."));
    list.append(el("div", "empty", "المجتمع بيجمع نقاشات في موضوع واحد، زي «تطوير الواجهات». اعمل واحد وابعت اللينك."));
    return;
  }
  state.communities.forEach((c) => {
    const card = el("div", "comm-card");
    card.append(el("div", "comm-name", c.name || "مجتمع"));
    if (c.description) card.append(el("div", "comm-desc", c.description));
    const foot = el("div", "comm-foot");
    foot.append(el("span", "comm-pill", (c.memberCount || 0) + " عضو"));
    foot.append(el("span", null, "أسسه " + (c.ownerName || "مستخدم")));
    card.append(foot);
    card.addEventListener("click", () => openCommunity(c.id));
    list.append(card);
  });
}

function stopCommunityWatching() {
  state.communityUnsubs.forEach((u) => { try { u(); } catch {} });
  state.communityUnsubs = [];
}

function openCommunity(id) {
  stopCommunityWatching();
  state.communityId = id;
  state.community = null;
  state.communityPosts = [];
  state.communityMembers = [];
  show("community");
  renderCommunity();
  state.communityUnsubs.push(watchCommunity(id, (c) => { state.community = c; renderCommunity(); }));
  state.communityUnsubs.push(watchCommunityMembers(id, (m) => { state.communityMembers = m; renderCommunity(); }));
  state.communityUnsubs.push(watchCommunityPosts(id, (p) => { state.communityPosts = p; renderCommunity(); }));
}

function renderCommunity() {
  const c = state.community;
  if (!c) return;
  const isOwner = state.user && c.ownerId === state.user.uid;
  const isMember = state.communityMembers.some((m) => m.id === state.user?.uid);
  $("#c-name").textContent = c.name || "مجتمع";
  $("#c-desc").textContent = c.description || "";
  const meta = $("#c-meta");
  meta.innerHTML = "";
  meta.append(el("span", "comm-pill", (c.memberCount || 0) + " عضو"));
  meta.append(el("span", null, "أسسه " + (c.ownerName || "مستخدم")));

  const actions = $("#c-actions");
  actions.innerHTML = "";
  if (state.user) {
    const b = el("button", "btn" + (isMember ? " ghost" : ""), isMember ? "خروج من المجتمع" : "انضمام");
    b.type = "button";
    b.addEventListener("click", async () => {
      b.disabled = true;
      try {
        if (isMember) await leaveCommunity(c.id);
        else await joinCommunity(c.id);
      } catch (ex) {
        toast(ex?.message || "مش عارف أكمّل");
      } finally { b.disabled = false; }
    });
    actions.append(b);
  }
  if (isOwner) {
    const e = el("button", "btn ghost", "تعديل");
    e.type = "button";
    e.addEventListener("click", () => openCommunityModal(c));
    actions.append(e);
    const d = el("button", "btn ghost", "حذف المجتمع");
    d.type = "button";
    d.addEventListener("click", async () => {
      if (!(await askConfirm("تحذف المجتمع؟ النقاشات اللي جواه هتفضل موجودة في الفيد."))) return;
      d.disabled = true;
      try {
        await deleteCommunity(c.id);
        stopCommunityWatching();
        state.communityId = null; state.community = null;
        openCommunities();
      } catch (ex) {
        toast(ex?.message || "مش عارف أحذف");
      } finally { d.disabled = false; }
    });
    actions.append(d);
  }
  // Who am I inside this community, and what am I allowed to do here.
  const mods = c.mods || [];
  const myRole = isOwner ? "owner" : (state.user && mods.includes(state.user.uid) ? "mod" : "member");
  const canMod = Boolean(state.user) && (myRole === "owner" || myRole === "mod");

  const rulesBox = $("#c-rules");
  rulesBox.innerHTML = "";
  if (c.rules || canMod) {
    rulesBox.hidden = false;
    rulesBox.append(el("div", "h", "قواعد المجتمع"));
    if (state.rulesEdit && canMod) {
      const ta = el("textarea");
      ta.value = c.rules || "";
      ta.rows = 5;
      ta.maxLength = 1000;
      ta.setAttribute("aria-label", "قواعد المجتمع");
      ta.style.width = "100%";
      const save = el("button", "btn", "حفظ القواعد");
      save.type = "button";
      save.addEventListener("click", async () => {
        save.disabled = true;
        try { await saveCommunityMeta(c.id, { rules: ta.value }); state.rulesEdit = false; renderCommunity(); }
        catch (ex) { toast(ex?.message || "مش عارف أحفظ"); }
        finally { save.disabled = false; }
      });
      rulesBox.append(ta, save);
    } else {
      rulesBox.append(el("div", null, c.rules || "لسه مفيش قواعد مكتوبة."));
      if (canMod) {
        const e2 = el("button", "mini", "تعديل القواعد");
        e2.type = "button";
        e2.style.cssText = "background:none;border:0;color:var(--accent);font:inherit;font-size:12px;text-decoration:underline;cursor:pointer;padding:6px 0 0";
        e2.addEventListener("click", () => { state.rulesEdit = true; renderCommunity(); });
        rulesBox.append(e2);
      }
    }
  } else {
    rulesBox.hidden = true;
  }

  $("#c-post-new").hidden = !state.user;
  $("#c-members-count").textContent = state.communityMembers.length ? "· " + state.communityMembers.length : "";

  const mem = $("#c-members");
  mem.innerHTML = "";
  if (!state.communityMembers.length) mem.append(el("div", "profile-empty", "لسه محدش انضم."));
  state.communityMembers.forEach((m) => {
    const chip = el("div", "c-member");
    chip.append(avatarFor(m.id, m.displayName, "av"));
    chip.append(el("span", null, m.displayName || "مستخدم"));
    const r = m.id === c.ownerId ? "owner" : (mods.includes(m.id) ? "mod" : "member");
    if (r !== "member") chip.append(el("span", "role", r === "owner" ? "صاحب المجتمع" : "مشرف"));
    // The owner can hand out and take back the mod role; a mod can only remove
    // plain members. Nobody can act on the owner.
    if (state.user && m.id !== state.user.uid && m.id !== c.ownerId) {
      if (myRole === "owner") {
        const t = el("button", "mini", r === "mod" ? "شيل الإشراف" : "خلّيه مشرف");
        t.type = "button";
        t.setAttribute("aria-label", (r === "mod" ? "إلغاء إشراف " : "ترقية ") + (m.displayName || ""));
        t.addEventListener("click", async () => {
          t.disabled = true;
          try { await setMemberRole(c.id, m.id, r === "mod" ? "member" : "mod"); }
          catch (ex) { toast(ex?.message || "مش عارف أغيّر الدور"); }
          finally { t.disabled = false; }
        });
        chip.append(t);
      }
      if (canMod && (myRole === "owner" || r === "member")) {
        const x = el("button", "mini", "إزالة");
        x.type = "button";
        x.setAttribute("aria-label", "إزالة " + (m.displayName || "") + " من المجتمع");
        x.addEventListener("click", async () => {
          if (!(await askConfirm("تشيل " + (m.displayName || "العضو") + " من المجتمع؟"))) return;
          x.disabled = true;
          try { await removeMember(c.id, m.id); }
          catch (ex) { toast(ex?.message || "مش عارف أشيله"); }
          finally { x.disabled = false; }
        });
        chip.append(x);
      }
    }
    mem.append(chip);
  });

  const box = $("#c-posts");
  box.innerHTML = "";
  if (!state.communityPosts.length) {
    box.append(el("div", "empty", "لسه مفيش نقاش في المجتمع ده."));
  } else {
    const ct = state.communityType || "all";
    document.querySelectorAll("#c-type-filters .ff-chip").forEach((b) => b.classList.toggle("on", b.dataset.ct === ct));
    const inType = state.communityPosts.filter((d) => ct === "all" || (d.postType || "discussion") === ct);
    if (!inType.length) box.append(el("div", "empty", "مفيش حاجة من النوع ده في المجتمع لسه."));
    const pinned = inType.find((d) => d.id === c.pinnedPostId);
    const ordered = pinned ? [pinned, ...inType.filter((d) => d.id !== pinned.id)] : inType;
    ordered.forEach((d) => {
      const card = el("div", "post-card");
      card.setAttribute("role", "button");
      card.tabIndex = 0;
      const who = el("div", "author-row");
      who.append(avatarFor(d.authorId, d.authorName));
      who.append(el("span", "author-name", d.authorName || "مستخدم"));
      card.append(who);
      card.append(el("div", "post-title", d.title));
      if (d.body) card.append(el("div", "post-preview", d.body));
      if (d.id === c.pinnedPostId) card.append(el("span", "pin-chip", "مثبّت"));
      const meta2 = el("div", "post-meta");
      meta2.append(el("span", null, `${d.commentCount || 0} تعليق`));
      meta2.append(el("span", null, "·"));
      meta2.append(el("span", null, timeAgo(d.lastActivityAt)));
      if (canMod) {
        const pin = el("button", "mini", d.id === c.pinnedPostId ? "شيل التثبيت" : "ثبّت");
        pin.type = "button";
        pin.style.cssText = "background:none;border:0;color:var(--accent);font:inherit;font-size:11.5px;text-decoration:underline;cursor:pointer";
        pin.setAttribute("aria-label", (d.id === c.pinnedPostId ? "إلغاء تثبيت " : "تثبيت ") + (d.title || ""));
        pin.addEventListener("click", async (e) => {
          e.stopPropagation();
          pin.disabled = true;
          try { await saveCommunityMeta(c.id, { pinnedPostId: d.id === c.pinnedPostId ? null : d.id }); }
          catch (ex) { toast(ex?.message || "مش عارف أثبّت"); }
          finally { pin.disabled = false; }
        });
        meta2.append(pin);
      }
      card.append(meta2);
      card.addEventListener("click", () => openPost(d.id));
      box.append(card);
    });
  }
}

function openCommunityModal(c) {
  state.editingCommunity = c || null;
  $("#comm-modal-title").textContent = c ? "تعديل المجتمع" : "مجتمع جديد";
  $("#comm-name").value = c ? (c.name || "") : "";
  $("#comm-desc").value = c ? (c.description || "") : "";
  $("#comm-error").textContent = "";
  $("#comm-modal").hidden = false;
  $("#comm-name").focus();
}

on("#nav-communities", "click", () => openCommunities());
on("#comm-back", "click", () => show("feed"));
on("#c-back", "click", () => { stopCommunityWatching(); state.communityId = null; openCommunities(); });
on("#comm-new", "click", () => openCommunityModal(null));
on("#comm-cancel", "click", () => { $("#comm-modal").hidden = true; });
on("#c-post-new", "click", () => openComposer(state.communityId));
on("#comm-save", "click", async () => {
  const name = $("#comm-name").value.trim();
  const description = $("#comm-desc").value.trim();
  const err = $("#comm-error");
  err.textContent = "";
  if (name.length < 2) { err.textContent = "الاسم لازم يكون حرفين على الأقل."; return; }
  if (name.length > 60) { err.textContent = "الاسم طويل أوي."; return; }
  if (description.length > 300) { err.textContent = "الوصف أطول من ٣٠٠ حرف."; return; }
  const btn = $("#comm-save");
  btn.disabled = true;
  try {
    if (state.editingCommunity) {
      await editCommunity(state.editingCommunity.id, { name, description });
      $("#comm-modal").hidden = true;
    } else {
      const id = await createCommunity({ name, description });
      $("#comm-modal").hidden = true;
      openCommunity(id);
      return;
    }
  } catch (ex) {
    err.textContent = ex?.message || "مش عارف أحفظ";
  } finally { btn.disabled = false; }
});


/* ------------------------------- messages ------------------------------- */
//
// Nothing listens in the background. The conversation list listens while the
// messages screen is open, a thread listens while it is open, and both stop the
// moment they close. Sending is two writes: the message, and the chat summary
// that the list reads instead of reading every thread.

function stopDmWatching() {
  state.dmUnsubs.forEach((u) => { try { u(); } catch {} });
  state.dmUnsubs = [];
}
function stopChatWatching() {
  if (state.replyMsg) { state.replyMsg = null; const c = $("#msg-reply-chip"); if (c) c.hidden = true; }
  if (state.msgUnsub) { try { state.msgUnsub(); } catch {} state.msgUnsub = null; }
  if (state.chatMetaUnsub) { try { state.chatMetaUnsub(); } catch {} state.chatMetaUnsub = null; }
  state.chatMeta = null;
}

function otherName(uid) {
  const u = state.users[uid];
  return (u && u.displayName) || "مستخدم";
}

// The private-message watcher runs for the whole signed-in session, not only
// while the messages screen is open: a message that arrives while someone is
// reading a discussion is exactly the one worth a chime.
function startDmWatcher() {
  if (!state.user) return;
  state.unsubs.push(watchChats(state.user.uid, (rows) => {
    const total = rows.reduce((n, c) => n + ((c.unread && c.unread[state.user?.uid]) || 0), 0);
    // A message that arrives while the page is open is worth one sound; the
    // same message still unread after a reload is not, which is why the count
    // is compared rather than the presence of unread chats.
    if (state.lastUnreadMsgs !== null && total > state.lastUnreadMsgs
        && document.visibilityState === "visible") playChime();
    state.lastUnreadMsgs = total;
    state.dms = rows;
    if (state.screen === "dms") renderDms();
  }));
}

function openDms() {
  stopDmWatching();
  show("dms");
  renderDms();
  if (!state.user) return;
  startDmWatcher();
  if (!state.blockedUnsub) {
    state.blockedUnsub = watchBlocked(state.user.uid, (set) => { state.blocked = set; });
  }
}

function renderDms() {
  const list = $("#dm-list");
  if (!list) return;
  list.innerHTML = "";
  const unread = state.dms.reduce((n, c) => n + ((c.unread && c.unread[state.user?.uid]) || 0), 0);
  const badge = $("#nav-dms-badge");
  if (badge) { badge.hidden = !unread; badge.textContent = unread || ""; }
  if (!state.dms.length) {
    list.append(el("div", "empty", "لسه مفيش رسائل. ابدأ محادثة."));
    return;
  }
  state.dms.forEach((c) => {
    const other = (c.members || []).find((m) => m !== state.user?.uid) || "";
    const row = document.createElement("button");
    row.type = "button";
    row.className = "dm-row";
    row.append(avatarFor(other, (c.names && c.names[other]) || otherName(other), "sr-av"));
    const main = el("div", "dm-main");
    main.append(el("div", "dm-name", (c.names && c.names[other]) || otherName(other)));
    main.append(el("div", "dm-last", (c.lastSender === state.user?.uid ? "أنت: " : "") + (c.lastText || "")));
    row.append(main);
    const n = (c.unread && c.unread[state.user?.uid]) || 0;
    if (n) row.append(el("div", "dm-unread", String(n)));
    row.addEventListener("click", () => openChat(other));
    list.append(row);
  });
}

function openChat(otherUid) {
  if (!state.user || !otherUid) return;
  chatNotice("");
  stopChatWatching();
  state.chatOther = otherUid;
  state.messages = [];
  const cid = chatIdFor(state.user.uid, otherUid);
  state.chatId = cid;
  state.chatMetaUnsub = watchChat(cid, (meta) => {
    state.chatMeta = meta;
    if (state.screen === "chat" && state.chatId === cid) renderChat();
  });
  markChatReadTo(cid, state.user.uid);
  show("chat");
  $("#chat-who").textContent = otherName(otherUid);
  renderChat();
  state.msgUnsub = watchMessages(cid, (rows) => {
    state.messages = rows;
    renderChat();
    markChatRead(cid, state.user.uid).catch(() => {});
  });
}

function renderChat() {
  const box = $("#msg-list");
  if (!box) return;
  // Looking at the conversation is what marks it read. If the page is hidden the
  // position does not move, so a chat left open in a background tab does not
  // claim anything was seen.
  if (state.chatId && state.user && document.visibilityState === "visible") {
    const mine = state.user.uid;
    const stamp = state.chatMeta && state.chatMeta.readAt ? state.chatMeta.readAt[mine] : null;
    const myMs = stamp && typeof stamp.toMillis === "function" ? stamp.toMillis() : 0;
    const newest = state.messages.reduce((t, m) => {
      const ms = m.createdAt && typeof m.createdAt.toMillis === "function" ? m.createdAt.toMillis() : 0;
      return ms > t ? ms : t;
    }, 0);
    // Only when there is something newer than what I already read, and only
    // once per message: the write itself re-renders this screen, so a guard that
    // waits for the server's answer would write again on every snapshot. The
    // local mark is set before the write, not after it.
    const marked = state.readMarked[state.chatId] || 0;
    if (newest > myMs && newest > marked) {
      state.readMarked[state.chatId] = newest;
      markChatReadTo(state.chatId, mine);
    }
  }
  box.innerHTML = "";
  if (!state.messages.length) {
    box.append(el("div", "empty", "لسه مفيش رسائل في المحادثة دي. اكتب أول واحدة."));
  }
  state.messages
    .filter((m) => !(m.deletedFor || []).includes(state.user?.uid))
    .forEach((m) => {
      const mine = m.senderId === state.user?.uid;
      const b = el("div", "msg" + (mine ? " me" : ""));
      if (m.image) {
        const img = imageEl(m.image, "msg-img");
        img.addEventListener("click", () => storage.read(m.image).then((src) => { if (src) window.open(src, "_blank"); }));
        b.append(img);
      }
      if (m.replyTo) {
        const q = el("div", "msg-quote");
        q.append(el("div", "mq-who", "رد على " + (m.replyTo.from || "رسالة")));
        q.append(el("div", "mq-text", m.replyTo.preview || ""));
        const orig = state.messages.find((x) => x.id === m.replyTo.id);
        const gone = !orig || (orig.deletedFor || []).includes(state.user?.uid);
        if (gone) q.append(el("div", "mq-gone", "الرسالة الأصلية اتمسحت"));
        b.append(q);
      }
      if (m.text && !isVoiceMsg(m.text)) b.append(document.createTextNode(m.text));
      if (m.voice && m.voice.url) {
        const au = el("audio", "msg-voice");
        au.controls = true;
        au.preload = "metadata";
        au.src = m.voice.url;
        b.append(au);
        b.append(el("div", "msg-len", "رسالة صوتية · " + (m.voice.secs || 0) + " ثانية"));
      }
      const timeRow = el("div", "msg-time", timeAgo(m.createdAt));
      if (mine) {
        // One mark means sent. Two mean the other person had this chat open and
        // this message on screen: the stamp is theirs, written when they
        // looked, and compared with when the message was written.
        const otherUid = state.chatOther;
        const readAt = state.chatMeta && state.chatMeta.readAt ? state.chatMeta.readAt[otherUid] : null;
        const readMs = readAt && typeof readAt.toMillis === "function" ? readAt.toMillis() : 0;
        const sentMs = m.createdAt && typeof m.createdAt.toMillis === "function" ? m.createdAt.toMillis() : 0;
        const seen = readMs && sentMs && readMs >= sentMs;
        const tick = el("span", "msg-tick" + (seen ? " seen" : ""), seen ? "✓✓" : "✓");
        tick.setAttribute("aria-label", seen ? "اتقريت" : "اتبعتت");
        timeRow.prepend(tick);
      }
      b.append(timeRow);
      // Answering one message: a tap on the message, and a swipe to the right for
      // a thumb. The swipe gives up as soon as the finger moves vertically, so it
      // can never take over a scroll.
      b.addEventListener("click", (e) => {
        if (e.target.closest("button, audio, a")) return;
        setMsgReply(m);
      });
      let sx = 0, sy = 0, tracking = false;
      b.addEventListener("touchstart", (e) => {
        const t = e.touches && e.touches[0];
        if (!t) return;
        sx = t.clientX; sy = t.clientY; tracking = true;
      }, { passive: true });
      b.addEventListener("touchmove", (e) => {
        if (!tracking) return;
        const t = e.touches && e.touches[0];
        if (!t) return;
        const dx = t.clientX - sx, dy = t.clientY - sy;
        if (Math.abs(dy) > 12 && Math.abs(dy) >= Math.abs(dx)) { tracking = false; return; }
        if (dx > 60 && Math.abs(dy) < 25) { tracking = false; setMsgReply(m); }
      }, { passive: true });
      b.addEventListener("touchend", () => { tracking = false; }, { passive: true });
      const del = el("button", "msg-del", "مسح من عندي");
      del.type = "button";
      del.addEventListener("click", async () => {
        try { await deleteMessageForMe(state.chatId, m.id, state.user.uid); }
        catch (ex) { toast(ex?.message || "مش عارف أمسح"); }
      });
      b.append(del);
      box.append(b);
    });
  const blocked = state.blocked.has(state.chatOther);
  const note = $("#chat-note");
  const suspended = Boolean(state.suspended);
  note.hidden = !(blocked || suspended);
  note.textContent = blocked
    ? "أنت حاظر الشخص ده. مش هتقدر تبعتله رسايل، وهو مش هيعرف."
    : (suspended ? "حسابك موقوف، فمش قادر تبعت رسائل دلوقتي." : "");
  $("#msg-input").disabled = blocked || suspended;
  $("#msg-submit").disabled = blocked || suspended;
  $("#chat-block").textContent = blocked ? "إلغاء الحظر" : "حظر";
  const scroller = document.scrollingElement || document.documentElement;
  window.scrollTo(0, document.body.scrollHeight);
}

function openDmPicker() {
  chatNotice("");
  $("#dm-search").value = "";
  renderDmPeople("");
  $("#dm-new-modal").hidden = false;
  $("#dm-search").focus();
}

function renderDmPeople(q) {
  const box = $("#dm-people");
  box.innerHTML = "";
  const tokens = q.trim() ? searchTokens(q) : [];
  const people = Object.entries(state.users).map(([id, u]) => ({ id, ...u }))
    .filter((u) => u && u.id !== state.user?.uid)
    .filter((u) => !tokens.length || matchesQuery(u.displayName || "", tokens) || matchesQuery(u.username || "", tokens))
    .slice(0, 40);
  if (!people.length) {
    box.append(el("div", "empty", "مفيش حد بالاسم ده."));
    return;
  }
  people.forEach((u) => {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "dm-row";
    row.append(avatarFor(u.id, u.displayName, "sr-av"));
    const main = el("div", "dm-main");
    main.append(el("div", "dm-name", u.displayName || "مستخدم"));
    if (u.username) main.append(el("div", "dm-last", "@" + u.username));
    row.append(main);
    row.addEventListener("click", () => {
      $("#dm-new-modal").hidden = true;
      openChat(u.id);
    });
    box.append(row);
  });
}

on("#nav-dms", "click", () => openDms());
on("#dms-back", "click", () => { stopDmWatching(); show("feed"); });
on("#dm-new", "click", () => openDmPicker());
on("#dm-new-cancel", "click", () => { $("#dm-new-modal").hidden = true; });
on("#dm-search", "input", (e) => renderDmPeople(e.target.value));
on("#chat-back", "click", () => {
  stopChatWatching();
  state.chatOther = null;
  openDms();
});
on("#msg-image", "change", async (e) => {
  const file = e.target.files?.[0];
  const box = $("#msg-preview");
  state.msgImage = null;
  box.hidden = true; box.innerHTML = "";
  if (!file) return;
  try {
    const res = await storage.preview(file, "chat");
    if (!res.dataUrl || res.bytes > storage.LIMITS.chat.maxBytes) {
      toast(`الصورة كبيرة أوي. الحد ${storage.LIMITS.chat.label}.`);
      return;
    }
    const img = document.createElement("img");
    img.src = res.dataUrl;
    box.append(img); box.hidden = false;
    state.msgImage = file;
  } catch {
    toast("مش عارف أقرا الصورة دي.");
  }
});

/* ------------------ a voice note in a private message -------------------- */
// The same recorder and the same preset as everywhere else. The message still
// carries words (a marker) because the rules demand them, so the read receipt,
// the chat list and the notification all behave as they do for typed text.
let mvRecorder = null, mvChunks = [], mvStream = null, mvTimer = null, mvSecs = 0;

function mvStatus(text, show = true) {
  const box = $("#msg-voice-status");
  if (!box) return;
  box.hidden = !show;
  box.textContent = text || "";
}

function mvReset() {
  if (mvTimer) { clearInterval(mvTimer); mvTimer = null; }
  if (mvStream) { try { mvStream.getTracks().forEach((t) => t.stop()); } catch {} mvStream = null; }
  mvRecorder = null;
  mvChunks = [];
  const b = $("#msg-voice");
  if (b) { b.classList.remove("rec"); b.setAttribute("aria-pressed", "false"); b.textContent = "🎙️"; }
}

async function mvStart() {
  if (!navigator.mediaDevices || !window.MediaRecorder) { mvStatus("الجهاز أو المتصفح ده مش بيسجّل صوت."); return; }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  mvStream = stream;
  mvChunks = [];
  mvSecs = 0;
  mvRecorder = new MediaRecorder(stream, { mimeType: MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" : "" });
  mvRecorder.ondataavailable = (e) => { if (e.data && e.data.size) mvChunks.push(e.data); };
  mvRecorder.onstop = async () => {
    const blob = new Blob(mvChunks, { type: mvRecorder?.mimeType || "audio/webm" });
    const secs = mvSecs;
    const tooLong = secs > 60;
    mvReset();
    if (tooLong) { mvStatus("التسجيل كان " + secs + " ثانية، والحد دقيقة. اتمسح، سجّل تاني."); return; }
    mvStatus("بنرفع التسجيل…");
    try {
      const out = await storage.putVoice(state.user.uid, blob, secs);
      state.msgVoice = out;
      mvStatus("التسجيل جاهز: " + secs + " ثانية. اضغط إرسال.");
    } catch (ex) {
      state.msgVoice = null;
      mvStatus(ex?.message || "الرفع مامشيش.");
    }
  };
  mvRecorder.start();
  const b = $("#msg-voice");
  if (b) { b.classList.add("rec"); b.setAttribute("aria-pressed", "true"); b.textContent = "■"; }
  mvStatus("بنسجّل… ٠ ثانية من ٦٠");
  mvTimer = setInterval(() => {
    mvSecs += 1;
    mvStatus("بنسجّل… " + mvSecs + " ثانية من ٦٠");
    if (mvSecs >= 60 && mvRecorder && mvRecorder.state === "recording") mvRecorder.stop();
  }, 1000);
}

on("#msg-voice", "click", async () => {
  if (!state.user) { show("auth"); return; }
  if (mvRecorder && mvRecorder.state === "recording") { mvRecorder.stop(); return; }
  try { await mvStart(); }
  catch (ex) { mvReset(); mvStatus("مفيش إذن للتسجيل من المتصفح."); }
});

/* ------------------- answering one message in a chat -------------------- */
// A reply stores the id of the message it answers and a short copy of it, so the
// quote still reads if that message is deleted later. When the original is gone
// from this person's view, the quote says so instead of showing nothing.
function msgPreview(m) {
  if (!m) return "";
  if (m.voice && m.voice.url) return "🎙️ رسالة صوتية · " + (m.voice.secs || 0) + " ثانية";
  if (m.image) return "📷 صورة";
  return String(m.text || "").slice(0, 90);
}

function setMsgReply(m) {
  if (!m) return;
  const mine = m.senderId === state.user?.uid;
  state.replyMsg = {
    id: m.id,
    preview: msgPreview(m),
    from: mine ? "رسالتك" : otherName(state.chatOther)
  };
  const chip = $("#msg-reply-chip");
  const txt = $("#msg-reply-text");
  if (txt) txt.textContent = "بترد على " + state.replyMsg.from + ": " + state.replyMsg.preview.slice(0, 50);
  if (chip) chip.hidden = false;
  const input = $("#msg-input");
  if (input) input.focus();
}

function clearMsgReply() {
  state.replyMsg = null;
  const chip = $("#msg-reply-chip");
  if (chip) chip.hidden = true;
}

on("#msg-reply-cancel", "click", () => clearMsgReply());

on("#msg-form", "submit", async (e) => {
  e.preventDefault();
  const input = $("#msg-input");
  const text = input.value.trim();
  if ((!text && !state.msgImage && !state.msgVoice) || !state.chatId || !state.chatOther) return;
  input.value = "";
  $("#msg-submit").disabled = true;
  const pickedVoice = state.msgVoice;
  const pickedReply = state.replyMsg;
  state.msgVoice = null;
  mvStatus("", false);
  const picked = state.msgImage;
  state.msgImage = null;
  $("#msg-preview").hidden = true;
  $("#msg-preview").innerHTML = "";
  $("#msg-image").value = "";
  try {
    const image = picked ? await storage.put(state.user.uid, "chat", picked) : null;
    await sendMessage(state.chatId, state.chatOther, text, {
      [state.user.uid]: state.user.displayName || "مستخدم",
      [state.chatOther]: otherName(state.chatOther)
    }, image, pickedVoice, pickedReply);
    clearMsgReply();
    chatNotice("");
  } catch (ex) {
    input.value = text;
    if (pickedVoice) { state.msgVoice = pickedVoice; mvStatus("التسجيل لسه جاهز. جرّب الإرسال تاني."); }
    if (pickedReply) { state.replyMsg = pickedReply; const c = $("#msg-reply-chip"); if (c) c.hidden = false; }
    // "Missing or insufficient permissions" is what the server says for a
    // blocked pair, and it is also what it says when something else is wrong.
    // Either way the person is told only that this message did not go through
    // to this person: the app never says who blocked whom.
    const denied = ex?.code === "permission-denied" || ex?.message === "Missing or insufficient permissions.";
    if (ex?.code === "app/message-too-fast") {
      chatNotice("استنى لحظة قبل ما تبعت رسالة تانية.");
    } else if (denied && state.suspended) {
      // The person can see their own suspension, so this says it plainly. When
      // the other side is the suspended one, the app says only that the message
      // did not go through: who is suspended is not the sender's business.
      chatNotice("حسابك موقوف، فمش قادر تبعت رسائل دلوقتي.");
    } else {
      chatNotice(denied
        ? `مش قادر تبعت لـ${otherName(state.chatOther)} دلوقتي، والرسالة مامشيتش.`
        : `الرسالة مامشيتش. ${ex?.message && !/permission/i.test(ex.message) ? ex.message : "جرّب تاني بعد شوية."}`);
    }
  } finally {
    $("#msg-submit").disabled = state.blocked.has(state.chatOther);
  }
});
on("#chat-block", "click", async () => {
  const target = state.chatOther;
  if (!target || !state.user) return;
  const blocked = state.blocked.has(target);
  try {
    if (blocked) await unblockUser(state.user.uid, target);
    else await blockUser(state.user.uid, target);
    state.blocked = new Set(state.blocked);
    if (blocked) state.blocked.delete(target); else state.blocked.add(target);
    renderChat();
  } catch (ex) {
    toast(ex?.message || "مش عارف أغيّر الحظر");
  }
});

/* -------------------------------- reports -------------------------------- */
function openReport(target) {
  if (!state.user) { show("auth"); return; }
  state.reportTarget = target;
  $("#report-what").textContent = target.label || "";
  $("#report-reason").value = "";
  $("#report-error").textContent = "";
  $("#report-modal").hidden = false;
  $("#report-reason").focus();
}
on("#chat-report", "click", () => openReport({
  targetType: "message", targetId: state.chatId, targetOwnerId: state.chatOther,
  label: "إبلاغ عن المحادثة مع " + otherName(state.chatOther)
}));
on("#report-cancel", "click", () => { $("#report-modal").hidden = true; });
on("#report-send", "click", async () => {
  const reason = $("#report-reason").value.trim();
  const err = $("#report-error");
  if (reason.length < 3) { err.textContent = "اكتب سبب الإبلاغ."; return; }
  const btn = $("#report-send");
  btn.disabled = true;
  try {
    await fileReport({ ...state.reportTarget, reason });
    $("#report-modal").hidden = true;
    toast("وصلنا الإبلاغ. شكراً.");
  } catch (ex) {
    err.textContent = ex?.message || "مش عارف أبعت الإبلاغ";
  } finally { btn.disabled = false; }
});


/* ------------------------------- moderation ------------------------------ */
//
// The queue is one place, and the rules make it readable by the site owner
// alone: everyone else asking for it is refused by the database, not by a
// hidden button. The actions here are owner-only for the same reason.

const OWNER_EMAIL = "mohamedahmed90016@gmail.com";

function checkOwner() {
  state.isOwner = Boolean(state.user && state.user.email === OWNER_EMAIL);
  if (state.modlogUnsub) { try { state.modlogUnsub(); } catch {} state.modlogUnsub = null; }
  // The log is the owner's, so only the owner listens to it. Anyone else asking
  // would just be refused by the rules and log an error.
  if (state.isOwner) {
    state.modlogUnsub = watchModlog((rows) => { state.modlog = rows; renderModlog(); });
  } else {
    state.modlog = [];
  }
  const pill = $("#more-mod");
  if (pill) pill.hidden = !state.isOwner;
}

function openModeration() {
  if (!state.isOwner) {
    // Not the site owner: say so plainly rather than showing an empty screen.
    show("moderation");
    const list = $("#mod-list");
    if (list) {
      list.innerHTML = "";
      const box = el("div", "search-empty");
      box.append(el("b", null, "الشاشة دي لصاحب الموقع بس"));
      box.append(document.createTextNode("الإبلاغات بتوصل لحساب صاحب الموقع، ومحدش غير بيشوفها."));
      list.append(box);
    }
    return;
  }
  show("moderation");
  renderModeration();
  if (!state.modUnsub) {
    state.modUnsub = watchReports((rows) => { state.reports = rows; renderModeration(); });
  }
}

function reportTargetText(r) {
  if (r.targetType === "post") return "نقاش";
  if (r.targetType === "comment") return "تعليق";
  if (r.targetType === "message") return "محادثة";
  if (r.targetType === "profile") return "حساب";
  if (r.targetType === "appeal") return "استئناف";
  return r.targetType || "";
}

function renderModeration() {
  const list = $("#mod-list");
  if (!list) return;
  list.innerHTML = "";
  if (!state.reports.length) {
    list.append(el("div", "empty", "مفيش إبلاغات مفتوحة."));
    return;
  }
  const rows = state.reports.filter((r) => state.modFilter === "all" || r.targetType === state.modFilter);
  if (!rows.length) {
    list.append(el("div", "empty", "مفيش إبلاغات في الفلتر ده."));
    renderModlog();
    return;
  }
  rows.forEach((r) => {
    const card = el("div", "mod-card");
    const top = el("div", "mod-top");
    top.append(el("span", null, reportTargetText(r)));
    top.append(el("span", null, timeAgo(r.createdAt)));
    card.append(top);
    card.append(el("div", "mod-what", "من " + (r.reporterName || "مستخدم")));
    card.append(el("div", "mod-reason", r.reason || ""));
    const acts = el("div", "mod-actions");
    const postId = (r.targetType === "comment") ? String(r.targetId || "").split("/")[0] : r.targetId;
    const commentId = (r.targetType === "comment") ? String(r.targetId || "").split("/")[1] : null;

    const mk = (label, cls, fn) => {
      const b = el("button", cls, label);
      b.type = "button";
      b.addEventListener("click", async () => {
        b.disabled = true;
        try { await fn(); await resolveReport(r.id, "closed"); }
        catch (ex) { toast(ex?.message || "مش عارف أنفّذ"); }
        finally { b.disabled = false; }
      });
      return b;
    };
    if (r.targetType === "post" || r.targetType === "comment") {
      acts.append(mk("إخفاء المحتوى", "", () => hideContent({ postId, commentId })));
      acts.append(mk("حذف المحتوى", "danger", () => removeContent({ postId, commentId })));
    }
    if (r.targetOwnerId) {
      acts.append(mk("إيقاف الحساب", "danger", () => suspendWithDuration(r.targetOwnerId, r.reason)));
    }
    acts.append(mk("تجاهل", "", async () => {}));
    card.append(acts);
    list.append(card);
  });
  renderModlog();
}

/* moderation is opened from the المزيد sheet now */
on("#mod-back", "click", () => show("feed"));

// A suspended account sees why, and can ask for a review from the same banner.
function renderSuspension() {
  const box = $("#susp-banner");
  if (!box) return;
  const s = state.suspended;
  box.hidden = !s;
  if (!s) return;
  box.innerHTML = "";
  box.append(el("b", null, "حسابك موقوف عن النشر"));
  box.append(document.createTextNode(s.reason ? "السبب: " + s.reason : "من غير سبب مكتوب."));
  const ap = el("button", "report-link", "اعمل استئناف");
  ap.type = "button";
  ap.addEventListener("click", () => openReport({
    targetType: "appeal", targetId: state.user.uid, targetOwnerId: state.user.uid,
    label: "استئناف على إيقاف الحساب"
  }));
  box.append(ap);
}


/* ------------------------------ ask about it ------------------------------ */
function renderAsk() {
  const box = $("#ask-panel");
  if (!box) return;
  box.innerHTML = "";
  if (state.askBusy) {
    box.append(el("div", "ask-busy", "بيدوّر في تعليقات النقاش…"));
    return;
  }
  if (state.askError) {
    box.append(el("div", "ask-error", state.askError));
    return;
  }
  const a = state.askAnswer;
  if (!a) return;
  const card = el("div", "ask-answer" + (a.found ? "" : " miss"));
  card.append(document.createTextNode(a.text));
  if (a.found && a.commentIds.length) {
    const row = el("div");
    const b = el("button", "ask-cite");
    b.type = "button";
    b.innerHTML = SVG(ICON.source, 11) + `<span>${a.commentIds.length} تعليق استندت عليهم</span>`;
    b.addEventListener("click", () => openSources(a.commentIds));
    row.append(b);
    card.append(row);
  }
  box.append(card);
}

on("#ask-form", "submit", async (e) => {
  e.preventDefault();
  const input = $("#ask-input");
  const q = input.value.trim();
  if (!q) return;
  if (state.signedOut || !state.user) { show("auth"); return; }
  if (!aiEnabled) { state.askError = "الذكاء الاصطناعي مش متاح دلوقتي."; renderAsk(); return; }
  if (state.askBusy) return;
  state.askBusy = true; state.askError = ""; state.askAnswer = null;
  renderAsk();
  const btn = $("#ask-submit");
  btn.disabled = true;
  try {
    const answer = await askDiscussion({
      title: state.post?.title || "",
      body: state.post?.body || "",
      comments: state.comments,
      question: q
    });
    state.askAnswer = answer;
  } catch (ex) {
    state.askError = ex?.message || "مش عارف أجاوب دلوقتي. جرّب تاني.";
  } finally {
    state.askBusy = false;
    btn.disabled = false;
    renderAsk();
  }
});

// Every failure the person can cause lands in the page, never in a browser
// dialog: a dialog shows the site's URL, cannot be styled, and in the Android
// app it is a system box with a stray quote in it.
let toastTimer = null;
function toast(message, ms = 5000) {
  const box = $("#app-toast");
  const text = String(message || "").trim();
  if (!box || !text) return;
  box.textContent = text;
  box.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.hidden = true; }, ms);
}

// A message that could not be sent is said inside the conversation, where the
// person is looking, and it stays until the next attempt.
function chatNotice(message) {
  // Its own element, not the block note: the block note is rewritten every time
  // the conversation re-renders, which would wipe a failure the person is
  // still reading.
  const note = $("#chat-error");
  const text = String(message || "").trim();
  if (!note) { toast(text); return; }
  note.textContent = text;
  note.hidden = !text;
}

// A yes/no question in the app's own styling. The browser's confirm() box shows
// the site's address, cannot be styled, and in the Android app it appears as a
// system dialog over the page, which is the same thing that made a refused
// message look broken.
function askConfirm(message) {
  return new Promise((resolve) => {
    const modal = $("#confirm-modal");
    const text = $("#confirm-text");
    // If the panel is not on the page, the answer is no and the person is told
    // why. There is no browser dialog to fall back to: the whole point of this
    // helper is that the app never raises one.
    if (!modal || !text) {
      toast("مش عارف أفتح التأكيد دلوقتي، فالعملية مامشيتش. جرّب تحدّث الصفحة.");
      resolve(false);
      return;
    }
    text.textContent = message;
    modal.hidden = false;
    const done = (answer) => {
      modal.hidden = true;
      $("#confirm-yes").removeEventListener("click", yes);
      $("#confirm-no").removeEventListener("click", no);
      document.removeEventListener("keydown", onKey);
      resolve(answer);
    };
    const yes = () => done(true);
    const no = () => done(false);
    const onKey = (e) => { if (e.key === "Escape") done(false); };
    $("#confirm-yes").addEventListener("click", yes);
    $("#confirm-no").addEventListener("click", no);
    document.addEventListener("keydown", onKey);
    $("#confirm-no").focus();
  });
}

function show(screen) {
  // A song on someone's picture stops the moment you leave the page: the player
  // is removed from the page, not paused, so nothing keeps playing behind you.
  if (state.screen === "profile" && screen !== "profile") stopProfileMusic();
  state.screen = screen;
  ["auth", "feed", "post", "profile", "notif", "search", "communities", "community", "dms", "chat", "moderation",
   "explore", "saved", "settings", "rooms", "room", "terms", "privacy"].forEach((s) => { $(`#screen-${s}`).hidden = s !== screen; });
  $("#topbar-user").hidden = false;
  $("#topbar-user").textContent = state.user
    ? (state.user.displayName || state.user.email)
    : "دخول";
}

function stopWatching() {
  if (state.followUnsub) { try { state.followUnsub(); } catch {} state.followUnsub = null; }
  if (state.notifUnsub) { state.notifUnsub(); state.notifUnsub = null; }
  if (state.voteUnsub) { try { state.voteUnsub(); } catch {} state.voteUnsub = null; }
  state.unsubs.forEach((u) => { try { u(); } catch {} });
  state.unsubs = [];
}

/* --------------------------------- auth --------------------------------- */
on("#auth-form", "submit", async (e) => {
  e.preventDefault();
  const mode = $("#auth-mode").value;
  const email = $("#auth-email").value.trim();
  const pass = $("#auth-pass").value;
  const name = $("#auth-name").value.trim();
  const btn = $("#auth-submit");
  const err = $("#auth-error");
  err.textContent = "";
  btn.disabled = true;
  btn.textContent = "لحظة…";
  try {
    if (mode === "up") {
      if (name.length < 2) throw new Error("اكتب اسمك الأول");
      await signUp(email, pass, name);
      // The mail is sent once at sign-up; the banner offers to send it again.
      try { await sendVerification(); } catch (e) { console.error(e); }
    } else {
      await ensureUserDoc(await signIn(email, pass));
    }
  } catch (ex) {
    err.textContent = friendlyAuthError(ex);
  } finally {
    btn.disabled = false;
    btn.textContent = mode === "up" ? "إنشاء حساب" : "دخول";
  }
});

function friendlyAuthError(ex) {
  const code = ex?.code || "";
  if (code.includes("email-already-in-use")) return "الإيميل ده متسجل قبل كده، جرّب تدخل.";
  if (code.includes("invalid-email")) return "الإيميل مش مظبوط.";
  if (code.includes("weak-password")) return "الباسورد لازم ٦ حروف على الأقل.";
  if (code.includes("invalid-credential") || code.includes("wrong-password") || code.includes("user-not-found"))
    return "الإيميل أو الباسورد غلط.";
  return ex?.message || "حصلت مشكلة، جرّب تاني.";
}

on("#auth-toggle", "click", () => {
  const modeEl = $("#auth-mode");
  const up = modeEl.value === "up";
  modeEl.value = up ? "in" : "up";
  $("#auth-name-row").hidden = up;
  $("#auth-submit").textContent = up ? "دخول" : "إنشاء حساب";
  $("#auth-toggle").textContent = up ? "معنديش حساب، أعمل واحد" : "عندي حساب، أدخل";
  $("#auth-error").textContent = "";
});

on("#topbar-user", "click", () => {
  if (!state.user) { show("auth"); return; }
  openProfile(state.user.uid);
});

/* --------------------------------- feed --------------------------------- */
// One like button, used on the feed card and on the discussion itself.
function postLikeButton(post) {
  const liked = (post.likedBy || []).includes(state.user?.uid);
  const b = el("button", "like-btn" + (liked ? " liked" : ""));
  b.type = "button";
  b.innerHTML = SVG(ICON.heart, 13);
  b.append(el("span", null, String(post.likeCount || 0)));
  b.title = liked ? "شيل الإعجاب" : "أعجبني";
  b.addEventListener("click", async (e) => {
    e.stopPropagation();
    if (state.signedOut) { show("auth"); return; }
    b.disabled = true;
    try {
      await setPostLike(post.id, !liked);
      if (!liked && state.users[post.authorId]) {
        notify(post.authorId, {
          type: "like", targetId: post.id, postId: post.id, postTitle: post.title,
          actorName: state.users[state.user.uid]?.displayName || ""
        });
      }
    } catch (ex) { console.error(ex); }
    finally { b.disabled = false; }
  });
  return b;
}

/* ------------------------- the daily question --------------------------- */
// One question a day on the home feed, taken from data/daily-questions.json.
// The queue lives in that file so a question can be added by editing one line,
// with no code change and no deploy of anything but that file. The day is the
// Cairo day, so everyone sees the same question at the same time.
function cairoDay() {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit"
    }).format(new Date());
  } catch (e) {
    return new Date().toISOString().slice(0, 10);
  }
}

function dailyFor(questions, day) {
  if (!questions || !questions.length) return null;
  // Days since the epoch, so the queue is walked in order and one question is
  // never picked twice in a row while the list is longer than one.
  const [y, m, d] = day.split("-").map(Number);
  const days = Math.floor(Date.UTC(y, m - 1, d) / 86400000);
  const q = questions[((days % questions.length) + questions.length) % questions.length];
  return q && q.text ? { key: `${day}:${q.id || "q"}`, text: String(q.text).trim() } : null;
}

async function loadDaily() {
  state.dailyAsked = true;
  try {
    const res = await fetch("./data/daily-questions.json", { cache: "no-store" });
    if (!res.ok) throw new Error("no queue");
    const data = await res.json();
    state.daily = dailyFor(data.questions, cairoDay());
  } catch (ex) {
    // No queue, or the file did not load: the feed shows no card at all rather
    // than an empty box with nothing in it.
    state.daily = null;
  }
  renderFeed();
}

// The discussion people opened for today's question, if anyone did. Read from
// the discussions already on screen, so the card can never invent one.
function dailyPost() {
  if (!state.daily) return null;
  return state.discussions.find((d) => d.dailyKey === state.daily.key && !d.hidden) || null;
}

function dailyCard() {
  if (!state.daily) return null;
  const post = dailyPost();
  const card = el("div", "daily-card");
  card.append(el("div", "daily-label", "سؤال النهارده"));
  card.append(el("div", "daily-q", state.daily.text));

  if (post) {
    const n = post.commentCount || 0;
    card.append(el("div", "daily-meta", n ? `${n} تعليق · افتح النقاش وشارك` : "النقاش مفتوح، ولسه محدش رد"));
    const b = el("button", "btn", "افتح النقاش");
    b.type = "button";
    b.addEventListener("click", () => openPost(post.id));
    card.append(b);
    return card;
  }

  card.append(el("div", "daily-meta", "رد في سطر واحد، والناس هتشوف رأيك في النقاش."));
  const b = el("button", "btn", state.signedOut ? "سجّل دخولك ترد" : "ابدأ النقاش");
  b.type = "button";
  b.addEventListener("click", () => {
    if (state.signedOut) { show("auth"); return; }
    // Someone may have started it a moment ago: look again before opening a
    // second discussion for the same question.
    const now = dailyPost();
    if (now) { openPost(now.id); return; }
    openComposer(null, { title: state.daily.text, dailyKey: state.daily.key });
  });
  card.append(b);
  return card;
}

function renderFeed() {
  const list = $("#feed-list");
  list.innerHTML = "";
  const daily = dailyCard();
  if (daily) list.append(daily);
  const sess = feedSessionCard();
  if (sess) list.append(sess);
  $("#fab-new").hidden = state.signedOut || Boolean(state.suspended);
  renderSuspension();
  if (state.signedOut) {
    const banner = el("div", "card visitor");
    banner.append(el("div", "post-title", "بتقرا كزائر"));
    banner.append(el("div", "post-preview", "تقدر تفتح أي نقاش وتشوف الملخص والتعليقات. عشان تعلّق أو تعمل لايك أو تفتح نقاش، سجّل دخولك."));
    const b = el("button", "btn", "دخول أو حساب جديد");
    b.type = "button";
    b.addEventListener("click", () => show("auth"));
    banner.append(b);
    list.append(banner);
  }
  if (!state.discussions.length) {
    const box = el("div", "empty-first");
    box.append(el("div", "ef-title", "لسه مفيش نقاش هنا."));
    box.append(el("div", "ef-text",
      "المكان ده بيتعمل نقاش واحد في المرة: حد يسأل سؤال، الناس ترد عليه، وإيكو يلخّص اللي اتقال ويوريك مين قال إيه."));
    box.append(el("div", "ef-text", "ابدأ أول واحد، وابعت اللينك لحد يرد عليك."));
    if (!state.signedOut) {
      const cta = el("button", "btn ef-cta", "ابدأ أول نقاش");
      cta.type = "button";
      cta.addEventListener("click", () => openComposer(null));
      box.append(cta);
    } else {
      const cta = el("button", "btn ef-cta", "سجّل دخولك وابدأ نقاش");
      cta.type = "button";
      cta.addEventListener("click", () => show("auth"));
      box.append(cta);
    }
    list.append(box);
    return;
  }
  const words = blockedWords();
  const calm = state.prefs && state.prefs.calm === true;
  const calmOpen = state.calmShowAll;
  const meUid = state.user?.uid || null;
  let pool = state.discussions.filter((d) => !d.hidden && audienceAllows(d, meUid));
  const noAi = state.prefs && state.prefs.noAi === true;
  const byAi = (!noAi || state.calmShowAll) ? [] : pool.filter((d) => d.ai === true);
  pool = pool.filter((d) => !byAi.includes(d));
  if (state.session && state.session.ids) {
    // A session is a list with an end, so it is not filtered or re-sorted under
    // the person while they read it.
    const byId = new Map(state.discussions.map((d) => [d.id, d]));
    pool = state.session.ids.map((id) => byId.get(id)).filter(Boolean);
  }
  const byWords = pool.filter((d) => matchesWords(d, words));
  pool = pool.filter((d) => !byWords.includes(d));
  const byCalm = (!calm || calmOpen) ? [] : pool.filter((d) => isToxic((d.title || "") + " " + (d.body || "")));
  pool = pool.filter((d) => !byCalm.includes(d));
  const ff = state.session ? "session" : (state.feedFilter || "all");
  const visible = pool.filter((d) => feedMatches(d, ff));
  document.querySelectorAll("#feed-filters .ff-chip").forEach((b) => {
    b.classList.toggle("on", b.dataset.ff === (state.feedFilter || "all"));
  });
  if (!visible.length && (byWords.length || byCalm.length || state.feedFilter !== "all")) {
    const none = el("div", "empty", state.feedFilter === "all"
      ? "كل النقاشات اتخفت بالفلاتر اللي شغلتها."
      : "مفيش نقاشات في القسم ده لسه.");
    list.append(none);
  }
  visible.forEach((d) => {
    const card = el("div", "post-card");
    card.setAttribute("role", "button");
    card.tabIndex = 0;
    const who = el("div", "author-row");
    who.append(avatarFor(d.authorId, d.authorName));
    const nm = el("span", "author-name", d.authorName || "مستخدم");
    // The neutral label is already the name once an account is gone; saying it
    // twice reads like a stutter.
    if (d.authorId && !state.users[d.authorId] && (d.authorName || "") !== "حساب محذوف") {
      nm.append(el("span", "gone-tag", " · حساب محذوف"));
    }
    who.append(nm);
    card.append(who);
    if (d.communityId) {
      const c = state.communities.find((x) => x.id === d.communityId);
      if (c) {
        const chip = el("span", "comm-chip", "مجتمع: " + (c.name || ""));
        card.append(chip);
      }
    }
    card.append(el("div", "post-title", d.title));
    if (d.body) card.append(el("div", "post-preview", d.body));
    const meta = el("div", "post-meta");
    meta.append(postLikeButton(d));
    if (d.kind === "poll") meta.append(el("span", "comm-chip", "استطلاع"));
    if (d.postType && d.postType !== "discussion") meta.append(el("span", "comm-chip", POST_TYPES[d.postType] || d.postType));
    if (d.audience && d.audience !== "everyone") meta.append(el("span", "comm-chip", "🔒 " + (d.audience.label || "دايرة")));
    if (d.ai === true) meta.append(el("span", "comm-chip", "ذكاء اصطناعي"));
    if (d.dailyKey) meta.append(el("span", "comm-chip", "سؤال النهارده"));
    if (!state.signedOut) meta.append(bookmarkButton(d));
    meta.append(el("span", null, "·"));
    meta.append(el("span", null, `${d.commentCount || 0} تعليق`));
    meta.append(el("span", null, "·"));
    meta.append(el("span", null, timeAgo(d.lastActivityAt)));
    card.append(meta);
    card.addEventListener("click", () => openPost(d.id));
    list.append(card);
  });
  if (byWords.length) {
    const note = el("div", "hidden-note", `اتخفى ${byWords.length} نقاش لأن فيه كلمة من قائمتك. القائمة في الإعدادات، وتقدر تشيل الكلمة من هناك.`);
    list.append(note);
  }
  if (byAi.length) {
    const note = el("div", "hidden-note", `اتخفى ${byAi.length} نقاش لأن صاحبه علّم عليه إنه مكتوب بذكاء اصطناعي. ده مش كشف آلي: الإشارة الوحيدة هي اللي الكاتب بيقولها بنفسه.`);
    const b = el("button", "btn ghost", "اظهر الكل");
    b.type = "button";
    b.addEventListener("click", () => { state.calmShowAll = true; renderFeed(); });
    note.append(b);
    list.append(note);
  }
  if (byCalm.length) {
    const note = el("div", "hidden-note", `اتخفى ${byCalm.length} نقاش بفلتر الكلام الجارح. الفلتر بيمسك كلمات من قائمة معروفة، مش فاهم للمعنى.`);
    const b = el("button", "btn ghost", "اظهر الكل");
    b.type = "button";
    b.addEventListener("click", () => { state.calmShowAll = true; renderFeed(); });
    note.append(b);
    list.append(note);
  }
}

const POST_TYPES = { discussion: "نقاش", question: "سؤال", sell: "بيع وشراء", files: "ملفات" };
const CIRCLE_LABELS = { family: "العائلة", close: "أقرب الأصدقاء", work: "الشغل" };

function drawTypeChips() {
  document.querySelectorAll("#new-type-row .ff-chip").forEach((b) => {
    b.classList.toggle("on", b.dataset.type === (state.postType || "discussion"));
  });
}

on("#new-type-row", "click", (e) => {
  const b = e.target.closest(".ff-chip");
  if (!b) return;
  state.postType = b.dataset.type || "discussion";
  drawTypeChips();
});

// Who a post is for is decided at the moment it is written, from the poster's
// own lists. The lists are theirs; the post carries the ids so a reader can
// tell whether it is for them without reading anyone's settings.
function circleIds(circle) {
  const circles = (state.prefs && state.prefs.circles) || {};
  const ids = circles[circle];
  return Array.isArray(ids) ? ids : [];
}

function audienceAllows(d, me) {
  const a = d && d.audience;
  if (!a || a === "everyone") return true;
  if (!me) return false;
  if (d.authorId === me) return true;
  return Array.isArray(a.ids) && a.ids.includes(me);
}

function openComposer(communityId, prefill = null) {
  $("#new-form").reset();
  state.postType = "discussion";
  state.postAudience = "everyone";
  drawTypeChips();
  if ($("#new-audience")) $("#new-audience").value = "everyone";
  if ($("#new-ai")) $("#new-ai").checked = false;
  state.pollMode = false;
  state.voice = null;
  state.dailyKey = null;
  voiceStatus("", false);
  $("#poll-fields").hidden = true;
  $("#poll-toggle").setAttribute("aria-pressed", "false");
  state.postCommunity = communityId || null;
  if (prefill && prefill.title) {
    // The daily question arrives with its text in the title field and its day
    // attached, so the feed can find the discussion again tomorrow morning.
    $("#new-title").value = prefill.title;
    state.dailyKey = prefill.dailyKey || null;
  }
  $("#new-modal").hidden = false;
  $("#new-title").focus();
}
on("#fab-new", "click", () => openComposer(null));
on("#new-cancel", "click", () => { $("#new-modal").hidden = true; });
on("#search-btn", "click", () => openSearch(state.screen));
on("#search-back", "click", () => show(state.searchBack || "feed"));
on("#search-input", "input", () => {
  $("#search-clear").hidden = !$("#search-input").value;
  clearTimeout(state.searchTimer);
  state.searchTimer = setTimeout(renderSearch, 180);
});
on("#search-clear", "click", () => {
  $("#search-input").value = "";
  $("#search-clear").hidden = true;
  renderSearch();
  $("#search-input").focus();
});
on("#search-input", "search", () => renderSearch());
on("#search-input", "keydown", (e) => { if (e.key === "Escape") { e.target.value = ""; renderSearch(); } });

on("#new-form", "submit", async (e) => {
  e.preventDefault();
  const title = $("#new-title").value.trim();
  const body = $("#new-body").value.trim();
  if (!title) return;
  const videoRaw = ($("#new-video") ? $("#new-video").value : "").trim();
  const videoId = youtubeId(videoRaw);
  if (videoRaw && !videoId) {
    toast("اللينك ده مش لينك يوتيوب. حط لينك يوتيوب أو سيب الخانة فاضية.");
    return;
  }
  const poll = state.pollMode
    ? [1, 2, 3, 4].map((i) => $("#poll-o" + i).value.trim()).filter(Boolean)
    : null;
  if (state.pollMode && poll.length < 2) {
    toast("الاستطلاع محتاج اختيارين على الأقل.");
    return;
  }
  $("#new-submit").disabled = true;
  try {
    const circle = ($("#new-audience") && $("#new-audience").value) || "everyone";
    let audience = "everyone";
    if (circle !== "everyone") {
      const ids = circleIds(circle);
      if (!ids.length) {
        toast("قايمة " + (CIRCLE_LABELS[circle] || circle) + " فاضية. ضيف ناس ليها من الإعدادات الأول.");
        $("#new-submit").disabled = false;
        return;
      }
      audience = { circle, label: CIRCLE_LABELS[circle] || circle, ids };
    }
    const id = await createDiscussion({
      title, body, communityId: state.postCommunity,
      kind: state.pollMode ? "poll" : "discussion", poll,
      video: videoId ? { id: videoId, url: videoRaw } : null,
      voice: state.voice || null,
      dailyKey: state.dailyKey || null,
      postType: state.postType || "discussion",
      audience,
      ai: Boolean($("#new-ai") && $("#new-ai").checked)
    });
    $("#new-modal").hidden = true;
    openPost(id);
    maybeAskPush();
  } catch (ex) {
    toast(ex?.message || "مش عارف أنشر النقاش");
  } finally {
    $("#new-submit").disabled = false;
  }
});

on("#post-back", "click", () => {
  stopWatching();
  state.postId = null; state.post = null; state.comments = []; state.summary = null;
  const back = state.postBack;
  state.postBack = "feed";
  if (back === "community" && state.communityId) openCommunity(state.communityId);
  else show("feed");
});

/* ------------------------------ discussion ------------------------------ */
function openPost(postId) {
  if (state.screen && state.screen !== "post") state.postBack = state.screen;
  stopWatching();
  state.postId = postId;
  state.post = null; state.comments = []; state.summary = null;
  state.replyTo = null; state.highlight = new Set();
  watchVotesFor(postId);
  state.askAnswer = null; state.askBusy = false; state.askError = "";
  const ap = $("#ask-panel"); if (ap) ap.innerHTML = "";
  show("post");
  $("#post-title").textContent = "…";
  $("#post-body").textContent = "";
  $("#post-stats").innerHTML = "";
  $("#summary-panel").innerHTML = "";
  $("#comments-list").innerHTML = "";
  $("#composer").hidden = state.signedOut;
  $("#visitor-note").hidden = !state.signedOut;

  state.postLoaded = false;
  // Two different answers, two different sentences. A discussion that is gone
  // says so; a discussion this person may not open says only that it cannot be
  // opened, which is all they are entitled to know.
  const refused = () => {
    state.post = null;
    state.postLoaded = true;
    $("#post-title").textContent = "النقاش ده مش متاح";
    $("#post-body").textContent = "مش قادر أفتح النقاش ده من الحساب اللي انت داخل بيه.";
    $("#post-stats").innerHTML = "";
    $("#summary-panel").innerHTML = "";
    $("#comments-list").innerHTML = "";
    $("#composer").hidden = true;
    $("#visitor-note").hidden = true;
  };
  state.unsubs.push(watchPost(postId, (p) => {
    state.post = p;
    state.postLoaded = true;
    if (!p) {
      $("#post-title").textContent = "النقاش ده اتحذف";
      $("#post-body").textContent = "صاحبه شاله. مفيش حاجة تتعرض هنا.";
      $("#post-stats").innerHTML = "";
      $("#post-owner").innerHTML = "";
      $("#composer").hidden = true;
      $("#summary-panel").innerHTML = "";
      $("#comments-list").innerHTML = "";
      return;
    }
    $("#post-title").textContent = p.hidden ? "النقاش ده متخفي" : p.title;
    $("#post-body").textContent = p.body || "";
    renderStats();
    renderOwnerBar();
    renderSummary();
    scheduleRefresh();
  }, refused));
  state.unsubs.push(watchComments(postId, (cs) => {
    state.comments = cs;
    renderStats();
    renderComments();
    renderSummary();
    scheduleRefresh();
  }));
  state.unsubs.push(watchSummary(postId, (s) => {
    state.summary = s && s.data
      ? { ...s.data, generatedAt: s.generatedAt ?? s.data.generatedAt, basedOnCount: s.basedOnCount ?? s.data.basedOnCount }
      : null;
    renderSummary();
    scheduleRefresh();
  }));
}

function participantCount() {
  return new Set(state.comments.map((c) => c.authorId)).size;
}

function renderStats() {
  const box = $("#post-stats");
  box.innerHTML = "";
  const mk = (icon, n, label) => {
    const s = el("div", "stat");
    s.innerHTML = SVG(icon, 12);
    const b = el("b", null, String(n));
    s.append(b, el("span", null, label));
    return s;
  };
  const tools = $("#post-tools");
  if (tools) {
    tools.innerHTML = "";
    if (state.post && !state.signedOut) tools.append(bookmarkButton(state.post));
  }
  renderVideo();
  renderVoice();
  renderSources();
  if (state.post && state.post.kind === "poll") renderPoll();
  box.append(mk(ICON.chat, state.comments.length, "تعليق"));
  box.append(mk(ICON.people, participantCount(), "مشارك"));
  if (state.post) box.append(postLikeButton(state.post));
  $("#comments-title").textContent = `التعليقات (${state.comments.length})`;
}

/* ----- summary ----- */
function renderOwnerBar() {
  const box = $("#post-owner");
  box.innerHTML = "";
  const p = state.post;
  if (!p || !state.user) return;
  if (p.authorId !== state.user.uid) {
    // Following a discussion that is not yours: one button, and a notification
    // when someone comments on it. The state comes from the follow document, so
    // it reads the same on every device.
    const fb2 = el("button", null, "تابع النقاش");
    fb2.type = "button";
    const paint = (on) => {
      fb2.textContent = on ? "متابع · إلغاء" : "تابع النقاش";
      fb2.setAttribute("aria-pressed", on ? "true" : "false");
    };
    paint(false);
    if (state.followUnsub) { try { state.followUnsub(); } catch {} state.followUnsub = null; }
    state.followUnsub = watchPostFollow(p.id, state.user.uid, paint);
    fb2.addEventListener("click", async () => {
      const on = fb2.getAttribute("aria-pressed") !== "true";
      fb2.disabled = true;
      try { await setPostFollow(p.id, state.user.uid, on); paint(on); toast(on ? "هيجيلك تنبيه لما حد يعلّق." : "بطّلت متابعة النقاش."); }
      catch (ex) { toast(ex?.message || "مش عارف أغيّر المتابعة"); }
      finally { fb2.disabled = false; }
    });
    box.append(fb2);
    const rp = el("button", null, "إبلاغ عن النقاش");
    rp.type = "button";
    rp.addEventListener("click", () => openReport({
      targetType: "post", targetId: p.id, targetOwnerId: p.authorId,
      label: "إبلاغ عن النقاش: " + (p.title || "")
    }));
    box.append(rp);
    return;
  }
  const edit = el("button", null, "تعديل النقاش");
  edit.type = "button";
  edit.addEventListener("click", () => {
    $("#edit-post-title").value = p.title || "";
    $("#edit-post-body").value = p.body || "";
    $("#edit-post-error").textContent = "";
    $("#edit-post-modal").hidden = false;
  });
  const del = el("button", "danger", "حذف النقاش");
  del.type = "button";
  del.addEventListener("click", async () => {
    const n = state.comments.length;
    const msg = n
      ? `هيتشال النقاش و${n} تعليق معاه. مش ممكن ترجع بعده. متأكد؟`
      : "هيتشال النقاش. مش ممكن ترجع بعده. متأكد؟";
    if (!(await askConfirm(msg))) return;
    del.disabled = true;
    try {
      await deletePost(p.id);
      show("feed");
    } catch (ex) {
      toast(ex?.message || "الحذف فشل");
    } finally { del.disabled = false; }
  });
  box.append(edit, del);
}

function srcButton(ids) {
  const b = el("button", "src-btn");
  b.type = "button";
  b.innerHTML = SVG(ICON.source, 11) + `<span>${ids.length} مصدر</span>`;
  b.addEventListener("click", (e) => { e.stopPropagation(); openSources(ids); });
  return b;
}

// How many different people said it, and how much reaction it drew. Both are
// counted from the comments, never taken from the model.
function measureLine(item) {
  const ids = item.commentIds || [];
  // A summary stored before people were counted has no numbers of its own; say
  // how many comments it rests on rather than showing a row of zeros.
  if (typeof item.people !== "number") {
    return ids.length === 1 ? "تعليق واحد" : `${ids.length} تعليقات`;
  }
  const people = item.people || 0;
  const likes = item.likes || 0;
  const bits = [`${people} ${people === 1 ? "شخص" : "أشخاص"}`];
  if (likes > 0) bits.push(`${likes} لايك`);
  return bits.join(" · ");
}

function pointRow(item, kind, rank) {
  const row = el("div", "pt" + (kind ? " " + kind : ""));
  if (rank != null) row.append(el("div", "rank", String(rank)));
  const box = el("div", "pt-text");
  box.append(el("div", null, item.text || ""));
  box.append(el("div", "pt-measure", measureLine(item)));
  row.append(box);
  row.append(srcButton(item.commentIds || []));
  row.append(el("span", "unverified", "مش متحقق منه"));
  return row;
}

function section(kind, title, rows, total) {
  const s = el("div", "sec " + kind);
  const head = el("div", "sec-head");
  head.append(el("span", "dot"));
  head.append(el("h4", null, title));
  if (total != null) head.append(el("span", "count", `${total}`));
  s.append(head);
  rows.forEach((r) => s.append(r));
  return s;
}

function renderSummary() {
  const panel = $("#summary-panel");
  const count = state.comments.length;
  const s = state.summary;
  panel.innerHTML = "";

  const head = el("div", "sum-head");
  head.append(el("div", "sum-title", "ملخص النقاش بالذكاء الاصطناعي"));
  const chip = el("div", "state");
  if (!aiEnabled) { chip.textContent = "متوقف"; }
  else if (state.generating) { chip.textContent = "بيتحدّث…"; chip.classList.add("busy"); }
  else if (s) { chip.textContent = "محدّث"; chip.classList.add("live"); }
  else { chip.textContent = "لسه"; }
  head.append(chip);
  panel.append(head);

  const meta = el("div", "sum-meta");
  if (s) {
    const who = s.basedOnPeople ? ` من ${s.basedOnPeople} أشخاص` : "";
    meta.textContent = `مبني على ${s.basedOnCount || 0} تعليق${who} · ${timeAgo(s.generatedAt)}`;
  }
  else meta.textContent = count < MIN_COMMENTS_FOR_SUMMARY
    ? "لسه النقاش صغير"
    : "بيتجهّز أول ملخص";
  panel.append(meta);

  if (!aiEnabled) {
    panel.append(el("div", "sum-loading", "الملخص الذكي متوقف في النسخة المنشورة."));
    return;
  }

  // too young to summarise: say so plainly, and show how close it is
  const tooYoung = count < MIN_COMMENTS_FOR_SUMMARY || participantCount() < MIN_PARTICIPANTS_FOR_SUMMARY;
  if (!s && tooYoung) {
    const box = el("div", "sum-empty");
    const dots = el("div", "dots");
    for (let i = 0; i < MIN_COMMENTS_FOR_SUMMARY; i++) {
      const d = el("i");
      if (i < count) d.classList.add("on");
      dots.append(d);
    }
    box.append(dots);
    box.append(el("p", null, "الملخص بيبدأ لما يبقى فيه ٣ تعليقات من شخصين مختلفين على الأقل، عشان يبقى فيه كلام حقيقي يتلخص."));
    const left = Math.max(0, MIN_COMMENTS_FOR_SUMMARY - count);
    const voices = participantCount() < MIN_PARTICIPANTS_FOR_SUMMARY ? "ومحتاج كمان مشارك تاني" : "";
    box.append(el("small", null, left ? `فاضل ${left} تعليق ${voices}`.trim() : "محتاج مشارك تاني عشان يبدأ"));
    panel.append(box);
    return;
  }

  if (!s) {
    const box = el("div");
    box.append(el("div", "skel"));
    box.append(el("div", "skel", null));
    box.style.width = "100%";
    const last = el("div", "skel");
    last.style.width = "60%";
    box.append(last);
    box.append(el("div", "sum-meta", "بنجمع الآراء ونرتّبها…"));
    panel.append(box);
    return;
  }

  // tabs
  const tabs = el("div", "tabs");
  [["fusha", "بالفصحى"], ["egyptian", "بالمصري"]].forEach(([key, label]) => {
    const b = el("button", "tab" + (state.tab === key ? " active" : ""), label);
    b.type = "button";
    b.addEventListener("click", () => { state.tab = key; renderSummary(); });
    tabs.append(b);
  });
  panel.append(tabs);

  const active = s[state.tab] || s.fusha || {};
  if (active.overview) panel.append(el("p", "sum-overview", active.overview));

  // Sharing the summary as a picture. It is built from what is on screen, so
  // the picture and the page cannot say different things.
  const shareBtn = el("button", "btn ghost wide sum-share");
  shareBtn.type = "button";
  shareBtn.innerHTML = SVG(ICON.share, 14) + "<span>شارك الملخص كصورة</span>";
  shareBtn.addEventListener("click", () => shareSummaryImage(shareBtn));
  panel.append(shareBtn);

  panel.append((() => {
    const h = el("div", "sum-hint");
    h.innerHTML = SVG(ICON.source, 11);
    h.append(el("span", null, "اضغط «مصدر» جنب أي نقطة تشوف التعليقات اللي اتبنت عليها."));
    return h;
  })());

  if (s.topOpinions?.length) {
    panel.append(section("repeat", "أكتر الآراء تكرارًا", s.topOpinions.slice(0, 4).map((o, i) =>
      pointRow(o, null, i + 1)), s.topOpinions.length));
  }
  if (s.agreements?.length) {
    panel.append(section("agree", "نقاط الاتفاق", s.agreements.map((a) => pointRow(a, "agree")), s.agreements.length));
  }
  let disagreements = s.disagreements || [];
  if (!disagreements.length && s.clusters?.length) {
    disagreements = s.clusters
      .filter((c) => c.stance === "disagree")
      .map((c) => ({ text: c.gist || (state.tab === "egyptian" ? c.labelEg : c.label), commentIds: c.commentIds, people: c.people, likes: c.likes }));
  }
  if (disagreements.length) {
    panel.append(section("disagree", "نقاط الاختلاف", disagreements.map((a) => pointRow(a, "disagree")), disagreements.length));
  }
  if (s.clusters?.length) {
    const rows = s.clusters.map((c) => {
      const row = el("div", "pt");
      const b = srcButton(c.commentIds);
      const stance = el("span", "chip " + (c.stance === "agree" ? "for" : c.stance === "disagree" ? "against" : ""),
        c.stance === "agree" ? "مؤيد" : c.stance === "disagree" ? "معارض" : "مختلط");
      const wrap = el("div", "pt-text");
      wrap.append(el("div", null, state.tab === "egyptian" ? c.labelEg : c.label));
      if (c.gist) wrap.append(el("div", "cluster-gist", c.gist));
      wrap.append(el("div", "pt-measure", measureLine(c)));
      row.append(stance, wrap, b);
      return row;
    });
    panel.append(section("cluster", "تعليقات متشابهة اتجمعت", rows, s.clusters.length));
  }

  // The three sections above already carry the substance. The raw point list is
  // only a fallback for a summary that produced nothing else.
  const hasSections = (s.topOpinions?.length || 0) + (s.agreements?.length || 0) +
    (disagreements.length || 0) + (s.clusters?.length || 0);
  if (!hasSections && active.points?.length) {
    panel.append(section("repeat", "نقاط من الملخص", active.points.map((p) => pointRow(p)), active.points.length));
  }

  // Questions people asked that nobody answered. Shown only once a discussion
  // has the minimum the spec asks for, three comments from two different people,
  // and every question carries the comment that asked it.
  const canShowQuestions = (s.basedOnCount || 0) >= 3 && (s.basedOnPeople || 0) >= 2;
  if (canShowQuestions && s.openQuestions?.length) {
    panel.append(section("question", "أسئلة محدش رد عليها",
      s.openQuestions.map((q) => pointRow(q, "question")), s.openQuestions.length));
  }

  if (count > (s.basedOnCount || 0)) {
    panel.append(el("div", "sum-stale", `في ${count - (s.basedOnCount || 0)} تعليق جديد، الملخص بيتحدّث لوحده خلال لحظات.`));
  }

  // What this panel is, and what it is not. Nobody should read a machine summary
  // as a verdict on the discussion, so the limits are said out loud, with the
  // time it was last built and a way to report it.
  const foot = el("div", "sum-foot");
  foot.append(el("div", "sum-limits",
    "ده ملخص آلي مبني على كلام الناس في النقاش ده بس، مش حكم على النقاش ولا رأي الموقع. " +
    "الأرقام بتتحسب من التعليقات نفسها، وأي نقطة تقدر تراجع مصادرها."));
  if (s.generatedAt) {
    const mins = Math.max(0, Math.round((Date.now() - s.generatedAt) / 60000));
    const when = new Date(s.generatedAt);
    const hh = String(when.getHours()).padStart(2, "0");
    const mm = String(when.getMinutes()).padStart(2, "0");
    const age = mins < 1 ? "دلوقتي" : mins < 60 ? `قبل ${mins} دقيقة` : `قبل ${Math.round(mins / 60)} ساعة`;
    foot.append(el("div", "sum-updated", `آخر تحديث للملخص: ${age} · الساعة ${hh}:${mm}`));
  }
  const rep = el("button", "report-link", "الملخص مش دقيق؟ بلّغنا");
  rep.type = "button";
  rep.addEventListener("click", () => openReport({
    targetType: "summary", targetId: state.postId, targetOwnerId: null,
    label: "إبلاغ عن ملخص مش دقيق في النقاش: " + (state.post?.title || "")
  }));
  foot.append(rep);
  panel.append(foot);
}

// The picture is built from the summary already on the screen: the question as
// the discussion has it, and the points in the order the panel shows them. It
// is drawn only when the person asks, so opening a discussion stays light.
let sharecardModule = null;
function summaryShareData() {
  const s = state.summary || {};
  const pick = (list) => (list || []).map((x) => ({
    text: x.text || x.gist || "",
    people: x.people,
    likes: x.likes
  })).filter((x) => x.text);
  // The strongest points, in the order the panel ranks them: what most people
  // repeated first, then what they agreed on, then where they split. The card
  // has room for four, so the list is merged and de-duplicated rather than
  // taking whichever section happens to exist.
  let points = pick(s.topOpinions);
  for (const more of [pick(s.agreements), pick(s.disagreements)]) {
    for (const p of more) {
      if (!points.some((x) => x.text === p.text)) points.push(p);
    }
  }
  if (!points.length && s.clusters?.length) {
    points = s.clusters.map((c) => ({ text: c.gist || c.label || c.labelEg || "", people: c.people, likes: c.likes }));
  }
  if (!points.length) {
    const active = s[state.tab] || s.fusha || {};
    if (active.overview) points = [{ text: active.overview }];
    else if (active.points?.length) points = pick(active.points);
  }
  return {
    question: state.post?.title || "نقاش",
    points: points.slice(0, 4),
    comments: s.basedOnCount || state.comments.length,
    people: s.basedOnPeople || participantCount()
  };
}

async function shareSummaryImage(btn) {
  if (!state.summary) { toast("مفيش ملخص تشاركه لسه."); return; }
  const label = btn.innerHTML;
  btn.disabled = true;
  btn.textContent = "بنجهز الصورة…";
  try {
    if (!sharecardModule) sharecardModule = await import("./sharecard.js");
    const canvas = await sharecardModule.renderSummaryCard(summaryShareData());
    const how = await sharecardModule.shareCard(canvas, {
      fileName: "echo-summary.png",
      text: state.post?.title || ""
    });
    if (how === "downloaded") toast("الصورة اتنزلت على جهازك.");
  } catch (ex) {
    console.error(ex);
    toast("مقدرتش أجهز الصورة. جرّب تاني.");
  } finally {
    btn.disabled = false;
    btn.innerHTML = label;
  }
}

/* ----- comments ----- */
// A mention is coloured only when the handle belongs to someone the app knows:
// a word that looks like a name but belongs to nobody stays ordinary text.
function knownHandle(word) {
  const want = String(word || "").replace(/^@/, "").toLowerCase();
  if (!want) return false;
  return Object.keys(state.users || {}).some(
    (id) => String(state.users[id]?.username || "").toLowerCase() === want
  );
}

function commentBodyNode(text) {
  const node = el("div", "comment-body");
  const re = /@[a-z0-9_]{3,20}/gi;
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) node.append(document.createTextNode(text.slice(last, m.index)));
    if (knownHandle(m[0])) node.append(el("span", "mention", m[0]));
    else node.append(document.createTextNode(m[0]));
    last = m.index + m[0].length;
  }
  if (last < text.length) node.append(document.createTextNode(text.slice(last)));
  return node;
}

function renderComments() {
  const list = $("#comments-list");
  list.innerHTML = "";
  if (!state.comments.length) {
    list.append(el("div", "empty", "مفيش تعليقات. كن أول واحد يقول رأيه."));
    return;
  }
  const roots = state.comments.filter((c) => !c.parentId && !c.hidden);
  const repliesOf = (id) => state.comments.filter((c) => c.parentId === id && !c.hidden);

  const node = (c, isReply) => {
    // The calm filter is a word list, not an opinion about the person. Anything
    // it hides can be opened with one tap, and the note says so.
    if (state.prefs && state.prefs.calm === true && !state.calmShown.has(c.id) && isToxic(c.body)) {
      const w = el("div", "hidden-note", "اتخفى لأن فيه كلمة من قائمة الجرح اللي انت شغلتها. ده فلتر، مش حكم على حد.");
      const b = el("button", "btn ghost", "اظهر التعليق");
      b.type = "button";
      b.addEventListener("click", () => { state.calmShown.add(c.id); renderComments(); });
      w.append(b);
      return w;
    }
    const wrap = el("div", "comment" + (isReply ? " reply" : "") + (state.highlight.has(c.id) ? " hl" : ""));
    wrap.dataset.cid = c.id;
    wrap.append(avatarFor(c.authorId, c.authorName));
    const main = el("div", "c-main");
    const top = el("div", "comment-top");
    const ca = el("span", "comment-author", c.authorName || "مستخدم");
    if (c.authorId && !state.users[c.authorId] && (c.authorName || "") !== "حساب محذوف") {
      ca.append(el("span", "gone-tag", " · حساب محذوف"));
    }
    top.append(ca);
    top.append(el("span", "comment-time", timeAgo(c.createdAt)));
    main.append(top);
    if (c.body && !isVoiceOnly(c.body)) main.append(commentBodyNode(c.body));
    if (c.voice && c.voice.url) {
      const au = el("audio", "c-voice");
      au.controls = true;
      au.preload = "metadata";
      au.src = c.voice.url;
      main.append(au);
      main.append(el("div", "comment-time", "تعليق صوتي · " + (c.voice.secs || 0) + " ثانية"));
    }

    const actions = el("div", "comment-actions");
    const liked = (c.likedBy || []).includes(state.user?.uid);
    const like = el("button", "act" + (liked ? " liked" : ""));
    like.type = "button";
    like.innerHTML = SVG(ICON.heart, 13);
    like.append(el("span", null, String((c.likedBy || []).length)));
    like.addEventListener("click", () => onLike(c, !liked));
    actions.append(like);

    const rb = el("button", "act");
    rb.type = "button";
    rb.innerHTML = SVG(ICON.reply, 13);
    rb.append(el("span", null, "رد"));
    rb.addEventListener("click", () => { if (state.signedOut) { show("auth"); return; } setReply(c); });
    actions.append(rb);

    if (state.user && c.authorId !== state.user.uid && !c.hidden) {
      const rp = el("button", "report-link", "إبلاغ");
      rp.type = "button";
      rp.addEventListener("click", () => openReport({
        targetType: "comment", targetId: state.postId + "/" + c.id, targetOwnerId: c.authorId,
        label: "إبلاغ عن تعليق من " + (c.authorName || "مستخدم")
      }));
      actions.append(rp);
    }

    const mine = state.user && c.authorId === state.user.uid;
    if (mine) {
      const mini = el("div", "mini-actions");
      const eb = el("button", null, "تعديل");
      eb.type = "button";
      eb.addEventListener("click", () => startCommentEdit(wrap, c));
      const db = el("button", "danger", "حذف");
      db.type = "button";
      db.addEventListener("click", async () => {
        if (!(await askConfirm(c.parentId ? "هيتشال الرد. متأكد؟" : "هيتشال التعليق وردوده. متأكد؟"))) return;
        db.disabled = true;
        try {
          const kids = state.comments.filter((x) => x.parentId === c.id);
          for (const k of kids) await deleteComment(state.postId, k.id);
          await deleteComment(state.postId, c.id);
        } catch (ex) { toast(ex?.message || "الحذف فشل"); }
        finally { db.disabled = false; }
      });
      mini.append(eb, db);
      main.append(mini);
    }

    main.append(actions);
    wrap.append(main);
    return wrap;
  };

  roots.forEach((c) => {
    list.append(node(c, false));
    repliesOf(c.id).forEach((r) => list.append(node(r, true)));
  });
  renderSources();
}

function startCommentEdit(wrap, c) {
  const body = wrap.querySelector(".comment-body");
  if (!body || wrap.querySelector(".comment-edit")) return;
  const ta = el("textarea", "comment-edit");
  ta.value = c.body;
  const save = el("button", "act", "حفظ");
  save.type = "button";
  const cancel = el("button", "act", "إلغاء");
  cancel.type = "button";
  const row = el("div", "mini-actions");
  row.append(save, cancel);
  body.replaceWith(ta);
  ta.after(row);
  cancel.addEventListener("click", () => renderComments());
  save.addEventListener("click", async () => {
    const v = ta.value.trim();
    if (!v) return;
    save.disabled = true;
    try { await editComment(state.postId, c.id, v); }
    catch (ex) { toast(ex?.message || "التعديل فشل"); }
    finally { save.disabled = false; }
  });
}

async function onLike(c, like) {
  if (state.signedOut) { show("auth"); return; }
  // liking a comment notifies its author, once per person per comment
  if (state.pendingLikes.has(c.id)) return;
  state.pendingLikes.add(c.id);
  try {
    await toggleLike(state.postId, c.id, like);
  } catch (ex) {
    console.error("like failed", ex);
  } finally {
    state.pendingLikes.delete(c.id);
  }
}

function setReply(c) {
  state.replyTo = c;
  $("#reply-chip").hidden = false;
  $("#reply-chip-text").textContent = `بترد على ${c.authorName || "مستخدم"}: ${c.body.slice(0, 36)}…`;
  $("#comment-input").focus();
}
on("#reply-cancel", "click", () => {
  state.replyTo = null;
  $("#reply-chip").hidden = true;
});
on("#visitor-login", "click", () => show("auth"));

// Google sign-in. The popup is for a desktop; a phone gets the redirect, and the
// return from that redirect is finished at boot so it can never land half done.
on("#auth-google", "click", async () => {
  const btn = $("#auth-google");
  const note = $("#auth-google-note");
  const say = (t) => { if (note) { note.hidden = !t; note.textContent = t || ""; } };
  btn.disabled = true;
  say("بنفتح جوجل…");
  try {
    const out = await signInWithGoogle();
    if (out && out.redirected) { say("بنكمّل مع جوجل…"); return; }
    say("");
  } catch (ex) {
    const code = ex?.code || "";
    const msg =
      code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request"
        ? "قفلت نافذة جوجل قبل ما تخلص. جرّب تاني."
        : code === "auth/account-exists-with-different-credential"
          ? "الإيميل ده عليه حساب بكلمة سر. سجّل دخولك بالإيميل والباسورد تحت، أو استخدم إيميل تاني مع جوجل."
          : code === "auth/network-request-failed"
            ? "الشبكة وقعت في النص. جرّب تاني."
            : code === "auth/unauthorized-domain"
              ? "الدومين ده مش مسموح في إعدادات جوجل، فجوجل رفض."
              : "جوجل مارجعش بحساب. " + (ex?.message && !/permission/i.test(ex.message) ? ex.message : "جرّب تاني.");
    say(msg);
  } finally {
    btn.disabled = false;
  }
});

/* ------------------ a voice note instead of words ----------------------- */
// Same recorder and same Cloudinary preset as a discussion's voice note, kept
// here so a comment can be spoken without touching the rules: a voice-only
// comment still carries a short marker as its body.
let cvRecorder = null, cvChunks = [], cvStream = null, cvTimer = null, cvSecs = 0;

function cvStatus(text, show = true) {
  const box = $("#comment-voice-status");
  if (!box) return;
  box.hidden = !show;
  box.textContent = text || "";
}

function cvReset() {
  if (cvTimer) { clearInterval(cvTimer); cvTimer = null; }
  if (cvStream) { try { cvStream.getTracks().forEach((t) => t.stop()); } catch {} cvStream = null; }
  cvRecorder = null;
  cvChunks = [];
  const b = $("#comment-voice");
  if (b) { b.classList.remove("rec"); b.setAttribute("aria-pressed", "false"); b.textContent = "🎙️"; }
}

async function cvStart() {
  if (!state.user) { show("auth"); return; }
  if (!navigator.mediaDevices || !window.MediaRecorder) { cvStatus("الجهاز أو المتصفح ده مش بيسجّل صوت."); return; }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  cvStream = stream;
  cvChunks = [];
  cvSecs = 0;
  cvRecorder = new MediaRecorder(stream, { mimeType: MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" : "" });
  cvRecorder.ondataavailable = (e) => { if (e.data && e.data.size) cvChunks.push(e.data); };
  cvRecorder.onstop = async () => {
    const blob = new Blob(cvChunks, { type: cvRecorder?.mimeType || "audio/webm" });
    const secs = cvSecs;
    const tooLong = secs > 60;
    cvReset();
    if (tooLong) { cvStatus("التسجيل كان " + secs + " ثانية، والحد دقيقة. اتمسح، سجّل تاني."); return; }
    cvStatus("بنرفع التسجيل…");
    try {
      const out = await storage.putVoice(state.user.uid, blob, secs);
      state.commentVoice = out;
      cvStatus("التسجيل جاهز: " + secs + " ثانية. اضغط إرسال.");
    } catch (ex) {
      state.commentVoice = null;
      cvStatus(ex?.message || "الرفع مامشيش.");
    }
  };
  cvRecorder.start();
  const b = $("#comment-voice");
  if (b) { b.classList.add("rec"); b.setAttribute("aria-pressed", "true"); b.textContent = "■"; }
  cvStatus("بنسجّل… ٠ ثانية من ٦٠");
  cvTimer = setInterval(() => {
    cvSecs += 1;
    cvStatus("بنسجّل… " + cvSecs + " ثانية من ٦٠");
    if (cvSecs >= 60 && cvRecorder && cvRecorder.state === "recording") cvRecorder.stop();
  }, 1000);
}

on("#comment-voice", "click", async () => {
  if (state.signedOut) { show("auth"); return; }
  if (cvRecorder && cvRecorder.state === "recording") { cvRecorder.stop(); return; }
  try { await cvStart(); }
  catch (ex) { cvReset(); cvStatus("مفيش إذن للتسجيل من المتصفح."); }
});

/* ----- mentions: @ then a name, and the person hears about it ------------- */
// The list is built from the people this browser already knows, so opening it
// costs no read. A handle is only ever inserted; whether a person exists is
// decided when the comment is sent, from the public usernames collection.
let mentionStart = -1;

// The names come from every handle that exists, not only from the people this
// browser has already seen, so someone who has been quiet can still be named.
// The handles are read once per session; the display names come from the
// profiles already in memory when they are known.
function mentionMatches(q) {
  const me = state.user?.uid;
  const needle = normAr(q || "");
  const seen = new Set();
  const rows = [];
  const add = (uid, username, name) => {
    if (!uid || uid === me || seen.has(uid)) return;
    const u = String(username || "").trim().toLowerCase();
    if (!u) return;
    seen.add(uid);
    const h = normAr(u);
    const n = normAr(name || "");
    let score = -1;
    if (!needle) score = 0;
    else if (h.startsWith(needle)) score = 3;
    else if (n.startsWith(needle)) score = 2;
    else if (h.includes(needle) || n.includes(needle)) score = 1;
    if (score >= 0) rows.push({ id: uid, username: u, name: name || u, score });
  };
  (state.handles || []).forEach((h) => add(h.uid, h.username, state.users[h.uid]?.displayName));
  Object.keys(state.users || {}).forEach((id) => {
    const u = state.users[id] || {};
    if (u.username) add(id, u.username, u.displayName);
  });
  rows.sort((a, b) => b.score - a.score || a.username.localeCompare(b.username));
  return rows.slice(0, 6);
}

// One read, the first time the list is opened in this session. Until it lands
// the list still works from the people already in memory.
function loadHandlesOnce() {
  if (state.handles || state.handlesLoading) return;
  state.handlesLoading = true;
  listHandles().then((rows) => {
    state.handles = rows;
    state.handlesLoading = false;
    const ta = $("#comment-input");
    if (ta && document.activeElement === ta) paintMentions(ta);
  }).catch(() => { state.handlesLoading = false; });
}

function hideMentions() {
  const box = $("#mention-suggest");
  if (box) { box.hidden = true; box.innerHTML = ""; }
  mentionStart = -1;
}

function paintMentions(ta) {
  const box = $("#mention-suggest");
  if (!box || !ta) return;
  const before = ta.value.slice(0, ta.selectionStart);
  const m = before.match(/(^|\s)@([a-z0-9_]*)$/i);
  if (!m) { hideMentions(); return; }
  mentionStart = before.length - m[2].length - 1;
  loadHandlesOnce();
  const rows = mentionMatches(m[2]);
  box.innerHTML = "";
  if (!rows.length) {
    box.append(el("div", "mention-row", "مفيش حد باليوزر ده. تقدر تكتبه كامل بنفسك."));
    box.hidden = false;
    return;
  }
  rows.forEach((r) => {
    const b = el("button", "mention-row");
    b.type = "button";
    b.append(avatarFor(r.id, r.name));
    const col = el("div");
    col.append(el("div", null, r.name));
    col.append(el("div", "mh", "@" + r.username));
    b.append(col);
    b.addEventListener("mousedown", (ev) => ev.preventDefault());
    b.addEventListener("click", () => {
      const ta2 = $("#comment-input");
      if (!ta2 || mentionStart < 0) { hideMentions(); return; }
      const caret = ta2.selectionStart;
      const head = ta2.value.slice(0, mentionStart);
      const tail = ta2.value.slice(caret);
      const insert = "@" + r.username + " ";
      ta2.value = head + insert + tail;
      const pos = head.length + insert.length;
      ta2.focus();
      ta2.setSelectionRange(pos, pos);
      hideMentions();
    });
    box.append(b);
  });
  box.hidden = false;
}

on("#comment-input", "input", () => paintMentions($("#comment-input")));
on("#comment-input", "click", () => paintMentions($("#comment-input")));
on("#comment-input", "blur", () => setTimeout(hideMentions, 200));
on("#comment-input", "keydown", (e) => { if (e.key === "Escape") hideMentions(); });

// A handle written in a comment is resolved when it is sent. One that does not
// exist stays plain text and nobody is notified: the app never announces a
// person it cannot find. Nobody is notified twice for one comment.
async function notifyMentions(body, post, commentId, already) {
  const handles = Array.from(new Set((String(body || "").match(/@([a-z0-9_]{3,20})/gi) || [])
    .map((x) => x.slice(1).toLowerCase())));
  if (!handles.length || !post) return;
  const meName = state.users[state.user?.uid]?.displayName || "";
  for (const h of handles) {
    let uid = null;
    try { uid = await uidForHandle(h); } catch (e) { uid = null; }
    if (!uid || uid === state.user?.uid || already.has(uid)) continue;
    already.add(uid);
    notify(uid, { type: "mention", targetId: post.id + ":" + commentId, postId: post.id,
      postTitle: post.title, commentId, body, actorName: meName }).catch(() => {});
  }
}

on("#comment-form", "submit", async (e) => {
  e.preventDefault();
  const input = $("#comment-input");
  const body = input.value.trim();
  const voice = state.commentVoice || null;
  if (!body && !voice) return;
  const btn = $("#comment-submit");
  btn.disabled = true;
  try {
    const parent = state.replyTo;
    const post = state.post;
    const me = state.users[state.user?.uid]?.displayName || "";
    const commentId = await addComment(state.postId, {
      body,
      parentId: parent?.id || null,
      rootId: parent ? (parent.rootId || parent.id) : null,
      voice
    });
    // Who already heard about this comment, so a mention does not arrive twice.
    const alreadyTold = new Set();
    if (post) {
      // A voice-only comment must not arrive as a blank notification: the
      // person reading it is told it is a recording, and taps through to hear it.
      const payload = {
        postId: post.id, postTitle: post.title, body: body || VOICE_COMMENT_BODY, actorName: me,
        commentId: ""
      };
      if (parent && parent.authorId && parent.authorId !== state.user?.uid && state.users[parent.authorId]) {
        alreadyTold.add(parent.authorId);
        notify(parent.authorId, { ...payload, type: "reply", targetId: parent.id });
      } else if (post.authorId && post.authorId !== state.user?.uid && state.users[post.authorId]) {
        alreadyTold.add(post.authorId);
        notify(post.authorId, { ...payload, type: "comment", targetId: post.id });
      }
      // Everyone following this discussion hears about it too, except the author
      // and the person writing. The list is capped: a notification is a write,
      // and a popular discussion must not turn one comment into hundreds.
      // A person who is named in the comment hears that, not the generic
      // "someone commented" line, so the names go first and the followers hear
      // about it second, minus whoever was already told.
      (async () => {
        await notifyMentions(body, post, commentId, alreadyTold);
        let ids = [];
        try { ids = await postFollowers(post.id, 20); } catch (e) { ids = []; }
        ids.forEach((uid) => {
          if (uid === state.user?.uid || uid === post.authorId || alreadyTold.has(uid)) return;
          notify(uid, { ...payload, type: "postfollow", targetId: post.id }).catch(() => {});
        });
      })().catch(() => {});
    }
    input.value = "";
    cvReset();
    cvStatus("", false);
    state.replyTo = null;
    $("#reply-chip").hidden = true;
    maybeAskPush();
    scheduleRefresh(6000);
  } catch (ex) {
    toast(ex?.message || "التعليق مبعتش");
  } finally {
    btn.disabled = false;
  }
});

/* ----- sources ----- */
function openSources(ids) {
  state.highlight = new Set(ids);
  renderComments();
  const picked = ids.map((id) => state.comments.find((c) => c.id === id)).filter(Boolean);
  const body = $("#source-sheet-body");
  body.innerHTML = "";
  body.append(el("div", "sheet-title", `التعليقات اللي اتبنت عليها النقطة`));
  body.append(el("div", "sheet-sub", `${picked.length} تعليق`));
  picked.forEach((c) => {
    const card = el("div", "source-card");
    card.append(avatarFor(c.authorId, c.authorName));
    const m = el("div", "c-main");
    m.append(el("div", "comment-author", c.authorName || "مستخدم"));
    m.append(el("div", "comment-body", c.body));
    card.append(m);
    body.append(card);
  });
  $("#source-sheet").hidden = false;
  const first = $(".comment.hl");
  if (first) first.scrollIntoView({ behavior: "smooth", block: "center" });
}
on("#source-sheet-close", "click", () => {
  $("#source-sheet").hidden = true;
  state.highlight = new Set();
  renderComments();
});

/* ----- refresh ----- */
let refreshTimer = null;
let retryTimer = null;
function scheduleRefresh(delay = 1500) {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => maybeRefresh(), delay);
}

async function maybeRefresh() {
  if (!state.postId || state.generating) return;
  if (!aiEnabled || state.signedOut) return;
  const count = state.comments.length;
  if (count < MIN_COMMENTS_FOR_SUMMARY) return;
  if (participantCount() < MIN_PARTICIPANTS_FOR_SUMMARY) return;
  const s = state.summary;
  const based = s?.basedOnCount || 0;
  if (count <= based) return;
  // One model call is the expensive thing here, so a large discussion waits for
  // two new comments before paying for another summary, and nothing regenerates
  // more than once a minute.
  // A discussion that lost comments needs a fresh summary too, otherwise the
  // panel keeps describing a discussion that no longer exists.
  const fresh = count - based;
  if (fresh === 0) return;
  const needed = fresh < 0 ? 0 : (count >= 12 ? 2 : 1);
  if (fresh > 0 && fresh < needed) return;
  const age = Date.now() - (s?.generatedAt || 0);
  if (age < 60000) {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => maybeRefresh(), 60000 - age + 500);
    return;
  }
  await runGeneration();
}

async function runGeneration() {
  const postId = state.postId;
  const comments = state.comments.slice();
  state.generating = true;
  renderSummary();
  try {
    await lockSummary(postId);
  } catch {
    state.generating = false;
    renderSummary();
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => maybeRefresh(), 12000);
    return;
  }
  try {
    const result = await generateSummary({
      title: state.post?.title || "",
      body: state.post?.body || "",
      comments
    });
    await saveSummary(postId, {
      data: result, basedOnCount: comments.length,
      generatedAt: result.generatedAt, model: result.model, postId
    });
  } catch (ex) {
    console.error("summary failed", ex);
    await releaseLock(postId).catch(() => {});
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => maybeRefresh(), 30000);
  } finally {
    state.generating = false;
    renderSummary();
  }
}


/* -------------------------------- profile -------------------------------- */
function stopProfileWatch() {
  state.punsubs.forEach((u) => { try { u(); } catch {} });
  state.punsubs = [];
  if (state._photoUnsub) { state._photoUnsub(); state._photoUnsub = null; }
  if (state._coverUnsub) { state._coverUnsub(); state._coverUnsub = null; }
  state._photoKey = null; state._coverKey = null;
}

// Subscribe to the big images only when the descriptor actually changes. The
// feed and comments never touch these; they read the inline thumbnail.
function ensureProfileMedia(u) {
  const photoKey = u?.photo?.path || u?.photo?.inline || "";
  const coverKey = u?.cover?.path || u?.cover?.inline || "";
  if (state._photoKey !== photoKey) {
    state._photoKey = photoKey;
    if (state._photoUnsub) state._photoUnsub();
    state._photoUnsub = storage.watch(u?.photo, (d) => {
      state.profilePhoto = d;
      const av = $("#profile-avatar");
      if (d) { av.textContent = ""; av.style.backgroundImage = `url("${d}")`; }
    });
  }
  if (state._coverKey !== coverKey) {
    state._coverKey = coverKey;
    if (state._coverUnsub) state._coverUnsub();
    state._coverUnsub = storage.watch(u?.cover, (d) => {
      state.profileCover = d;
      $("#profile-cover").style.backgroundImage = d ? `url("${d}")` : "";
    });
  }
}

function openProfile(uid) {
  if (!uid) return;
  stopProfileWatch();
  state.profileUid = uid;
  state.profileUser = null; state.profileLoaded = false; state.profilePosts = [];
  state.profilePhoto = null; state.profileCover = null;
  state.followers = 0; state.following = 0;
  show("profile");
  renderProfile();
  state.punsubs.push(watchUser(uid, (u) => { state.profileUser = u; state.profileLoaded = true; renderProfile(); }));
  state._photoKey = null; state._coverKey = null;
  state._photoUnsub = null; state._coverUnsub = null;
  state.punsubs.push(watchUserPosts(uid, (rows) => { state.profilePosts = rows; renderProfile(); }));
  state.punsubs.push(watchFollowers(uid, (ids) => { state.followers = ids.length; renderProfile(); }));
  state.punsubs.push(watchFollowing(uid, (ids) => { state.following = ids.length; renderProfile(); }));
  if (state.user && state.user.uid !== uid) {
    state.punsubs.push(watchFollowing(state.user.uid, (ids) => {
      state.myFollowing = new Set(ids); renderProfile();
    }));
  }
}

function profilePostCard(d) {
  const card = el("div", "post-card");
  card.setAttribute("role", "button");
  card.tabIndex = 0;
  card.append(el("div", "post-title", d.title));
  if (d.body) card.append(el("div", "post-preview", d.body));
  const meta = el("div", "post-meta");
  meta.append(el("span", null, `${d.commentCount || 0} تعليق`));
  meta.append(el("span", null, "·"));
  meta.append(el("span", null, timeAgo(d.createdAt || d.lastActivityAt)));
  card.append(meta);
  card.addEventListener("click", () => openPost(d.id));
  return card;
}

/* ------------------- a song on a picture, by link only -------------------
// The picture is ours; the music is never hosted here. A person may attach one
// link, YouTube or SoundCloud, and it plays only when tapped. Nothing is
// downloaded, copied or searched for: the link is theirs and stays theirs.
*/
const MUSIC_HOSTS = {
  youtube: ["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be"],
  soundcloud: ["soundcloud.com", "www.soundcloud.com", "m.soundcloud.com", "on.soundcloud.com"]
};

function parseMusicLink(raw) {
  const text = String(raw || "").trim();
  if (!text) return { empty: true };
  let url;
  try { url = new URL(text); } catch { return { error: "اللينك مش صحيح. الصق لينك كامل بيبدأ بـ https://" }; }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return { error: "اللينك مش صحيح. الصق لينك كامل بيبدأ بـ https://" };
  }
  const host = url.hostname.toLowerCase();
  if (MUSIC_HOSTS.youtube.includes(host)) {
    let id = url.searchParams.get("v") || "";
    if (!id) {
      const parts = url.pathname.split("/").filter(Boolean);
      if (host === "youtu.be" && parts[0]) id = parts[0];
      else if (parts[0] === "shorts" && parts[1]) id = parts[1];
      else if (parts[0] === "embed" && parts[1]) id = parts[1];
      else if (parts[0] === "live" && parts[1]) id = parts[1];
    }
    if (!/^[A-Za-z0-9_-]{6,20}$/.test(id)) {
      return { error: "اللينك يوتيوب بس من غير فيديو. افتح الفيديو، دوس مشاركة، وانسخ اللينك." };
    }
    return {
      host: "youtube",
      url: `https://www.youtube.com/watch?v=${id}`,
      // autoplay is safe here: the player is only ever created by a tap.
      embed: `https://www.youtube.com/embed/${id}?rel=0&modestbranding=1&autoplay=1`,
      label: "يوتيوب"
    };
  }
  if (MUSIC_HOSTS.soundcloud.includes(host)) {
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts.length < 2) {
      return { error: "لينك ساوندكلاود لازم يكون لتراك أو قائمة، مش للصفحة الرئيسية." };
    }
    return {
      host: "soundcloud",
      url: url.href,
      embed: `https://w.soundcloud.com/player/?url=${encodeURIComponent(url.href)}&auto_play=false&show_comments=false&hide_related=true&visual=false`,
      label: "ساوندكلاود"
    };
  }
  return { error: `يوتيوب أو ساوندكلاود بس. اللينك ده من ${host} ومش مدعوم.` };
}

function stopProfileMusic() {
  const box = $("#profile-music");
  if (box) { box.innerHTML = ""; box.hidden = true; }
}

// A page colour and a status, both from short lists. Nothing here is free text,
// so a profile cannot become a different app and nothing unexpected can be
// written onto a page other people look at.
const ACCENTS = { violet: "#a78bfa", teal: "#4fd1c5", amber: "#f0b429", rose: "#f472b6", blue: "#60a5fa" };
const STATUS_LABELS = {
  studying: "بيدرس", working: "شغال", travelling: "مسافر",
  looking: "بيدوّر على شغل", resting: "مرتاح", building: "بيبني حاجة"
};

function renderProfileMusic(u) {
  const box = $("#profile-music");
  if (!box) return;
  box.innerHTML = "";
  const m = u && u.music;
  // A song he uploaded is a file: it plays from the card itself, looped, and it
  // stays on the page because it is a profile field, not a story.
  if (m && m.path) {
    box.hidden = false;
    const head = el("div", "music-head");
    head.append(el("span", "music-note", "♪"));
    head.append(el("div", "music-title", "أغنية على الصورة · " + (m.label || "من الملف")));
    const play = el("button", "btn ghost music-play", "شغّل");
    play.type = "button";
    head.append(play);
    box.append(head);
    const audio = document.createElement("audio");
    audio.src = `https://res.cloudinary.com/vf3oiu7u/video/upload/${m.path}`;
    audio.loop = true;
    audio.controls = true;
    audio.style.width = "100%";
    audio.style.marginTop = "8px";
    box.append(audio);
    play.addEventListener("click", () => {
      if (audio.paused) { audio.play().catch(() => {}); play.textContent = "اقفل"; }
      else { audio.pause(); play.textContent = "شغّل"; }
    });
    return;
  }
  if (!m || !m.embed) { box.hidden = true; return; }
  box.hidden = false;
  const head = el("div", "music-head");
  head.append(el("span", "music-note", "♪"));
  head.append(el("div", "music-title", "أغنية على الصورة · " + (m.label || (m.host === "youtube" ? "يوتيوب" : "ساوندكلاود"))));
  const play = el("button", "btn ghost music-play", "شغّل");
  play.type = "button";
  play.setAttribute("aria-label", "تشغيل الأغنية اللي على الصورة");
  head.append(play);
  box.append(head);
  const holder = el("div", "music-frame");
  box.append(holder);
  play.addEventListener("click", () => {
    if (holder.querySelector("iframe")) { holder.innerHTML = ""; play.textContent = "شغّل"; return; }
    const frame = document.createElement("iframe");
    frame.src = m.embed;
    frame.title = "أغنية على صورة الحساب";
    frame.setAttribute("allow", "autoplay; encrypted-media; picture-in-picture");
    frame.setAttribute("loading", "lazy");
    frame.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
    frame.style.border = "0";
    holder.append(frame);
    play.textContent = "اقفل";
  });
}

function renderProfile() {
  const u = state.profileUser || {};
  const isMe = Boolean(state.user && state.user.uid === state.profileUid);
  const missing = state.profileLoaded && !state.profileUser;
  $("#profile-name").textContent = missing ? "حساب محذوف" : (u.displayName || "…");
  $("#profile-handle").textContent = missing ? "" : (u.username ? "@" + u.username : "");
  // The page colour and the status line, on the person's own page.
  const nm = $("#profile-name");
  if (nm) nm.style.color = (!missing && ACCENTS[u.accent]) ? ACCENTS[u.accent] : "";
  const stChip = $("#profile-status");
  if (stChip) {
    const label = (!missing && STATUS_LABELS[u.status]) ? STATUS_LABELS[u.status] : "";
    stChip.textContent = label;
    stChip.hidden = !label;
    stChip.style.borderColor = (!missing && ACCENTS[u.accent]) ? ACCENTS[u.accent] : "";
  }
  $("#profile-bio").textContent = missing
    ? "الحساب ده مش موجود أو اتشال. نقاشاته لسه هنا."
    : (u.bio || "");

  const av = $("#profile-avatar");
  const pic = state.profilePhoto || storage.thumbOf(u);
  if (pic) { av.textContent = ""; av.style.backgroundImage = `url("${pic}")`; }
  else {
    av.textContent = (u.displayName || "؟").trim()[0] || "؟";
    av.style.backgroundImage = "none";
  }
  ensureProfileMedia(u);
  const cov = $("#profile-cover");
  cov.style.backgroundImage = state.profileCover ? `url("${state.profileCover}")` : "";
  renderProfileMusic(missing ? null : u);

  const stats = $("#profile-stats");
  stats.innerHTML = "";
  const mk = (n, label) => { const s = el("div", "stat"); s.append(el("b", null, String(n)), el("span", null, label)); return s; };
  stats.append(mk(state.profilePosts.length, "نقاش"), mk(state.followers, "متابع"), mk(state.following, "يتابع"));

  const action = $("#profile-action");
  action.hidden = missing;
  const settingsBtn = $("#profile-settings");
  if (settingsBtn) settingsBtn.hidden = !(isMe && state.user);
  if (!state.user) {
    action.textContent = "سجّل دخولك عشان تتابع";
    action.className = "btn";
    action.onclick = () => show("auth");
  } else if (isMe) {
    const sb = $("#profile-settings");
    if (sb) sb.hidden = false;
    action.textContent = "تعديل الحساب";
    action.className = "btn ghost";
    action.onclick = openEdit;
  } else {
    const following = state.myFollowing.has(state.profileUid);
    action.textContent = following ? "إلغاء المتابعة" : "متابعة";
    action.className = following ? "btn ghost" : "btn";
    action.onclick = async () => {
      action.disabled = true;
      try {
        await setFollow(state.profileUid, !following);
        if (!following && state.users[state.profileUid]) {
          notify(state.profileUid, {
            type: "follow", targetId: state.profileUid, actorName: state.users[state.user.uid]?.displayName || ""
          });
        }
      }
      catch (ex) { console.error(ex); toast(ex?.message || "مش عارف"); }
      finally { action.disabled = false; }
    };
  }

  if (!isMe && state.user) {
    const rp = el("button", "report-link", "إبلاغ عن الحساب");
    rp.type = "button";
    rp.addEventListener("click", () => openReport({
      targetType: "profile", targetId: state.profileUid, targetOwnerId: state.profileUid,
      label: "إبلاغ عن " + ((state.profileUser && state.profileUser.displayName) || "حساب")
    }));
    stats.append(rp);
  }

  if (isMe) {
    const out = el("button", "link-btn", "تسجيل الخروج");
    out.type = "button";
    out.style.margin = "10px 4px 0";
    out.addEventListener("click", async () => { stopProfileWatch(); stopWatching(); await signOutUser(); });
    stats.append(out);
  }

  const list = $("#profile-posts");
  list.innerHTML = "";
  if (!state.profilePosts.length) list.append(el("div", "profile-empty", "مفيش نقاشات من الحساب ده لسه. أول نقاش بيكتبه هيظهر هنا."));
  state.profilePosts.forEach((d) => list.append(profilePostCard(d)));
}

on("#profile-back", "click", () => { stopProfileWatch(); show("feed"); });

/* --------------------------------- editing ------------------------------- */
function openEdit() {
  if (!state.user) { show("auth"); return; }
  const u = state.users[state.user.uid] || {};
  $("#edit-name").value = u.displayName || state.user.displayName || "";
  $("#edit-username").value = u.username || "";
  $("#edit-bio").value = u.bio || "";
  state.editAccent = u.accent || "";
  state.editStatus = u.status || "";
  drawAccentRow();
  if ($("#edit-status")) $("#edit-status").value = state.editStatus;
  const mf = $("#edit-music");
  if (mf) mf.value = (u.music && u.music.url) || "";
  const mm = $("#edit-music-status");
  if (mm) { mm.textContent = ""; mm.className = "img-status"; }
  state.editPhoto = null; state.editCover = null;
  const st = $("#edit-img-status");
  st.textContent = ""; st.className = "img-status";
  const av = $("#edit-avatar");
  const pic = state.profilePhoto || storage.thumbOf(u);
  if (pic) { av.textContent = ""; av.style.backgroundImage = `url("${pic}")`; }
  else { av.textContent = (u.displayName || "؟")[0]; av.style.backgroundImage = "none"; }
  $("#edit-error").textContent = "";
  $("#edit-modal").hidden = false;
}
on("#edit-cancel", "click", () => { $("#edit-modal").hidden = true; });

async function handlePick(input, kind) {
  const file = input.files?.[0];
  if (!file) return;
  const st = $("#edit-img-status");
  st.className = "img-status";
  st.textContent = "بنجهّز الصورة…";
  try {
    const res = await storage.preview(file, kind);
    const limit = storage.LIMITS[kind];
    if (!res.dataUrl || res.bytes > limit.maxBytes) {
      st.className = "img-status bad";
      st.textContent = `الصورة كبيرة أوي حتى بعد الضغط (${Math.round(res.bytes / 1024)} كيلوبايت) والحد ${limit.label}. جرّب صورة أبسط.`;
      return;
    }
    if (kind === "photo") {
      state.editPhoto = file;
      const av = $("#edit-avatar");
      av.textContent = ""; av.style.backgroundImage = `url("${res.dataUrl}")`;
    } else {
      state.editCover = file;
    }
    st.className = "img-status ok";
    st.textContent = `${kind === "photo" ? "صورة البروفايل" : "صورة الغلاف"}: ${res.width}×${res.height} · ${Math.round(res.bytes / 1024)} كيلوبايت · جودة ${Math.round(res.quality * 100)}٪ من الحد ${limit.label}.`;
  } catch {
    st.className = "img-status bad";
    st.textContent = "مش عارف أقرا الصورة دي.";
  }
}
const musicField = $("#edit-music");
if (musicField) {
  const check = () => {
    const st = $("#edit-music-status");
    if (!st) return;
    const res = parseMusicLink(musicField.value);
    if (res.empty) { st.textContent = "من غير أغنية."; st.className = "img-status"; return; }
    if (res.error) { st.textContent = res.error; st.className = "img-status bad"; return; }
    st.textContent = `تمام: ${res.label} — ${res.url}`;
    st.className = "img-status ok";
  };
  musicField.addEventListener("blur", check);
  musicField.addEventListener("input", () => {
    const st = $("#edit-music-status");
    if (st && st.classList.contains("bad")) { st.textContent = ""; st.className = "img-status"; }
  });
}

on("#edit-photo-file", "change", (e) => handlePick(e.target, "photo"));
on("#edit-cover-file", "change", (e) => handlePick(e.target, "cover"));

on("#edit-status", "change", () => { state.editStatus = $("#edit-status").value || ""; });

function drawAccentRow() {
  const row = $("#edit-accent-row");
  if (!row) return;
  row.innerHTML = "";
  const none = el("button", "ff-chip" + (!state.editAccent ? " on" : ""), "من غير لون");
  none.type = "button";
  none.addEventListener("click", () => { state.editAccent = ""; drawAccentRow(); });
  row.append(none);
  Object.entries(ACCENTS).forEach(([key, hex]) => {
    const b = el("button", "ff-chip" + (state.editAccent === key ? " on" : ""), "");
    b.type = "button";
    b.setAttribute("aria-label", "لون " + key);
    b.style.background = hex;
    b.style.width = "30px";
    b.style.height = "30px";
    b.style.padding = "0";
    b.addEventListener("click", () => { state.editAccent = key; drawAccentRow(); });
    row.append(b);
  });
}

on("#edit-save", "click", async () => {
  if (!state.user) return;
  const uid = state.user.uid;
  const name = $("#edit-name").value.trim();
  const handle = $("#edit-username").value.trim().toLowerCase().replace(/^@/, "");
  const bio = $("#edit-bio").value.trim();
  const err = $("#edit-error");
  err.textContent = "";
  if (name.length < 2) { err.textContent = "الاسم لازم حرفين على الأقل."; return; }
  if (handle && !/^[a-z0-9_]{3,20}$/.test(handle)) {
    err.textContent = "اسم المستخدم: حروف إنجليزية صغيرة وأرقام و _ ، من ٣ لـ ٢٠ حرف.";
    return;
  }
  const btn = $("#edit-save");
  btn.disabled = true;
  try {
    const current = state.users[uid] || {};
    const previous = (current.username || "").trim();
    // The claim document decides ownership, so this is safe to repeat: it only
    // fails when the handle genuinely belongs to someone else.
    if (handle) {
      try {
        await claimUsername(handle);
      } catch (ex) {
        if (ex.code === "username-taken") { err.textContent = "اسم المستخدم ده محجوز، جرّب غيره."; return; }
        throw ex;
      }
    }
    const fields = {
      displayName: name, bio, username: handle || "",
      accent: state.editAccent || "", status: state.editStatus || ""
    };
    // A bad link is refused with a reason, never quietly dropped.
    const musicInput = $("#edit-music");
    if (musicInput) {
      const res = parseMusicLink(musicInput.value);
      if (res.error) {
        // One message, next to the field it belongs to. Saying it twice, once
        // inline and once at the bottom, reads like two different problems.
        const st = $("#edit-music-status");
        if (st) { st.textContent = res.error; st.className = "img-status bad"; }
        if (st && st.scrollIntoView) st.scrollIntoView({ block: "center" });
        return;
      }
      fields.music = res.empty ? null : { url: res.url, host: res.host, label: res.label, embed: res.embed };
    }
    if (state.editPhoto) {
      const pic = await storage.putProfilePhoto(uid, state.editPhoto);
      fields.photo = pic.photo;
      fields.thumb = pic.thumb;
    }
    if (state.editCover) fields.cover = await storage.put(uid, "cover", state.editCover);
    await updateProfileFields(uid, fields);
    if (previous && previous !== handle) {
      try { await releaseUsername(previous); } catch (e) { console.warn("old handle kept", e); }
    }
    await setAuthName(name);
    $("#edit-modal").hidden = true;
    if (state.profileUid === uid) renderProfile();
    renderFeed();
  } catch (ex) {
    err.textContent = ex?.message || "الحفظ فشل، جرّب تاني.";
  } finally {
    btn.disabled = false;
  }
});

/* ------------------------------ notifications ---------------------------- */
function notifText(n) {
  const who = n.actorName || "حد";
  if (n.type === "like") return `${who} عمل لايك على نقاشك${n.postTitle ? ": " + n.postTitle : ""}`;
  if (n.type === "comment") return `${who} علّق على نقاشك${n.postTitle ? ": " + n.postTitle : ""}`;
  if (n.type === "reply") return `${who} رد على تعليقك`;
  if (n.type === "postfollow") return `${who} علّق على نقاش بتتابعه${n.postTitle ? ": " + n.postTitle : ""}`;
  if (n.type === "mention") return `${who} ذكرك في تعليق${n.postTitle ? ": " + n.postTitle : ""}`;
  if (n.type === "follow") return `${who} بقى يتابعك`;
  return "تنبيه";
}

function renderBell() {
  const bell = $("#bell");
  bell.hidden = state.signedOut;
  const c = $("#bell-count");
  if (state.unread > 0) { c.hidden = false; c.textContent = state.unread > 9 ? "9+" : String(state.unread); }
  else c.hidden = true;
}

function renderNotif() {
  const list = $("#notif-list");
  list.innerHTML = "";
  if (!state.notifications.length) {
    list.append(el("div", "empty", "مفيش تنبيهات لسه. أول ما حد يعمل لايك أو يعلّق أو يتابعك هتلاقيه هنا."));
    return;
  }
  state.notifications.forEach((n) => {
    const row = el("div", "notif" + (n.read ? "" : " unread"));
    row.append(avatarFor(n.actorId, n.actorName));
    const body = el("div", "notif-body");
    body.append(el("div", "notif-text", notifText(n)));
    body.append(el("div", "notif-time", timeAgo(n.createdAt)));
    row.append(body);
    row.addEventListener("click", () => openNotif(n));
    list.append(row);
  });
}

async function openNotif(n) {
  if (!state.user) return;
  if (!n.read) { try { await markNotificationRead(state.user.uid, n.id); } catch (e) { console.error(e); } }
  if (n.type === "follow") { openProfile(n.actorId); return; }
  if (n.postId) { openPost(n.postId); return; }
  show("feed");
}

function watchMyNotifications() {
  if (state.notifUnsub) { state.notifUnsub(); state.notifUnsub = null; }
  if (!state.user) { state.notifications = []; state.unread = 0; renderBell(); return; }
  state.notifUnsub = watchNotifications(state.user.uid, (rows) => {
    // One sound per arrival, not one per row: a batch of three that landed
    // together is still one thing to notice.
    const fresh = state.notifBase
      ? rows.filter((r) => !r.read && !state.seenNotifs.has(r.id))
      : [];
    rows.forEach((r) => state.seenNotifs.add(r.id));
    state.notifBase = true;
    if (fresh.length && document.visibilityState === "visible") playChime();
    state.notifications = rows;
    state.unread = rows.filter((r) => !r.read).length;
    renderBell();
    if (state.screen === "notif") renderNotif();
  });
}

on("#bell", "click", () => {
  if (!state.user) { show("auth"); return; }
  show("notif");
  renderNotif();
});
on("#notif-back", "click", () => show("feed"));

// edit the discussion you own
on("#edit-post-cancel", "click", () => { $("#edit-post-modal").hidden = true; });
on("#edit-post-form", "submit", async (e) => {
  e.preventDefault();
  const title = $("#edit-post-title").value.trim();
  const body = $("#edit-post-body").value.trim();
  const err = $("#edit-post-error");
  err.textContent = "";
  if (title.length < 3) { err.textContent = "العنوان قصير أوي."; return; }
  const btn = $("#edit-post-save");
  btn.disabled = true;
  try {
    await editPost(state.postId, { title, body });
    $("#edit-post-modal").hidden = true;
  } catch (ex) {
    err.textContent = ex?.message || "التعديل فشل";
  } finally { btn.disabled = false; }
});

/* ------------------------- what the feed shows --------------------------- */
// Three separate things decide what appears, and each says so when it hides
// something: the tab at the top, the person's own word list, and the calm
// filter. None of them deletes anything; every hidden item can be opened.
const BLOCKED_WORDS_MAX = 40;

// Arabic spelling drifts: أ إ آ ا, ى ي, ة ه and the short vowels are the same
// word to a reader, so a word list has to see them as the same word too.
function normalizeAr(t) {
  return String(t || "")
    .toLowerCase()
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[\u064B-\u0652]/g, "");
}

function blockedWords() {
  const raw = (state.prefs && state.prefs.blockedWords) || [];
  return raw.map((w) => String(w || "").trim()).filter(Boolean);
}

function matchesWords(item, words) {
  if (!words.length) return false;
  const hay = normalizeAr((item.title || "") + " " + (item.body || ""));
  return words.some((w) => hay.includes(normalizeAr(w)));
}

// A short, fixed list, in the open. This is the whole signal: a word match, and
// the app says that in the settings and next to anything it hides.
const TOXIC_WORDS = [
  "غبي", "اغبياء", "حمار", "حقير", "تافه", "قذر", "متخلف", "فاشل", "خول",
  "شرموط", "عرص", "كلب", "حيوان", "اقتلك", "هقتلك", "اموتك", "وسخ", "زبالة"
];
function isToxic(text) {
  const hay = normalizeAr(text);
  return TOXIC_WORDS.some((w) => hay.includes(normalizeAr(w)));
}

function feedMatches(d, ff) {
  const following = state.myFollowing instanceof Set ? state.myFollowing : new Set();
  if (ff === "friends") return following.has(d.authorId);
  if (ff === "communities") return Boolean(d.communityId);
  if (ff === "suggested") return !d.communityId && !following.has(d.authorId);
  return true;
}

on("#feed-filters", "click", (e) => {
  const b = e.target.closest(".ff-chip");
  if (!b) return;
  state.feedFilter = b.dataset.ff || "all";
  state.session = null;
  renderFeed();
});

on("#c-type-filters", "click", (e) => {
  const b = e.target.closest(".ff-chip");
  if (!b) return;
  state.communityType = b.dataset.ct || "all";
  renderCommunity();
});

/* ------------------- a session that has an end --------------------------- */
// He asked for a list that finishes instead of a feed that never does. The
// person says how long and what they are after; the app builds a short list,
// shows it as one session, and puts a "خلصت" button at the top of it.
const MOOD_WORDS = {
  laugh: ["ضحك", "نكتة", "كوميدي", "فكاهة", "مضحك", "هزار", "ضحكه"],
  learn: ["تعلم", "اتعلم", "درس", "شرح", "كورس", "مذاكرة", "تعليم", "مهارة", "ازاي"],
  news: ["خبر", "اخبار", "عاجل", "تصريح", "قرار", "حكومة", "اقتصاد", "مباراة", "النهارده"]
};

function feedSessionFor(minutes, mood) {
  const pool = state.discussions.filter((d) => !d.hidden);
  const words = MOOD_WORDS[mood] || null;
  let scored = pool;
  if (words) {
    const hit = pool.filter((d) => words.some((w) => normalizeAr((d.title || "") + " " + (d.body || "")).includes(normalizeAr(w))));
    if (hit.length) scored = hit;
  }
  const n = Math.max(1, Math.min(scored.length, Math.round(Number(minutes) / 3)));
  return scored.slice(0, n).map((d) => d.id);
}

function startFeedSession(minutes, mood) {
  const ids = feedSessionFor(minutes, mood);
  if (!ids.length) { toast("مفيش نقاشات كفاية دلوقتي. جرّب بعد شوية."); return; }
  state.session = { minutes, mood, ids };
  renderFeed();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function feedSessionCard() {
  const s = state.session;
  if (s && s.ids) {
    const head = el("div", "session-head");
    head.append(el("span", null, `جلسة ${s.minutes} دقيقة · ${s.ids.length} نقاش · بتخلص لوحدها`));
    const end = el("button", "btn ghost", "خلصت");
    end.type = "button";
    end.addEventListener("click", () => {
      state.session = null;
      toast("تمام. الجلسة خلصت.");
      renderFeed();
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
    head.append(end);
    return head;
  }
  if (state.signedOut) return null;
  const box = el("div", "session-card");
  box.append(el("div", "h", "عندك كام دقيقة؟ اختار، ونجهزلك قائمة تخلص لوحدها."));
  const mins = el("div", "session-row");
  [10, 20, 30].forEach((m) => {
    const b = el("button", "ff-chip", `${m} دقيقة`);
    b.type = "button";
    b.addEventListener("click", () => startFeedSession(m, state.sessionMood || "any"));
    mins.append(b);
  });
  box.append(mins);
  const moods = el("div", "session-row");
  [["laugh", "أضحك"], ["learn", "أتعلم"], ["news", "أخبار"], ["any", "أي حاجة"]].forEach(([k, label]) => {
    const b = el("button", "ff-chip" + ((state.sessionMood || "any") === k ? " on" : ""), label);
    b.type = "button";
    b.addEventListener("click", () => { state.sessionMood = k; renderFeed(); });
    moods.append(b);
  });
  box.append(moods);
  return box;
}

/* ------------------------------- first run ------------------------------- */
// Three short screens, once, and skippable with one tap. Nothing in them shows
// activity that does not exist: they describe what the app does, and the third
// one points at the daily question that is actually on the feed.
const WELCOME = [
  {
    kicker: "إيكو · من WASLA",
    title: "نقاشات بتتلخص",
    text: "افتح نقاش، والناس ترد. إيكو يجمّع الآراء المتشابهة، ويوريك نقاط الاتفاق والاختلاف، وكل نقطة مربوطة بالتعليق اللي قالها."
  },
  {
    kicker: "كل يوم",
    title: "سؤال النهارده",
    text: "في أول الصفحة سؤال جديد كل يوم. ترد عليه وتشوف رأي الناس، ولو مش عايز تشارك تقدر تقرا بس."
  },
  {
    kicker: "ابدأ",
    title: "سجّل دخولك أو اتفرج",
    text: "تقدر تقرا كزائر. عشان تنشر أو تعلّق، سجّل دخولك بالإيميل أو بجوجل. تقدر تخطّى الشرح ده في أي وقت."
  }
];

function welcomeStep(i) {
  const box = $("#welcome");
  if (!box) return;
  const step = WELCOME[i];
  const host = $("#welcome-step");
  host.innerHTML = "";
  host.append(el("div", "welcome-kicker", step.kicker));
  host.append(el("h2", "welcome-title", step.title));
  host.append(el("p", "welcome-text", step.text));
  const dots = $("#welcome-dots");
  if (dots) [...dots.children].forEach((d, n) => d.classList.toggle("on", n === i));
  const next = $("#welcome-next");
  if (next) next.textContent = i === WELCOME.length - 1 ? "يلا بينا" : "التالي";
  box.dataset.step = String(i);
}

function closeWelcome() {
  const box = $("#welcome");
  if (box) box.hidden = true;
  try { localStorage.setItem("echo_welcome", "1"); } catch (e) {}
}

on("#welcome-skip", "click", closeWelcome);
on("#welcome-next", "click", () => {
  const box = $("#welcome");
  const i = Number(box?.dataset.step || 0);
  if (i >= WELCOME.length - 1) { closeWelcome(); return; }
  welcomeStep(i + 1);
});

function maybeWelcome() {
  let seen = null;
  try { seen = localStorage.getItem("echo_welcome"); } catch (e) {}
  if (seen) return;
  const box = $("#welcome");
  if (!box) return;
  welcomeStep(0);
  box.hidden = false;
}

/* --------------------------------- boot --------------------------------- */
// The opening mark is decoration, never a gate: it goes as soon as the first
// frame is ready, and is removed on a hard 700ms cap whatever happens.
function hideSplash() {
  const s = $("#splash");
  if (!s || s.classList.contains("gone")) return;
  s.classList.add("gone");
  setTimeout(() => s.remove(), 400);
}
requestAnimationFrame(() => requestAnimationFrame(hideSplash));
setTimeout(hideSplash, 700);

// The chime waits for the first interaction, and a page that was in the
// background does not replay what it missed when it comes back: the watchers
// have already recorded those, so returning is silent.
initSound();
loadDaily();
maybeWelcome();

// A capsule link. It is read from the address, so a capsule can be shared
// without ever being listed anywhere.
if (location.hash && location.hash.indexOf("#c=") === 0) {
  setTimeout(() => openCapsuleLink(location.hash.slice(3)), 1500);
}
// A capsule link pasted into the address bar of a page that is already open
// only changes the hash, and a hash change reloads nothing. Without this the
// link looks dead to anyone who was already on the site.
window.addEventListener("hashchange", () => {
  if (location.hash.indexOf("#c=") === 0) openCapsuleLink(location.hash.slice(3));
});

// A Google redirect lands back here with the credential waiting. It is read once,
// and a failure is shown on the sign-in screen rather than swallowed.
finishGoogleRedirect().then((user) => {
  // A Google re-auth for account deletion comes back through a redirect when
  // the popup was blocked. The person already ticked the box, and the sign-in
  // succeeded, so the flow continues where it stopped. If the session has not
  // landed yet it waits a moment for it, and gives up rather than guessing.
  let pending = null;
  try { pending = localStorage.getItem(DELETE_AFTER_GOOGLE); } catch {}
  if (!pending) return;
  if (user && user.uid !== pending) {
    try { localStorage.removeItem(DELETE_AFTER_GOOGLE); } catch {}
    const note = $("#auth-google-note");
    if (note) { note.hidden = false; note.textContent = "الحساب اللي اخترته مش نفس حساب إيكو. اختار نفس الحساب."; }
    return;
  }
  let tries = 0;
  const resume = () => {
    if (!state.user || state.user.uid !== pending) {
      if (tries++ < 20) { setTimeout(resume, 400); return; }
      return;
    }
    try { localStorage.removeItem(DELETE_AFTER_GOOGLE); } catch {}
    const mod = $("#delete-modal");
    const ack = $("#delete-ack");
    const cbtn = $("#delete-confirm");
    if (ack) ack.checked = true;
    if (cbtn) cbtn.disabled = false;
    if (mod) mod.hidden = false;
    runAccountDeletion();
  };
  resume();
}).catch((ex) => {
  try { localStorage.removeItem(DELETE_AFTER_GOOGLE); } catch {}
  const note = $("#auth-google-note");
  if (note) { note.hidden = false; note.textContent = "جوجل رجع من غير ما يكمّل الدخول. جرّب تاني."; }
  console.warn("google redirect:", ex && ex.code);
});

// The worker is registered on every load so a phone that already allowed
// notifications keeps receiving them. Registering it does nothing else: it
// caches nothing, so it cannot serve an old copy of the app.
pushModule().then((p) => {
  if (!p) return;
  p.register();
  const show = (m) => { if (m && m.body) toast(`${m.title} · ${m.body}`, 6000); };
  p.onWorkerMessage(show);
  p.onForeground(show);
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  state.notifBase = true;
  if (state.user) {
    state.lastUnreadMsgs = state.dms.reduce((n, c) => n + ((c.unread && c.unread[state.user?.uid]) || 0), 0);
  }
});

// A notification carries the thing it is about: ?post=<id> opens that
// discussion, ?dm=<uid> opens that conversation. Without this a push can only
// open the home feed, which is most of the way to useless.
const deep = new URLSearchParams(location.search);
const deepPost = deep.get("post");
const deepDm = deep.get("dm");

watchAuth((user) => {
  state.user = user;
  state.signedOut = !user;
  // A different person starts with a clean slate: their first snapshot is the
  // baseline, not a pile of new notifications to chime about.
  state.seenNotifs = new Set();
  state.notifBase = false;
  state.lastUnreadMsgs = null;
  stopWatching();
  if (!user) $("#auth-form").reset();
  show("feed");
  // Once per page load, and only when the app is not already showing it.
  if (!state.deepDone) {
    state.deepDone = true;
    if (deepPost) openPost(deepPost);
    else if (deepDm && user) openChat(deepDm);
  }
  state.unsubs.push(watchDiscussions((rows, err) => {
    if (err) { console.error(err); return; }
    state.discussions = rows;
    renderFeed();
  }));
  watchMyNotifications();
  startDmWatcher();
  renderBell();
  state.unsubs.push(watchCommunities((rows) => { state.communities = rows; if (state.screen === "communities") renderCommunities(); }));
  state.unsubs.push(watchStories((rows) => { state.stories = rows; renderStories(); }));
  state.unsubs.push(watchRooms((rows) => { state.rooms = rows; if (state.screen === "rooms") renderRooms(); }));
  if (user) {
    startMySession();
    renderVerifyBanner();
    state.unsubs.push(watchSessions(user.uid, (rows) => {
      state.sessions = rows;
      if (state.screen === "settings") renderSessions();
    }));
    state.unsubs.push(watchBookmarks(user.uid, (rows) => {
      state.bookmarks = new Set(rows.map((r) => r.id));
      if (state.screen === "saved") renderSaved();
    }));
    state.unsubs.push(watchPrefs(user.uid, (p) => {
      state.prefs = p || {};
      applyPrefs();
      if (state.screen === "settings") renderSettings();
      // A phone that already said yes keeps its token fresh without being
      // asked anything: tokens can rotate, and a stale one is a silent loss.
      if (state.prefs.push && !state.pushRefreshed) {
        state.pushRefreshed = true;
        pushModule().then((m) => m && m.enable({ quiet: true }));
      }
    }));
  } else {
    state.bookmarks = new Set();
    state.prefs = {};
    state.sessions = [];
    state.sessionId = null;
    if (state.sessionTimer) { clearInterval(state.sessionTimer); state.sessionTimer = null; }
    if (state.mySessionUnsub) { try { state.mySessionUnsub(); } catch {} state.mySessionUnsub = null; }
    renderVerifyBanner();
  }
  state.unsubs.push(watchUsers((map) => {
    state.users = map;
    renderFeed();
    if (state.screen === "post") { renderComments(); renderSources(); }
    if (state.screen === "profile") renderProfile();
  }));
  // Moderation is a property of who is signed in, decided once per session.
  // This callback also runs on sign-out, where there is no user at all, so
  // everything below is guarded rather than assuming one.
  checkOwner();
  if (state.suspUnsub) { try { state.suspUnsub(); } catch {} state.suspUnsub = null; }
  if (state.user) {
    state.suspUnsub = watchSuspended(state.user.uid, (s) => { state.suspended = s; renderSuspension(); });
  } else {
    state.suspended = null;
  }
  renderSuspension();
});

/* ======================= stage C: saved discussions and polls ============= */
function bookmarkButton(post) {
  const on = state.bookmarks.has(post.id);
  const b = el("button", "bookmark-btn" + (on ? " on" : ""));
  b.type = "button";
  b.innerHTML = SVG(on ? ICON.bookmarkFilled : ICON.bookmark, 15);
  b.setAttribute("aria-pressed", on ? "true" : "false");
  b.setAttribute("aria-label", on ? "شيل النقاش من المحفوظات" : "احفظ النقاش في المحفوظات");
  b.title = on ? "شيل من المحفوظات" : "احفظ";
  b.addEventListener("click", async (e) => {
    e.stopPropagation();
    if (state.signedOut) { show("auth"); return; }
    b.disabled = true;
    const next = !state.bookmarks.has(post.id);
    try {
      await setBookmark(post.id, next);
      if (next) state.bookmarks.add(post.id); else state.bookmarks.delete(post.id);
      b.classList.toggle("on", next);
      b.innerHTML = SVG(next ? ICON.bookmarkFilled : ICON.bookmark, 15);
      b.setAttribute("aria-pressed", next ? "true" : "false");
      b.setAttribute("aria-label", next ? "شيل النقاش من المحفوظات" : "احفظ النقاش في المحفوظات");
      if (state.screen === "saved") openSaved();
    } catch (ex) {
      toast(ex?.message || "مش عارف أحفظ دلوقتي");
    } finally { b.disabled = false; }
  });
  return b;
}

function pollView(post) {
  const box = el("div", "poll-box");
  const opts = (post.poll && post.poll.options) || [];
  const counts = new Array(opts.length).fill(0);
  state.votes.forEach((v) => {
    const i = Number(v.optionIndex);
    if (Number.isInteger(i) && i >= 0 && i < counts.length) counts[i]++;
  });
  const total = counts.reduce((a, b) => a + b, 0);
  const mine = state.user ? state.votes.find((v) => v.uid === state.user.uid) : null;
  box.append(el("div", "poll-title", "استطلاع رأي · صوت واحد لكل واحد، وتقدر تغيّره"));
  opts.forEach((text, i) => {
    const pct = total ? Math.round((counts[i] / total) * 100) : 0;
    const row = el("button", "poll-opt" + (mine && Number(mine.optionIndex) === i ? " mine" : ""));
    row.type = "button";
    row.setAttribute("aria-label", `${text}: ${counts[i]} صوت، ${pct}%`);
    row.append(el("span", "poll-bar"));
    row.lastChild.style.width = pct + "%";
    row.append(el("span", "poll-label", text));
    row.append(el("span", "poll-num", `${counts[i]} · ${pct}%`));
    row.addEventListener("click", async () => {
      if (state.signedOut) { show("auth"); return; }
      if (state.suspended) return;
      row.disabled = true;
      try { await castVote(post.id, i); } catch (ex) { toast(ex?.message || "الصوت مامشيش"); }
      finally { row.disabled = false; }
    });
    box.append(row);
  });
  box.append(el("div", "poll-note",
    `مجموع اللي صوّتوا: ${total}. النتيجة دي بتعبّر عن المشاركين بس، مش حكم على الصح والغلط.`));
  return box;
}

function renderPoll() {
  const box = $("#poll-box");
  if (!box) return;
  box.innerHTML = "";
  const p = state.post;
  if (!p || p.kind !== "poll" || !p.poll || !(p.poll.options || []).length) { box.hidden = true; return; }
  box.hidden = false;
  box.append(pollView(p));
  // the options are drawn as a plain block, so the box itself carries no border
  box.className = "poll-host";
}

function openSaved() {
  if (state.screen && state.screen !== "saved") state.savedBack = state.screen;
  show("saved");
  renderSaved();
  fetchPostsByIds([...state.bookmarks]).then((rows) => { state.savedPosts = rows; if (state.screen === "saved") renderSaved(); });
}

function renderSaved() {
  const list = $("#saved-list");
  if (!list) return;
  list.innerHTML = "";
  if (!state.user) { list.append(el("div", "empty", "سجّل دخولك عشان تحفظ نقاشات.")); return; }
  const rows = state.savedPosts.filter((p) => state.bookmarks.has(p.id));
  if (!rows.length) {
    list.append(el("div", "empty", "مفيش حاجة محفوظة لسه."));
    list.append(el("div", "empty", "أي نقاش تحب ترجع له، دوس علامة الحفظ اللي جنبه، وهتلاقيه هنا ومحدش غيرك بيشوفه."));
    return;
  }
  rows.forEach((d) => {
    const card = el("div", "post-card");
    card.setAttribute("role", "button");
    card.tabIndex = 0;
    card.append(el("div", "post-title", d.title || ""));
    if (d.body) card.append(el("div", "post-preview", d.body));
    const meta = el("div", "post-meta");
    meta.append(el("span", null, `${d.commentCount || 0} تعليق`));
    meta.append(el("span", null, "·"));
    meta.append(el("span", null, timeAgo(d.lastActivityAt)));
    meta.append(bookmarkButton(d));
    card.append(meta);
    card.addEventListener("click", () => openPost(d.id));
    list.append(card);
  });
}

/* ======================= stage D: explore ================================ */
const STOP_AR = new Set(["هل", "في", "من", "على", "عن", "إيه", "ايه", "ولا", "أو", "او", "مع", "بس",
  "اللي", "التي", "الذي", "ده", "دي", "هو", "هي", "كل", "بعد", "قبل", "لحد", "إلى", "الى", "ما", "لا",
  "نعم", "أنا", "انا", "إحنا", "احنا", "هت", "كان", "كانت", "يكون", "مش", "أكتر", "اكتر", "أول", "اول"]);

function openExplore() {
  show("explore");
  renderExplore();
}

function renderExplore() {
  const box = $("#explore-body");
  if (!box) return;
  box.innerHTML = "";
  const posts = state.discussions.filter((d) => !d.hidden);
  const head = (t) => box.append(el("div", "explore-h", t));

  head("الأكتر نقاشاً");
  const most = [...posts].sort((a, b) => (b.commentCount || 0) - (a.commentCount || 0)).slice(0, 5);
  if (!most.length) {
    box.append(el("div", "empty", "مفيش حاجة نستكشفها لسه."));
    box.append(el("div", "empty", "أول ما يبقى فيه نقاشات، هتلاقي هنا الأكتر كلام، والمواضيع اللي بتتكرر، والمجتمعات اللي بتكبر."));
  }
  most.forEach((d) => {
    const row = el("button", "explore-row");
    row.type = "button";
    row.append(el("span", null, d.title || ""));
    row.append(el("span", "num", `${d.commentCount || 0} تعليق`));
    row.addEventListener("click", () => openPost(d.id));
    box.append(row);
  });

  head("الأكتر إعجاباً");
  const loved = [...posts].sort((a, b) => (b.likeCount || 0) - (a.likeCount || 0)).slice(0, 5);
  if (!loved.length || !loved[0].likeCount) box.append(el("div", "empty", "لسه محدش عمل إعجاب."));
  else loved.forEach((d) => {
    const row = el("button", "explore-row");
    row.type = "button";
    row.append(el("span", null, d.title || ""));
    row.append(el("span", "num", `${d.likeCount || 0} إعجاب`));
    row.addEventListener("click", () => openPost(d.id));
    box.append(row);
  });

  head("مواضيع بتتكرر");
  const counts = new Map();
  posts.forEach((d) => {
    String(d.title || "").split(/[\s،,.؟!?:؛()"']+/).forEach((w) => {
      const t = w.replace(/^(ال|و|ب|ل|ف)/, "").trim();
      if (t.length < 3 || STOP_AR.has(w) || STOP_AR.has(t)) return;
      counts.set(t, (counts.get(t) || 0) + 1);
    });
  });
  const topics = [...counts.entries()].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]).slice(0, 8);
  if (!topics.length) box.append(el("div", "empty", "لسه مفيش مواضيع متكررة."));
  else {
    const wrap = el("div", null);
    topics.forEach(([t, n]) => {
      const chip = el("button", "topic-chip", `${t} · ${n}`);
      chip.type = "button";
      chip.setAttribute("aria-label", `ابحث عن ${t}`);
      chip.addEventListener("click", () => {
        const input = $("#search-input");
        openSearch("explore");
        input.value = t;
        $("#search-clear").hidden = false;
        renderSearch();
      });
      wrap.append(chip);
    });
    box.append(wrap);
  }

  head("مجتمعات ممكن تعجبك");
  const comms = [...state.communities].sort((a, b) => (b.memberCount || 0) - (a.memberCount || 0)).slice(0, 5);
  if (!comms.length) box.append(el("div", "empty", "لسه مفيش مجتمعات."));
  comms.forEach((c) => {
    const row = el("button", "explore-row");
    row.type = "button";
    row.append(el("span", null, c.name || ""));
    row.append(el("span", "num", `${c.memberCount || 0} عضو`));
    row.addEventListener("click", () => openCommunity(c.id));
    box.append(row);
  });

  head("ناس بتكتب كتير");
  const byAuthor = new Map();
  posts.forEach((d) => { if (d.authorId) byAuthor.set(d.authorId, (byAuthor.get(d.authorId) || 0) + 1); });
  const people = [...byAuthor.entries()]
    .filter(([uid]) => uid !== state.user?.uid)
    .sort((a, b) => b[1] - a[1]).slice(0, 5);
  if (!people.length) box.append(el("div", "empty", "لسه مفيش حد كتب."));
  people.forEach(([uid, n]) => {
    const row = el("button", "explore-row");
    row.type = "button";
    row.append(el("span", null, state.users[uid]?.displayName || "مستخدم"));
    row.append(el("span", "num", `${n} نقاش`));
    row.addEventListener("click", () => openProfile(uid));
    box.append(row);
  });
}

/* ======================= push notifications ============================== */
// One pref write for everything push, kept in the same document as the rest of
// the person's settings.
async function savePushPrefs(patch) {
  if (!state.user) return;
  state.prefs = { ...state.prefs, ...patch };
  try { await savePrefs(state.user.uid, patch); } catch (ex) { console.error(ex); }
}

// The ask appears once, after the person has done something worth being told
// about, and never on a first page load.
async function maybeAskPush() {
  if (!state.user || state.signedOut) return;
  if (state.prefs.push || state.prefs.pushPrompted) return;
  const p = await pushModule();
  if (!p) return;
  const st = p.status();
  if (!st.supported || !st.configured || st.permission !== "default") return;
  const box = $("#push-prompt");
  if (box) box.hidden = false;
}

function hidePushPrompt() {
  const box = $("#push-prompt");
  if (box) box.hidden = true;
}

async function turnPushOn() {
  const p = await pushModule();
  if (!p) { toast("التنبيهات مش متاحة في النسخة دي."); return { ok: false, reason: "مش متاحة في النسخة دي." }; }
  const res = await p.enable();
  if (res.ok) {
    try { await savePushPrefs({ push: true, pushPrompted: true }); }
    catch (e) { console.warn("push pref not saved", e); }
    toast("تمام. هتوصلك تنبيهات على الجهاز ده.");
    return { ok: true };
  }
  if (res.error === "timeout") {
    return { ok: false, reason: "المتصفح اتأخر في تسجيل الجهاز. اضغط شغّلها تاني، ولو كرر معاك قول لصاحب الموقع." };
  }
  if (res.error === "denied") {
    await savePushPrefs({ pushPrompted: true });
    toast("المتصفح رفض التنبيهات. تقدر تسمح بيها من إعدادات الموقع في المتصفح.");
    return { ok: false, reason: "المتصفح رفض التنبيهات. اسمح بيها من إعدادات الموقع في المتصفح، وبعدين اضغط شغّلها تاني." };
  }
  if (res.error === "not-configured") {
    toast("التنبيهات لسه مش متظبطة على السيرفر.");
    return { ok: false, reason: "التنبيهات لسه مش متظبطة على السيرفر." };
  }
  toast("مقدرتش أشغّل التنبيهات على الجهاز ده. جرّب تاني.");
  return { ok: false, reason: "مقدرتش أسجّل الجهاز ده. جرّب تاني، ولو كرر معاك قول لصاحب الموقع." };
}

async function turnPushOff() {
  const p = await pushModule();
  if (p) await p.disable();
  await savePushPrefs({ push: false });
  toast("التنبيهات اتقفلت على الجهاز ده.");
}

on("#pp-yes", "click", async () => {
  hidePushPrompt();
  const btn = $("#pp-yes");
  if (btn) { btn.disabled = true; btn.textContent = "لحظة…"; }
  await turnPushOn();
  if (btn) { btn.disabled = false; btn.textContent = "شغّل التنبيهات"; }
});
on("#pp-no", "click", async () => {
  hidePushPrompt();
  await savePushPrefs({ pushPrompted: true });
});

// The row in Settings. It only exists when push can actually work: no key
// configured means no row, rather than a switch that fails when tapped.
function fillPushRow(rowEl, p) {
  const st = p.status();
  if (!st.configured) { rowEl.remove(); return; }
  rowEl.innerHTML = "";
  const left = el("div", null);
  left.append(el("div", "lbl", "تنبيهات الموبايل"));
  rowEl.append(left);

  // The state is said in words, on its own line, and it is the state of THIS
  // device: a switch that only reflects a stored preference can read "on" while
  // nothing can actually arrive.
  const stateLine = (text, tone) => {
    left.append(el("div", "push-state" + (tone ? " " + tone : ""), text));
  };

  if (!st.supported) {
    stateLine("مش مدعومة في المتصفح ده", "off");
    left.append(el("div", "hint", "المتصفح ده مش بيدعم تنبيهات الموبايل. جرّب كروم على أندرويد، أو سفاري على آيفون بعد ما تضيف الموقع للشاشة الرئيسية."));
    return;
  }
  // The truth about this device is whether a token is actually stored for it,
  // not whether a preference says yes: a preference can read "on" while nothing
  // can arrive, and that is the silent phone this row exists to prevent.
  const tokens = (state.prefs && state.prefs.pushTokens) || {};
  const hasToken = Boolean(tokens[st.deviceId]);
  const devices = Object.keys(tokens).length;

  if (st.permission === "denied") {
    stateLine("مرفوضة من المتصفح", "off");
    left.append(el("div", "hint", "المتصفح رافض التنبيهات للموقع ده، فمفيش تنبيه هيوصل. اسمح بيها من إعدادات الموقع في المتصفح، وبعدين اضغط شغّلها هنا."));
    return;
  }

  const on = st.permission === "granted" && hasToken;
  if (on) {
    stateLine("مفتوحة على الجهاز ده", "on");
    left.append(el("div", "hint", "هيوصلك تنبيه لما حد يرد على نقاشك أو يعلّق أو يبعتلك رسالة، حتى لو الموقع مقفول."
      + (devices > 1 ? " التنبيهات مفتوحة على " + devices + " أجهزة." : "")));
  } else if (st.permission === "granted") {
    // Allowed in the browser, but this device was never registered: the exact
    // case that used to leave a silent phone.
    stateLine("مسموحة في المتصفح، ولسه مش مسجّلة على الجهاز ده", "off");
    left.append(el("div", "hint", "المتصفح سامح بالتنبيهات، بس الجهاز ده مش مسجّل عندنا، فمفيش حاجة هتوصل. اضغط شغّلها عشان يتسجّل."));
  } else {
    stateLine("مقفولة على الجهاز ده", "off");
    left.append(el("div", "hint", "لما حد يرد على نقاشك أو يعلّق أو يبعتلك رسالة، حتى لو الموقع مقفول. لكل جهاز على حدة."));
  }

  const b = el("button", "btn ghost", on ? "اقفلها على الجهاز ده" : "شغّلها");
  b.type = "button";
  const why = el("div", "hint");
  b.addEventListener("click", async () => {
    b.disabled = true;
    why.textContent = "";
    try {
      if (on) {
        await turnPushOff();
      } else {
        const res = await turnPushOn();
        if (res && !res.ok && res.reason) why.textContent = res.reason;
      }
    } catch (ex) {
      // Whatever went wrong is said here, on the row, in the person's own
      // words. A button that goes quiet is worse than an error message.
      why.textContent = "حصلت مشكلة: " + (ex && (ex.code || ex.message) ? (ex.code || ex.message) : "جرّب تاني");
      console.error("push row", ex);
    } finally {
      b.disabled = false;
      if (state.screen === "settings") renderSettings();
    }
  });
  left.append(why);
  rowEl.append(b);
}

/* ======================= stage E: settings =============================== */
function applyPrefs() {
  const p = state.prefs || {};
  const scale = Number(p.textScale) || 1;
  document.documentElement.style.setProperty("--ui-scale", String(scale));
  document.body.style.zoom = String(scale);
  document.body.classList.toggle("no-motion", p.motion === false);
  state.soundOn = p.sound !== false;
  setSoundEnabled(state.soundOn);
  if (p.dialect === "fusha" || p.dialect === "egyptian") state.tab = p.dialect;
  if (p.dialect && state.summary) renderSummary();
}

function openSettings() {
  if (!state.user) { show("auth"); return; }
  show("settings");
  renderSettings();
}

function renderSettings() {
  const box = $("#settings-body");
  if (!box) return;
  box.innerHTML = "";
  const p = state.prefs || {};
  const row = (label, hint, control) => {
    const r = el("div", "set-row");
    const left = el("div", null);
    left.append(el("div", "lbl", label));
    if (hint) left.append(el("div", "hint", hint));
    r.append(left, control);
    box.append(r);
    return r;
  };
  const save = async (patch) => {
    state.prefs = { ...state.prefs, ...patch };
    applyPrefs();
    try { await savePrefs(state.user.uid, patch); } catch (ex) { console.error(ex); }
  };

  const dsel = el("select");
  dsel.setAttribute("aria-label", "لهجة الملخص");
  [["egyptian", "عامية مصرية"], ["fusha", "فصحى"]].forEach(([v, t]) => {
    const o = el("option", null, t); o.value = v; dsel.append(o);
  });
  dsel.value = p.dialect || state.tab || "egyptian";
  dsel.addEventListener("change", () => save({ dialect: dsel.value }));
  row("لهجة الملخص", "الملخص بيتكتب باللهجة اللي تختارها.", dsel);

  const tsel = el("select");
  tsel.setAttribute("aria-label", "حجم الخط");
  [["1", "عادي"], ["1.15", "كبير"], ["1.3", "أكبر"]].forEach(([v, t]) => {
    const o = el("option", null, t); o.value = v; tsel.append(o);
  });
  tsel.value = String(p.textScale || 1);
  tsel.addEventListener("change", () => save({ textScale: Number(tsel.value) }));
  row("حجم الخط", "بيكبّر كل حاجة في الموقع، مش النص بس.", tsel);

  const msel = el("select");
  msel.setAttribute("aria-label", "الحركة");
  [["1", "عادية"], ["0", "بدون حركة"]].forEach(([v, t]) => {
    const o = el("option", null, t); o.value = v; msel.append(o);
  });
  msel.value = p.motion === false ? "0" : "1";
  msel.addEventListener("change", () => save({ motion: msel.value === "1" }));
  row("الحركة والانتقالات", "لو الحركة بتتعبك، اختار بدون حركة.", msel);

  const nsel = el("select");
  nsel.setAttribute("aria-label", "التنبيهات");
  [["1", "مفتوحة"], ["0", "مقفولة"]].forEach(([v, t]) => {
    const o = el("option", null, t); o.value = v; nsel.append(o);
  });
  nsel.value = p.notifications === false ? "0" : "1";
  nsel.addEventListener("change", () => save({ notifications: nsel.value === "1" }));
  // Named for where it lives. It used to say just «التنبيهات», which read like
  // the phone notifications below it, and a person could believe their phone was
  // set up when only the in-app bell was on.
  row("تنبيهات جوّه الموقع", "الجرس والتنبيهات اللي بتظهر والموقع مفتوح. مش بتنفع لما الموقع مقفول.", nsel);

  const ssel = el("select");
  ssel.setAttribute("aria-label", "صوت التنبيه");
  [["1", "مفتوح"], ["0", "مقفول"]].forEach(([v, t]) => {
    const o = el("option", null, t); o.value = v; ssel.append(o);
  });
  ssel.value = p.sound === false ? "0" : "1";
  ssel.addEventListener("change", () => save({ sound: ssel.value === "1" }));
  row("صوت التنبيه", "نغمة قصيرة لما يوصل تنبيه والموقع مفتوح.", ssel);

  const pushRowEl = el("div", "set-row");
  box.append(pushRowEl);
  pushModule().then((p) => {
    if (!p) { pushRowEl.remove(); return; }
    fillPushRow(pushRowEl, p);
  });

  // Trust circles are three lists the person keeps. They decide who a post is
  // for at the moment it is written; the post carries the ids, so nobody has to
  // read anyone's settings to know whether it is for them.
  const circles = (p.circles && typeof p.circles === "object") ? p.circles : {};
  const cHead = el("div", "set-row");
  const cLeft = el("div", null);
  cLeft.append(el("div", "lbl", "دوائر الثقة"));
  cLeft.append(el("div", "hint", "قوايم بتاعتك انت: العائلة، أقرب الأصدقاء، الشغل. لما تنشر تقدر تختار دايرة، والنقاش يبان للي فيها بس. القايمة بتتخزن في إعداداتك، ومش بتتبعت لحد."));
  const cWrap = el("div", null);
  ["family", "close", "work"].forEach((key) => {
    const ids = Array.isArray(circles[key]) ? circles[key].slice() : [];
    const rowBox = el("div", null);
    rowBox.style.marginTop = "10px";
    rowBox.append(el("div", "lbl", CIRCLE_LABELS[key]));
    const inp = el("input");
    inp.placeholder = "@اسم_المستخدم";
    inp.setAttribute("dir", "ltr");
    inp.id = "circle-input-" + key;
    const add = el("button", "btn ghost", "أضف");
    add.type = "button";
    add.id = "circle-add-" + key;
    const list = el("div", "session-row");
    list.style.marginTop = "6px";
    const draw = () => {
      list.innerHTML = "";
      if (!ids.length) { list.append(el("span", "hint", "فاضية.")); return; }
      ids.forEach((id, i) => {
        const nm = (state.users[id] && state.users[id].displayName) || id.slice(0, 6);
        const chip = el("button", "ff-chip", nm + " ×");
        chip.type = "button";
        chip.addEventListener("click", () => {
          ids.splice(i, 1);
          save({ circles: { ...(state.prefs.circles || {}), [key]: ids.slice() } });
          draw();
        });
        list.append(chip);
      });
    };
    add.addEventListener("click", async () => {
      const h = inp.value.trim();
      if (!h) return;
      add.disabled = true;
      try {
        const uid = await uidForHandle(h);
        if (!uid) { toast("مفيش حد بالاسم ده."); return; }
        if (uid === state.user.uid) { toast("انت مش محتاج تضيف نفسك."); return; }
        if (!ids.includes(uid)) ids.push(uid);
        inp.value = "";
        save({ circles: { ...(state.prefs.circles || {}), [key]: ids.slice() } });
        draw();
      } catch (ex) { toast(ex?.message || "مش عارف أضيف"); }
      finally { add.disabled = false; }
    });
    rowBox.append(inp, add, list);
    cWrap.append(rowBox);
    draw();
  });
  cLeft.append(cWrap);
  cHead.append(cLeft);
  box.append(cHead);

  const aiSel = el("select");
  [["0", "مقفول"], ["1", "شغال"]].forEach(([v, t]) => { const o = el("option", null, t); o.value = v; aiSel.append(o); });
  aiSel.id = "noai-select";
  aiSel.value = p.noAi === true ? "1" : "0";
  aiSel.addEventListener("change", () => { save({ noAi: aiSel.value === "1" }); state.calmShowAll = false; renderFeed(); });
  row("فلتر الذكاء الاصطناعي", "بيخفي النقاشات اللي كاتبها علّم عليها بنفسه إنها مكتوبة بذكاء اصطناعي. مفيش كشف آلي هنا: مفيش طريقة نعرف بيها من غير ما الكاتب يقول، والفلتر بيقول ده بصراحة.", aiSel);

  // The word list lives in the person's own settings document, so it is theirs
  // alone: nobody else reads it and it hides nothing for anyone else.
  const wLeft = el("div", null);
  wLeft.append(el("div", "lbl", "كلمات محجوبة"));
  wLeft.append(el("div", "hint", "أي نقاش أو تعليق فيه واحدة من الكلمات دي بيتخفي عندك انت بس. القائمة في إعداداتك، مش في مكان عام."));
  const words = Array.isArray(p.blockedWords) ? p.blockedWords.slice() : [];
  const wInput = el("input");
  wInput.placeholder = "اكتب كلمة";
  wInput.id = "blocked-word-input";
  wInput.setAttribute("dir", "auto");
  wInput.style.marginTop = "6px";
  const wAdd = el("button", "btn ghost", "أضف");
  wAdd.type = "button";
  wAdd.id = "blocked-word-add";
  wAdd.style.marginTop = "6px";
  const wList = el("div", "session-row");
  wList.style.marginTop = "6px";
  const drawWords = () => {
    wList.innerHTML = "";
    if (!words.length) { wList.append(el("span", "hint", "مفيش كلمات لسه.")); return; }
    words.forEach((w, i) => {
      const chip = el("button", "ff-chip", w + " ×");
      chip.type = "button";
      chip.setAttribute("aria-label", "شيل الكلمة " + w);
      chip.addEventListener("click", () => {
        words.splice(i, 1);
        save({ blockedWords: words.slice() });
        drawWords();
        renderFeed();
      });
      wList.append(chip);
    });
  };
  wAdd.addEventListener("click", () => {
    const v = wInput.value.trim();
    if (!v) return;
    if (words.length >= BLOCKED_WORDS_MAX) { toast("الحد " + BLOCKED_WORDS_MAX + " كلمة."); return; }
    if (!words.some((x) => normalizeAr(x) === normalizeAr(v))) words.push(v);
    wInput.value = "";
    save({ blockedWords: words.slice() });
    drawWords();
    renderFeed();
  });
  wLeft.append(wInput, wAdd, wList);
  const wRow = el("div", "set-row");
  wRow.append(wLeft);
  box.append(wRow);
  drawWords();

  const calmSel = el("select");
  [["0", "مقفول"], ["1", "شغال"]].forEach(([v, t]) => { const o = el("option", null, t); o.value = v; calmSel.append(o); });
  calmSel.id = "calm-select";
  calmSel.value = p.calm === true ? "1" : "0";
  calmSel.addEventListener("change", () => {
    save({ calm: calmSel.value === "1" });
    state.calmShowAll = false;
    renderFeed();
  });
  row("فلتر الكلام الجارح", "بيمسك كلمات من قائمة معروفة، وبيخفي النقاش أو التعليق اللي فيها. مش فاهم للمعنى ومش حكم على حد، وتقدر تظهر اللي اتخفي في أي وقت.", calmSel);

  const nameRow = el("div", "set-row");
  const nl = el("div", null);
  nl.append(el("div", "lbl", state.user.displayName || "من غير اسم"));
  nl.append(el("div", "hint", "الاسم والصورة والباسورد في تعديل الحساب."));
  const nb = el("button", "btn ghost", "تعديل الحساب");
  nb.type = "button";
  nb.addEventListener("click", () => openEdit());
  nameRow.append(nl, nb);
  box.append(nameRow);

  renderSessions();

  // Leaving for good. This is a real deletion, not a request to the owner: the
  // profile, settings, sessions, saves and notifications go, then the login.
  const leaveRow = el("div", "set-row");
  const lv = el("div", null);
  lv.append(el("div", "lbl", "حذف حسابي"));
  lv.append(el("div", "hint", "بيمسح دخولك وبروفايلك وإعداداتك ومحفوظاتك. نقاشاتك وتعليقاتك بتفضل من غير اسمك."));
  const lvBtn = el("button", "btn ghost danger-btn", "حذف");
  lvBtn.type = "button";
  lvBtn.addEventListener("click", () => openDeleteAccount());
  leaveRow.append(lv, lvBtn);
  box.append(leaveRow);

  const out = el("button", "btn ghost", "تسجيل الخروج");
  out.type = "button";
  out.addEventListener("click", () => signOutUser());
  box.append(out);
  box.append(el("div", "poll-note",
    "الإعدادات بتتحفظ على حسابك، ومحدش غيرك بيشوفها."));
}

on("#nav-explore", "click", () => openExplore());
/* saved is opened from the المزيد sheet now */
on("#explore-back", "click", () => show("feed"));
on("#saved-back", "click", () => show(state.savedBack || "feed"));
on("#settings-back", "click", () => { const back = state.profileUid ? "profile" : "feed"; show(back); if (back === "profile") renderProfile(); });
on("#profile-settings", "click", () => openSettings());
on("#poll-toggle", "click", () => {
  state.pollMode = !state.pollMode;
  $("#poll-fields").hidden = !state.pollMode;
  $("#poll-toggle").setAttribute("aria-pressed", state.pollMode ? "true" : "false");
});

// The votes on the discussion that is open. One listener, replaced each time a
// discussion is opened, so a poll's tally is always the live one.
function watchVotesFor(postId) {
  if (state.voteUnsub) { try { state.voteUnsub(); } catch {} state.voteUnsub = null; }
  state.votes = [];
  state.voteUnsub = watchVotes(postId, (rows) => {
    state.votes = rows;
    if (state.screen === "post" && state.postId === postId) renderPoll();
  });
}

/* ------------------------- leaving, for real --------------------------- */
function openDeleteAccount() {
  const mod = $("#delete-modal");
  if (!mod) return;
  const ack = $("#delete-ack");
  if (ack) ack.checked = false;
  const btn = $("#delete-confirm");
  if (btn) { btn.disabled = true; btn.textContent = "حذف حسابي نهائيًا"; }
  const errBox = $("#delete-error");
  if (errBox) errBox.textContent = "";
  const passRow = $("#delete-pass-row");
  const googleRow = $("#delete-google-row");
  if (passRow) passRow.hidden = true;
  // A Google account has no password: showing it a password box is a dead end.
  if (googleRow) googleRow.hidden = !isGoogleUser();
  const pass = $("#delete-pass");
  if (pass) pass.value = "";
  mod.hidden = false;
}

on("#delete-cancel", "click", () => { const m = $("#delete-modal"); if (m) m.hidden = true; });
on("#delete-ack", "change", (e) => {
  const btn = $("#delete-confirm");
  if (btn) btn.disabled = !e.target.checked;
});

// Nothing here is allowed to hang: every step has a ceiling, and whatever
// happens the button goes back to something the person can press again.
function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error("وقّفنا عند " + label + " بعد " + Math.round(ms / 1000) + " ثانية. جرّب تاني.")), ms))
  ]);
}

function deleteStage(text) {
  const btn = $("#delete-confirm");
  if (btn) btn.textContent = text;
}

async function runAccountDeletion() {
  if (!state.user) return;
  const ack = $("#delete-ack");
  const errBox = $("#delete-error");
  const btn = $("#delete-confirm");
  if (!ack || !ack.checked) return;
  const uid = state.user.uid;
  const handle = ((state.users[uid] && state.users[uid].username) || "").trim();
  const passField = $("#delete-pass-row");
  btn.disabled = true;
  if (errBox) errBox.textContent = "";
  // The profile watcher and the device-session watcher both react to the
  // documents this flow removes. They are switched off first, so the app
  // cannot sign itself out in the middle of its own deletion.
  state.deleting = true;
  try {
    if (state.mySessionUnsub) { try { state.mySessionUnsub(); } catch {} state.mySessionUnsub = null; }
    if (state.sessionTimer) { clearInterval(state.sessionTimer); state.sessionTimer = null; }
    stopWatching();

    deleteStage("بنمسح بياناتك…");
    // The sweep now also reaches the person's own comments anywhere, which is a
    // collection-group query on top of the walks. It is measured in tens of
    // seconds on a small database, so the cap is generous: a timeout here would
    // leave the account intact and the person unable to delete it.
    await withTimeout(deleteAccountData(uid, handle), 90000, "مسح البيانات");

    deleteStage("بنمسح الدخول…");
    await withTimeout(deleteAuthAccount(), 20000, "مسح الدخول");

    try { localStorage.clear(); } catch {}
    state.profileUid = null; state.profileUser = null; state.profilePhoto = null;
    const m = $("#delete-modal"); if (m) m.hidden = true;
    state.deleting = false;
    show("feed");
    toast("حسابك اتمسح. نقاشاتك وتعليقاتك لسه موجودة، من غير اسمك.");
    return;
  } catch (ex) {
    const code = (ex && ex.code) || "";
    console.warn("account deletion failed:", code, ex && ex.message);
    if (code === "auth/requires-recent-login") {
      // Firebase wants a fresh sign-in before it will delete the account.
      const googleRow = $("#delete-google-row");
      if (isGoogleUser()) {
        if (googleRow) googleRow.hidden = false;
        if (errBox) errBox.textContent = "جوجل محتاج يتأكد إنك انت قبل الحذف. دوس «تأكيد بحساب جوجل وكمّل» تحت. مفيش حاجة اتمسحت لحد دلوقتي.";
      } else {
        if (passField) { passField.hidden = false; }
        const pi = $("#delete-pass"); if (pi) pi.focus();
        if (errBox) errBox.textContent = "جوجل محتاج يتأكد إنك انت. اكتب باسوردك تحت وندوس حذف تاني، وهنكمّل من غير ما نمسح حاجة تانية.";
      }
    } else if (errBox) {
      errBox.textContent = (ex && ex.message) || "الحذف مامشيش. جرّب تاني.";
    }
  } finally {
    state.deleting = false;
    deleteStage("حذف حسابي نهائيًا");
    if (btn) btn.disabled = !(ack && ack.checked);
  }
}

on("#delete-confirm", "click", runAccountDeletion);

// The password step, only reached when Firebase asks for a fresh sign-in.
on("#delete-reauth", "click", async () => {
  const pass = $("#delete-pass");
  const errBox = $("#delete-error");
  const btn = $("#delete-reauth");
  if (!pass || !pass.value) { if (errBox) errBox.textContent = "اكتب باسوردك الأول."; return; }
  btn.disabled = true;
  btn.textContent = "بنتأكد…";
  try {
    await withTimeout(reauthenticate(pass.value), 20000, "التأكد من الباسورد");
    pass.value = "";
    btn.textContent = "تمام، كمّل الحذف";
    await runAccountDeletion();
  } catch (ex) {
    if (errBox) errBox.textContent = (ex && ex.code === "auth/wrong-password")
      ? "الباسورد مش صح. جرّب تاني."
      : ((ex && ex.message) || "مش عارف أتأكد من الباسورد.");
  } finally {
    btn.disabled = false;
    btn.textContent = "تأكيد الباسورد وكمّل";
  }
});

// The Google way to prove it is you. Nothing is deleted unless the re-auth
// actually succeeded: a cancelled popup and a different account both stop here.
const DELETE_AFTER_GOOGLE = "echo_delete_after_google";

on("#delete-google", "click", async () => {
  const errBox = $("#delete-error");
  const btn = $("#delete-google");
  if (!state.user) return;
  const ackBox = $("#delete-ack");
  if (!ackBox || !ackBox.checked) {
    if (errBox) errBox.textContent = "علّم على المربع الأول إنك فاهم إن ده مش بيترجع.";
    return;
  }
  if (errBox) errBox.textContent = "";
  btn.disabled = true;
  btn.textContent = "بنتأكد من جوجل…";
  try { localStorage.setItem(DELETE_AFTER_GOOGLE, state.user.uid); } catch {}
  try {
    const r = await withTimeout(reauthenticateGoogle(), 120000, "التأكد من حساب جوجل");
    if (r && r.redirected) return; // the page is leaving for Google and back
    try { localStorage.removeItem(DELETE_AFTER_GOOGLE); } catch {}
    btn.textContent = "تمام، كمّل الحذف";
    await runAccountDeletion();
  } catch (ex) {
    try { localStorage.removeItem(DELETE_AFTER_GOOGLE); } catch {}
    const code = (ex && ex.code) || "";
    let msg = "جوجل مارجعش تأكيد إنك انت. مفيش حاجة اتمسحت. جرّب تاني.";
    if (code === "auth/user-mismatch") msg = "الحساب اللي اخترته مش نفس حساب إيكو. اختار نفس الحساب.";
    else if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") msg = "اتلغى التأكيد. مفيش حاجة اتمسحت.";
    if (errBox) errBox.textContent = msg;
    console.warn("google re-auth for deletion failed:", code);
  } finally {
    btn.disabled = false;
    btn.textContent = "تأكيد بحساب جوجل وكمّل";
  }
});

/* ======================= stage G: moderation tools ======================= */
on("#mod-filter", "change", (e) => { state.modFilter = e.target.value; renderModeration(); });
on("#mod-days", "change", (e) => { state.modDays = Number(e.target.value) || 0; });

function modlogRow(m) {
  const row = el("div", "mod-log-row");
  row.append(el("div", null, `${m.action || ""} · ${m.target || ""}`));
  if (m.note) row.append(el("div", null, m.note));
  row.append(el("div", "t", timeAgo(m.at)));
  return row;
}

function renderModlog() {
  const box = $("#mod-log");
  if (!box) return;
  box.innerHTML = "";
  if (!state.modlog.length) { box.append(el("div", "empty", "لسه مفيش إجراءات.")); return; }
  state.modlog.slice(0, 20).forEach((m) => box.append(modlogRow(m)));
}

// The suspension button now asks how long, and every action leaves a line in
// the log, so a decision can be reviewed later instead of remembered.
const _suspendBase = suspendUser;
async function suspendWithDuration(uid, reason) {
  const days = Number(state.modDays) || 0;
  try {
    await suspendUserFor(uid, reason, days);
    await logMod(days ? `إيقاف ${days} يوم` : "إيقاف دائم", uid, reason);
  } catch (ex) {
    // fall back to the plain suspension if the timed one is refused
    await _suspendBase(uid, reason);
    await logMod("إيقاف", uid, reason).catch(() => {});
  }
}

/* ======================= stage H: the owner's backup ==================== */
// One file the owner keeps. It is built in the browser from what the rules let
// him read, so there is no server, no storage bill and nothing to configure.
async function downloadBackup() {
  const btn = $("#mod-backup");
  if (btn) { btn.disabled = true; btn.textContent = "بنجهّز النسخة…"; }
  try {
    const data = await exportEverything();
    const text = JSON.stringify(data, null, 1);
    const blob = new Blob([text], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
    a.href = url;
    a.download = `wasla-backup-${stamp}.json`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    const box = $("#mod-counts");
    if (box) box.textContent =
      `النسخة اتاخدت: ${data.counts.posts} نقاش · ${data.counts.comments} تعليق · ${data.counts.users} حساب · ${data.counts.communities} مجتمع.`;
  } catch (ex) {
    toast(ex?.message || "مش عارف أجهّز النسخة");
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "نسخة احتياطية"; }
  }
}
on("#mod-backup", "click", () => downloadBackup());

/* ======================= a YouTube video in a discussion ================= */
// The video is never hosted here: the discussion keeps YouTube's own player, so
// there is no storage and no bandwidth to pay for. Anything that is not a
// YouTube link is refused rather than embedded as a guess.
function youtubeId(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  const m = s.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/))([A-Za-z0-9_-]{6,20})/);
  if (m) return m[1];
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
  return "";
}

function renderVideo() {
  const box = $("#video-box");
  if (!box) return;
  box.innerHTML = "";
  const p = state.post;
  if (!p || !p.video || !p.video.id) { box.hidden = true; return; }
  box.hidden = false;
  const f = document.createElement("iframe");
  f.src = "https://www.youtube-nocookie.com/embed/" + encodeURIComponent(p.video.id);
  f.title = "فيديو يوتيوب في النقاش: " + (p.title || "");
  f.setAttribute("allowfullscreen", "");
  f.setAttribute("loading", "lazy");
  f.setAttribute("allow", "accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture");
  f.referrerPolicy = "strict-origin-when-cross-origin";
  box.append(f);
}

/* ======================= stories: text, 24 hours ========================= */
function renderStories() {
  const strip = $("#stories-strip");
  if (!strip) return;
  strip.innerHTML = "";
  const rows = state.stories || [];
  if (!rows.length && state.signedOut) { strip.hidden = true; return; }
  strip.hidden = false;
  if (!state.signedOut) {
    const add = el("button", "story");
    add.type = "button";
    add.setAttribute("aria-label", "انشر قصة جديدة");
    const ring = el("div", "ring", "+");
    ring.style.background = "var(--surface-2)";
    ring.style.color = "var(--accent)";
    add.append(ring, el("div", "who", "قصتك"));
    add.addEventListener("click", () => { $("#story-modal").hidden = false; $("#story-text").focus(); });
    strip.append(add);
  }
  rows.slice(0, 12).forEach((s) => {
    const b = el("button", "story");
    b.type = "button";
    b.setAttribute("aria-label", "قصة " + (s.authorName || "مستخدم"));
    const ring = el("div", "ring", (s.authorName || "؟").trim()[0] || "؟");
    ring.style.background = s.color || "#7c3aed";
    if (s.image) {
      storage.read(s.image).then((src) => {
        if (!src) return;
        ring.textContent = "";
        ring.style.backgroundImage = `url(${src})`;
        ring.style.backgroundSize = "cover";
        ring.style.backgroundPosition = "center";
      }).catch(() => {});
    }
    b.append(ring, el("div", "who", s.authorName || "مستخدم"));
    b.addEventListener("click", () => openStory(s));
    strip.append(b);
  });
}

function openStory(s) {
  const view = el("div", "story-view");
  view.style.background = "rgba(6,4,12,.86)";
  const card = el("div", "story-card");
  card.style.background = s.color || "#7c3aed";
  // The picture he attached sits on the card, above his words, exactly as the
  // app shows it.
  if (s.image) {
    const img = el("img", "story-photo");
    img.alt = "صورة على القصة";
    img.style.width = "100%";
    img.style.borderRadius = "12px";
    img.style.marginBottom = "10px";
    img.style.objectFit = "cover";
    storage.read(s.image).then((src) => { if (src) img.src = src; }).catch(() => {});
    card.append(img);
  }
  if (s.text) card.append(el("div", null, s.text));
  // The song is a link, never a copy: it opens where it lives.
  if (s.song && s.song.path) {
    const audio = document.createElement("audio");
    audio.src = `https://res.cloudinary.com/vf3oiu7u/video/upload/${s.song.path}`;
    audio.loop = true;
    audio.autoplay = true;
    audio.controls = true;
    audio.style.width = "100%";
    audio.style.marginTop = "8px";
    card.append(audio);
    audio.play().catch(() => {});
  }
  if (s.music && s.music.url) {
    const song = el("a", "story-song", "♪ " + (s.music.label || "أغنية"));
    song.href = s.music.url;
    song.target = "_blank";
    song.rel = "noopener";
    song.style.display = "inline-block";
    song.style.marginTop = "8px";
    song.style.color = "inherit";
    card.append(song);
  }
  const meta = el("div", "meta", (s.authorName || "مستخدم") + " · " + timeAgo(s.createdAt));
  card.append(meta);
  const close = el("button", "story-close", "×");
  close.type = "button";
  close.setAttribute("aria-label", "اقفل القصة");
  close.addEventListener("click", () => view.remove());
  view.addEventListener("click", (e) => { if (e.target === view) view.remove(); });
  view.append(card, close);
  document.body.append(view);
}

on("#story-cancel", "click", () => { $("#story-modal").hidden = true; });
// The picture and the song are chosen before the story is published, and both
// show on the card the same way they show in the app: the picture at the top,
// the song as a line under the words.
let storyPhoto = null;
on("#story-photo", "change", async (e) => {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  const st = $("#story-photo-status");
  st.textContent = "بنجهّز الصورة…";
  try {
    const res = await storage.preview(file, "story");
    if (!res.dataUrl || res.bytes > storage.LIMITS.story.maxBytes) {
      st.textContent = `الصورة كبيرة أوي. الحد ${storage.LIMITS.story.label}.`;
      storyPhoto = null;
      $("#story-photo-row").hidden = true;
      return;
    }
    $("#story-photo-preview").src = res.dataUrl;
    $("#story-photo-row").hidden = false;
    storyPhoto = file;
    st.textContent = "الصورة جاهزة";
  } catch (err) {
    storyPhoto = null;
    st.textContent = "مش عارف أقرا الصورة دي.";
  }
});
on("#story-photo-remove", "click", () => {
  storyPhoto = null;
  $("#story-photo").value = "";
  $("#story-photo-preview").src = "";
  $("#story-photo-row").hidden = true;
  $("#story-photo-status").textContent = "";
});

on("#story-save", "click", async () => {
  const text = $("#story-text").value.trim();
  const musicRaw = ($("#story-music").value || "").trim();
  const music = musicRaw ? parseMusicLink(musicRaw) : null;
  const musicStatus = $("#story-music-status");
  if (music && music.error) { musicStatus.textContent = music.error; return; }
  if (!text && !storyPhoto) return;
  const btn = $("#story-save");
  btn.disabled = true;
  try {
    const image = storyPhoto ? await storage.put(state.user.uid, "story", storyPhoto) : null;
    await addStory({ text, color: $("#story-color").value, image, music: music && !music.empty ? music : null });
    $("#story-modal").hidden = true;
    $("#story-text").value = "";
    $("#story-music").value = "";
    musicStatus.textContent = "";
    storyPhoto = null;
    $("#story-photo").value = "";
    $("#story-photo-preview").src = "";
    $("#story-photo-row").hidden = true;
    $("#story-photo-status").textContent = "";
  } catch (ex) {
    toast(ex?.message || "مش عارف أنشر القصة");
  } finally { btn.disabled = false; }
});

/* ======================= live text rooms ================================ */
function openRooms() {
  show("rooms");
  renderRooms();
}

function renderRooms() {
  const list = $("#rooms-list");
  if (!list) return;
  list.innerHTML = "";
  if (!state.rooms.length) {
    list.append(el("div", "empty", "مفيش غرف مفتوحة دلوقتي. الغرفة نقاش بيكتب فيه الناس في نفس اللحظة، نص بس."));
    list.append(el("div", "empty", "افتح غرفة وابعت اللينك، وأي حد يفتحه يكتب معاك."));
    return;
  }
  state.rooms.forEach((r) => {
    const card = el("div", "post-card");
    card.setAttribute("role", "button");
    card.tabIndex = 0;
    card.append(el("div", "post-title", r.name || "غرفة"));
    if (r.topic) card.append(el("div", "post-preview", r.topic));
    const meta = el("div", "post-meta");
    meta.append(el("span", null, r.closed ? "مقفولة" : "مفتوحة"));
    meta.append(el("span", null, "·"));
    meta.append(el("span", null, timeAgo(r.lastAt)));
    card.append(meta);
    card.addEventListener("click", () => openRoom(r.id));
    list.append(card);
  });
}

function stopRoomWatching() {
  state.roomUnsubs.forEach((u) => { try { u(); } catch {} });
  state.roomUnsubs = [];
}

function openRoom(id) {
  stopRoomWatching();
  state.roomId = id; state.room = null; state.roomMessages = [];
  show("room");
  renderRoom();
  state.roomUnsubs.push(watchRoom(id, (r) => { state.room = r; renderRoom(); }));
  state.roomUnsubs.push(watchRoomMessages(id, (m) => { state.roomMessages = m; renderRoomMessages(); }));
}

function renderRoom() {
  const r = state.room;
  if (!r) return;
  $("#room-name").textContent = r.name || "غرفة";
  $("#room-topic").textContent = r.topic || "";
  const meta = $("#room-meta");
  meta.innerHTML = "";
  meta.append(el("span", "comm-pill", r.closed ? "مقفولة" : "شغالة دلوقتي"));
  meta.append(el("span", null, "فتحها " + (r.ownerName || "مستخدم")));
  if (state.user && (state.user.uid === r.ownerId || state.isOwner)) {
    const t = el("button", "btn ghost", r.closed ? "افتحها تاني" : "اقفل الغرفة");
    t.type = "button";
    t.addEventListener("click", async () => {
      t.disabled = true;
      try { await setRoomClosed(r.id, !r.closed); }
      catch (ex) { toast(ex?.message || "مش عارف أغيّر حالة الغرفة"); }
      finally { t.disabled = false; }
    });
    meta.append(t);
  }
  const form = $("#room-form");
  if (form) {
    const canWrite = Boolean(state.user) && !r.closed && !state.suspended;
    $("#room-input").disabled = !canWrite;
    $("#room-send").disabled = !canWrite;
  }
}

function renderRoomMessages() {
  const box = $("#room-messages");
  if (!box) return;
  box.innerHTML = "";
  if (!state.roomMessages.length) { box.append(el("div", "empty", "لسه مفيش كلام في الغرفة.")); return; }
  state.roomMessages.forEach((m) => {
    const row = el("div", "room-msg");
    row.append(el("div", "who", (m.authorName || "مستخدم") + " · " + timeAgo(m.createdAt)));
    row.append(el("div", "body", m.text || ""));
    box.append(row);
  });
  box.scrollTop = box.scrollHeight;
}

/* rooms are opened from the المزيد sheet now */
on("#rooms-back", "click", () => show("feed"));
on("#room-back", "click", () => { stopRoomWatching(); state.roomId = null; state.room = null; openRooms(); });
on("#room-new", "click", () => { $("#room-modal").hidden = false; $("#room-name-in").focus(); });
on("#room-cancel", "click", () => { $("#room-modal").hidden = true; });
on("#room-save", "click", async () => {
  const name = $("#room-name-in").value.trim();
  const topic = $("#room-topic-in").value.trim();
  if (name.length < 2) return;
  const btn = $("#room-save");
  btn.disabled = true;
  try {
    const id = await createRoom({ name, topic });
    $("#room-modal").hidden = true;
    $("#room-name-in").value = ""; $("#room-topic-in").value = "";
    openRoom(id);
  } catch (ex) {
    toast(ex?.message || "مش عارف أفتح الغرفة");
  } finally { btn.disabled = false; }
});
on("#room-form", "submit", async (e) => {
  e.preventDefault();
  const input = $("#room-input");
  const text = input.value.trim();
  if (!text || !state.roomId) return;
  input.value = "";
  const roomOwner = Boolean(state.room && state.user && state.room.ownerId === state.user.uid);
  try { await sendRoomMessage(state.roomId, text, roomOwner); }
  catch (ex) { toast(ex?.message || "الرسالة مامشيت"); }
});

/* ======================= what people cited, unverified ================== */
// The reader judges, not the model. Every link someone wrote in the comments is
// listed as theirs, with the site it points to, and marked as not checked.
function citedSources() {
  const seen = new Map();
  const re = /(https?:\/\/[^\s<>"'()]+)/g;
  state.comments.forEach((c) => {
    const found = String(c.body || "").match(re) || [];
    found.forEach((raw) => {
      const url = raw.replace(/[.,،؛)\]]+$/, "");
      if (url.length > 400) return;
      if (seen.has(url)) return;
      let host = "";
      try { host = new URL(url).hostname.replace(/^www\./, ""); } catch { return; }
      seen.set(url, { url, host, by: c.authorName || "مستخدم", id: c.id });
    });
  });
  return [...seen.values()].slice(0, 8);
}

function renderSources() {
  const box = $("#sources-box");
  if (!box) return;
  box.innerHTML = "";
  const rows = citedSources();
  if (!rows.length) { box.hidden = true; return; }
  box.hidden = false;
  box.append(el("div", "h", "مصادر ذكرها الناس في النقاش"));
  box.append(el("div", "sub", "دي لينكات كتبها المشاركين نفسهم. إحنا عرضناها زي ما هي ومن غير ما نتأكد منها، والحكم ليك."));
  rows.forEach((s) => {
    const a = document.createElement("a");
    a.href = s.url;
    a.target = "_blank";
    a.rel = "noopener noreferrer nofollow";
    a.textContent = s.url.replace(/^https?:\/\//, "").slice(0, 70);
    a.setAttribute("aria-label", "مصدر من " + s.by + ": " + s.host);
    const host = el("span", "host", " · " + s.host + " · من " + s.by);
    const wrap = el("div", null);
    wrap.append(a, host);
    box.append(wrap);
  });
}

/* ======================= a voice note in a discussion ==================== */
// Recording stops itself at sixty seconds. Anything longer is refused, never
// quietly cut, because a trimmed recording would be a different statement.
let recorder = null;
let recChunks = [];
let recStart = 0;
let recTimer = null;
let recSeconds = 0;

function voiceStatus(text, show = true) {
  const box = $("#voice-status");
  if (!box) return;
  box.textContent = text || "";
  box.hidden = !show;
}

function stopRecordingTracks() {
  if (recorder) {
    try { recorder.stream.getTracks().forEach((t) => t.stop()); } catch {}
  }
}

async function startRecording() {
  if (!navigator.mediaDevices || !window.MediaRecorder) {
    voiceStatus("الجهاز أو المتصفح ده مش بيسجّل صوت.");
    return;
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  recChunks = [];
  recorder = new MediaRecorder(stream, { mimeType: MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" : "" });
  recorder.ondataavailable = (e) => { if (e.data && e.data.size) recChunks.push(e.data); };
  recorder.onstop = async () => {
    clearInterval(recTimer);
    recTimer = null;
    const secs = Math.max(1, Math.round((Date.now() - recStart) / 1000));
    recSeconds = secs;
    stopRecordingTracks();
    $("#voice-rec").classList.remove("recording");
    $("#voice-rec").setAttribute("aria-pressed", "false");
    $("#voice-rec").textContent = "سجّل صوتك";
    if (secs > 60) {
      state.voice = null;
      voiceStatus("التسجيل كان " + secs + " ثانية، والحد دقيقة. اتمسح، سجّل تاني.");
      return;
    }
    voiceStatus("بنرفع التسجيل…");
    try {
      const blob = new Blob(recChunks, { type: recorder.mimeType || "audio/webm" });
      const out = await storage.putVoice(state.user.uid, blob, secs);
      state.voice = out;
      voiceStatus("التسجيل جاهز: " + secs + " ثانية. هيترفق بالنقاش.");
    } catch (ex) {
      state.voice = null;
      voiceStatus(ex?.message || "الرفع مامشيش.");
    }
  };
  recorder.start();
  recStart = Date.now();
  $("#voice-rec").classList.add("recording");
  $("#voice-rec").setAttribute("aria-pressed", "true");
  $("#voice-rec").textContent = "إيقاف التسجيل";
  voiceStatus("بنسجّل… ٠ ثانية من ٦٠");
  recTimer = setInterval(() => {
    const s = Math.floor((Date.now() - recStart) / 1000);
    voiceStatus("بنسجّل… " + s + " ثانية من ٦٠");
    if (s >= 60 && recorder && recorder.state === "recording") recorder.stop();
  }, 500);
}

on("#voice-rec", "click", async () => {
  if (!state.user) { show("auth"); return; }
  if (recorder && recorder.state === "recording") { recorder.stop(); return; }
  try { await startRecording(); }
  catch (ex) { voiceStatus("مفيش إذن للتسجيل من المتصفح."); }
});

function renderVoice() {
  const box = $("#voice-box");
  if (!box) return;
  box.innerHTML = "";
  const p = state.post;
  if (!p || !p.voice || !p.voice.url) { box.hidden = true; return; }
  box.hidden = false;
  box.append(el("div", "h", "تسجيل صوتي · " + (p.voice.secs || 0) + " ثانية · من صاحب النقاش"));
  const a = document.createElement("audio");
  a.controls = true;
  a.preload = "none";
  a.src = p.voice.url;
  a.setAttribute("aria-label", "تسجيل صوتي في النقاش");
  box.append(a);
}

/* ======================= translation, on demand only ==================== */
// Nothing is translated until someone asks, and what comes back is shown as a
// translation of the discussion, never as the author's own words.
on("#tr-btn", "click", async () => {
  const btn = $("#tr-btn");
  const box = $("#tr-box");
  if (!state.post) return;
  const target = ($("#tr-target") && $("#tr-target").value) || "en";
  btn.disabled = true;
  btn.textContent = "بنترجم…";
  try {
    const source = [state.post.title, state.post.body].filter(Boolean).join("\n\n");
    const out = await translateText({ text: source, target });
    box.hidden = false;
    box.innerHTML = "";
    box.append(el("div", "h",
      "ترجمة آلية " + (target === "en" ? "إلى الإنجليزية" : "إلى العربية") + " · مش كلام صاحب النقاش"));
    box.append(el("div", "t", out));
  } catch (ex) {
    box.hidden = false;
    box.innerHTML = "";
    box.append(el("div", "h", "الترجمة مامشيت"));
    box.append(el("div", "t", ex?.message || "جرّب تاني."));
  } finally {
    btn.disabled = false;
    btn.textContent = "ترجم النقاش";
  }
});

/* The brand mark is his phoenix. If the picture cannot load for any reason the
   header shows the letter instead of a broken image, and says so to a reader. */
(function brandFallback() {
  const box = $("#brand-mark");
  if (!box) return;
  const img = box.querySelector("img");
  if (!img) return;
  img.addEventListener("error", () => {
    box.classList.add("fallback");
    box.textContent = "ع";
    box.setAttribute("role", "img");
    box.setAttribute("aria-label", "شعار WASLA");
  });
})();

/* ======================= the rest of the tabs, behind المزيد ============ */
on("#nav-more", "click", () => {
  const mod = $("#more-mod");
  if (mod) mod.hidden = !state.isOwner;
  const statsBtn = $("#more-stats");
  if (statsBtn) statsBtn.hidden = !state.isOwner;
  $("#more-modal").hidden = false;
});
on("#more-close", "click", () => { $("#more-modal").hidden = true; });
on("#more-explore", "click", () => { $("#more-modal").hidden = true; openExplore(); });
on("#more-rooms", "click", () => { $("#more-modal").hidden = true; openRooms(); });
on("#more-saved", "click", () => { $("#more-modal").hidden = true; openSaved(); });
on("#more-capsule", "click", () => { $("#more-modal").hidden = true; openCapsules(); });
on("#more-problem", "click", () => { $("#more-modal").hidden = true; $("#problem-error").textContent = ""; $("#problem-modal").hidden = false; });
on("#problem-cancel", "click", () => { $("#problem-modal").hidden = true; });
on("#about-close", "click", () => { $("#about-modal").hidden = true; });
on("#more-about", "click", () => { $("#more-modal").hidden = true; $("#about-modal").hidden = false; });

// Something went wrong: the words go to the same reports queue the app already
// uses, and the screen says plainly that they were sent and that no reply is
// promised. It does not pretend to be a support desk.
on("#problem-send", "click", async () => {
  const err = $("#problem-error");
  const text = ($("#problem-text").value || "").trim();
  err.textContent = "";
  if (!state.user) { err.textContent = "سجّل دخولك الأول عشان نعرف مين بيبلغ."; return; }
  if (text.length < 10) { err.textContent = "اكتب شوية تفاصيل أكتر (١٠ حروف على الأقل)."; return; }
  const btn = $("#problem-send");
  btn.disabled = true;
  try {
    await fileReport({ targetType: "app", targetId: "app", targetOwnerId: null, reason: text });
    $("#problem-text").value = "";
    $("#problem-modal").hidden = true;
    toast("اتبعتت لصاحب الموقع. مفيش رد مضمون، بس هي متسجلة.");
  } catch (ex) {
    err.textContent = ex?.message || "مش عارف أبعت دلوقتي. جرّب تاني.";
  } finally { btn.disabled = false; }
});
on("#more-stats", "click", () => { $("#more-modal").hidden = true; openStats(); });
on("#stats-close", "click", () => { $("#stats-modal").hidden = true; });

// The owner's numbers, from what already exists. Nothing new is counted: there is
// no record of who opened the app, so there is no number for it, and the screen
// says that in one line rather than showing a guess.
async function openStats() {
  if (!state.isOwner) return;
  $("#stats-modal").hidden = false;
  const box = $("#stats-body");
  box.innerHTML = "";
  box.append(el("div", "hint", "بنجمع الأرقام دلوقتي…"));
  const [users, communities, reports] = await Promise.all([
    countCollection("users"), countCollection("communities"), countCollection("reports")
  ]);
  const posts = state.discussions.filter((d) => !d.hidden);
  const comments = posts.reduce((n, d) => n + (d.commentCount || 0), 0);
  box.innerHTML = "";
  const line = (label, value, note) => {
    const row = el("div", "set-row");
    const left = el("div", null);
    left.append(el("div", "lbl", label));
    if (note) left.append(el("div", "hint", note));
    row.append(left, el("div", "lbl", value));
    box.append(row);
  };
  const num = (r, cappedNote) => (r.n === null ? "مش متاح" : String(r.n) + (r.capped ? " (على الأقل)" : ""));
  line("حسابات", num(users), users.n === null ? "مش قادر أقرا القايمة." : null);
  line("نقاشات", String(posts.length), "النقاشات اللي الحساب ده يقدر يقراها: النقاشات المقفولة لغير صاحبها مش بتتحسب.");
  line("تعليقات", String(comments), "مجموع عدّاد التعليقات على النقاشات اللي فوق.");
  line("مجتمعات", num(communities), null);
  line("إبلاغات", num(reports), reports.n === null ? "الإبلاغات بتتقرا لصاحب الموقع بس." : null);
  line("فتحوا التطبيق", "مش بنقيسه", "مفيش سجل لفتح التطبيق، ومش هنخترع رقم. لو عايزه بعدين، بيحتاج عدّاد جديد وانت اللي تقرر.");
}
on("#capsule-close", "click", () => { $("#capsule-modal").hidden = true; });

// A time capsule: written now, locked until its date by the rules, then readable
// by anyone with its link. The app says that plainly rather than implying it will
// turn up in the feed.
function capsuleDateText(ts) {
  const ms = ts && typeof ts.toMillis === "function" ? ts.toMillis() : 0;
  if (!ms) return "";
  try { return new Intl.DateTimeFormat("ar-EG", { dateStyle: "medium" }).format(new Date(ms)); }
  catch (e) { return new Date(ms).toISOString().slice(0, 10); }
}

function openCapsules() {
  if (!state.user) { show("auth"); return; }
  $("#capsule-error").textContent = "";
  $("#capsule-modal").hidden = false;
  if (state.capsuleUnsub) { try { state.capsuleUnsub(); } catch {} }
  state.capsuleUnsub = watchMyCapsules(state.user.uid, (rows) => {
    const box = $("#capsule-list");
    if (!box) return;
    box.innerHTML = "";
    if (!rows.length) { box.append(el("div", "hint", "مفيش كبسولات لسه.")); return; }
    rows.forEach((c) => {
      const open = (c.publishAt?.toMillis?.() || 0) <= Date.now();
      const row = el("div", "set-row");
      const left = el("div", null);
      left.append(el("div", "lbl", c.title || "كبسولة"));
      left.append(el("div", "hint", (open ? "اتفتحت · " : "مقفولة لحد · ") + capsuleDateText(c.publishAt)));
      const b = el("button", "btn ghost", open ? "افتح" : "اللينك");
      b.type = "button";
      b.addEventListener("click", async () => {
        const link = location.origin + location.pathname + "#c=" + c.id;
        try { await navigator.clipboard.writeText(link); toast(open ? "اللينك اتنسخ. أي حد عنده اللينك يقدر يقراها." : "اللينك اتنسخ. مش هيفتح لحد التاريخ."); }
        catch (e) { toast(link); }
      });
      row.append(left, b);
      box.append(row);
    });
  });
}

on("#capsule-save", "click", async () => {
  const err = $("#capsule-error");
  err.textContent = "";
  const title = $("#capsule-title").value.trim();
  const body = $("#capsule-body").value.trim();
  const day = ($("#capsule-date").value || "").trim();
  if (!body) { err.textContent = "اكتب حاجة الأول."; return; }
  // Day, month, year - the order an Arabic reader expects. The value that gets
  // stored is a real date, so the lock is unaffected by how it was typed.
  const m = day.match(/^\s*(\d{1,2})\s*[\/\-.،]\s*(\d{1,2})\s*[\/\-.،]\s*(\d{4})\s*$/);
  if (!m) { err.textContent = "التاريخ بالشكل ده: يوم/شهر/سنة، مثال 31/01/2027."; return; }
  const dd = Number(m[1]), mm = Number(m[2]), yy = Number(m[3]);
  const when = new Date(yy, mm - 1, dd, 9, 0, 0);
  if (when.getFullYear() !== yy || when.getMonth() !== mm - 1 || when.getDate() !== dd) {
    err.textContent = "التاريخ ده مش موجود في التقويم. راجعه.";
    return;
  }
  if (when.getTime() <= Date.now()) { err.textContent = "التاريخ لازم يكون في المستقبل."; return; }
  const btn = $("#capsule-save");
  btn.disabled = true;
  try {
    await createCapsule({ title, body, publishAt: when });
    $("#capsule-title").value = ""; $("#capsule-body").value = ""; $("#capsule-date").value = "";
    toast("اتقفلت. هتفتح يوم " + capsuleDateText({ toMillis: () => when.getTime() }) + "، وباللينك بس.");
  } catch (ex) {
    err.textContent = ex?.message || "مش عارف أقفلها";
  } finally { btn.disabled = false; }
});

// A capsule link: opened from the address, never listed for anyone else.
async function openCapsuleLink(id) {
  try {
    const c = await getCapsule(id);
    if (!c) { toast("الكبسولة دي مش موجودة."); return; }
    const box = el("div", "story-view");
    box.style.background = "rgba(6,4,12,.88)";
    const card = el("div", "story-card");
    card.style.background = "#1a1126";
    card.append(el("div", null, c.title || ""));
    card.append(el("div", null, c.body || ""));
    card.append(el("div", "meta", (c.authorName || "مستخدم") + " · " + capsuleDateText(c.publishAt)));
    const close = el("button", "story-close", "×");
    close.type = "button";
    close.addEventListener("click", () => box.remove());
    box.append(card, close);
    document.body.append(box);
  } catch (e) {
    toast("الكبسولة دي مقفولة لحد تاريخها.");
  }
}
on("#more-mod", "click", () => { $("#more-modal").hidden = true; openModeration(); });

/* ======================= the pre-launch gate ============================= */
// 1. Terms and privacy, as a draft he has to read before they go live.
const LEGAL = {
  terms: [
    ["مسودة للمراجعة", "النص ده مسودة كتبها فريق البناء، ومحتاج مراجعة صاحب الموقع قبل ما يبقى نهائي. أي حاجة هنا مش استشارة قانونية."],
    ["الخدمة", "WASLA منصة نقاشات. تقدر تقرا كزائر، وتحتاج حساب عشان تنشر أو تعلّق أو تبعت رسالة."],
    ["حسابك", "انت مسؤول عن الباسورد وعن كل حاجة تتحصل من حسابك. الاسم اللي بتكتبه والصور اللي بتحطها مسؤوليتك."],
    ["اللي ممنوع", "ممنوع التهديد، والكراهية، والتحرش، ونشر بيانات حد من غير إذنه، والإعلانات المتخفية، وأي محتوى مخالف للقانون. ممنوع كمان استخدام آلي لجمع المحتوى أو إغراق الموقع."],
    ["المحتوى بتاعك", "انت بتحتفظ بملكية كلامك. لما تنشر، انت بتدّي المنصة حق إنها تعرضه وبتخزنه عشان تشتغل الخدمة، وده بس."],
    ["الإشراف", "صاحب الموقع يقدر يخفي محتوى أو يشيله أو يوقف حساب، بسبب مكتوب ومسجّل. الإيقاف ممكن يكون لمدة أو دائم."],
    ["الذكاء الاصطناعي", "الملخصات والأسئلة والترجمة بتتولد آليًا من كلام المشاركين. مش أحكام، ومش آراء المنصة، وممكن تغلط. المصادر بتتعرض عشان تراجعها بنفسك."],
    ["الأغاني على الصورة", "لو حطيت لينك أغنية على صورتك، انت المسؤول عنه وعن أي حقوق فيه، مش المنصة. المنصة بتعرض اللينك بس، ومش بتخزن الصوت ولا بتنزّله."],
    ["الاستطلاعات", "نتايج التصويت بتعبّر عن اللي شاركوا بس، مش عن كل الناس، ومش معناها إن الرأي الأكتر صح."],
    ["إيقاف الخدمة", "المنصة ممكن تتغير أو تتوقف. بنحاول ننبه قبل أي حاجة كبيرة، لكن مفيش ضمان إن الخدمة هتفضل شغالة للأبد."],
    ["التواصل", "أي شكوى أو طلب بيتبعت من شاشة الإبلاغات جوه الموقع، وبتوصل لصاحب الموقع."]
  ],
  privacy: [
    ["مسودة للمراجعة", "النص ده مسودة، ومحتاج مراجعة صاحب الموقع قبل النشر. مش استشارة قانونية."],
    ["إيه اللي بنجمعه", "الإيميل والباسورد (الباسورد مشفّر ومحدش بيشوفه)، والاسم اللي تختاره، والصورة لو حطيتها، والنقاشات والتعليقات واللايكات والرسائل اللي بتكتبها، والتصويتات، والإبلاغات اللي بتبعتها، وبيانات تقنية بسيطة زي نوع الجهاز ووقت آخر ظهور."],
    ["إيه اللي بيبان للناس", "اسمك وصورتك ونقاشاتك وتعليقاتك وردودك ولايكاتك وتصويتاتك في الاستطلاعات، وأي حاجة تنشرها في مجتمع، ولينك الأغنية لو حطيت واحد على صورتك. القصص بتختفي من العرض بعد ٢٤ ساعة."],
    ["إيه اللي بيبقى خاص", "الرسائل الخاصة بتشوفها انت والطرف التاني بس، والإبلاغات بيشوفها صاحب الموقع بس، والمحفوظات والإعدادات والجلسات بتاعتك انت بس. لو مسحت رسالة «من عندك»، بتختفي من شاشتك وبتفضل عند الطرف التاني."],
    ["الذكاء الاصطناعي", "لما تطلب ملخص أو سؤال أو ترجمة، بيتبعت نص النقاش لخدمة Gemini من جوجل عشان ترد. مش بيتبعت إيميلك ولا باسوردك. الردود بتتخزن مع النقاش عشان تظهر لكل اللي بيقرا."],
    ["الصور والصوت", "الصور والتسجيلات بتترفع لـCloudinary، والملفات بتتصغّر على جهازك قبل الرفع. الصوت محدود بدقيقة."],
    ["مين بيشوف بياناتك", "محدش بيبيع بياناتك. مفيش إعلانات موجهة. الخدمات اللي بتشتغل معانا هي Firebase من جوجل للتخزين والدخول، وخدمات جوجل (Gemini وApps Script) للذكاء الاصطناعي، وCloudinary للصور والصوت."],
    ["مدة الاحتفاظ", "بنحتفظ بالمحتوى طول ما الحساب موجود. القصص بتختفي من العرض بعد ٢٤ ساعة، والإشعارات بتتحوّل لمقروءة لما تفتحها."],
    ["حذف حسابك", "من شاشة الإعدادات، «حذف حسابي» بيمسح حساب الدخول والبروفايل والإعدادات والأجهزة والمحفوظات والتنبيهات والتصويتات. نقاشاتك وتعليقاتك بتفضل معروضة من غير اسمك، لأنها بقت جزء من نقاش ناس تانية. وصورة ملفك بتتشال من حسابك، لكن الملف نفسه ممكن يفضل متخزن على خدمة الصور، ولو عايز يتشال اكتب طلب من شاشة الإبلاغات."],
    ["حقوقك", "تقدر تطلب نسخة من بياناتك أو تصحيحها أو حذفها من شاشة الإبلاغات، والطلب بيوصل لصاحب الموقع. الحذف الكامل لحسابك تقدر تعمله بنفسك من الإعدادات."],
    ["الأطفال", "المنصة مش للأطفال تحت ١٣ سنة."]
  ]
};

function renderLegal(kind) {
  const body = $(kind === "terms" ? "#terms-body" : "#privacy-body");
  if (!body) return;
  body.innerHTML = "";
  LEGAL[kind].forEach(([title, text], i) => {
    if (i === 0 && title === "مسودة للمراجعة") {
      body.append(el("div", "draft", text));
      return;
    }
    body.append(el("h2", null, title));
    body.append(el("p", null, text));
  });
}

function openLegal(kind) {
  state.legalBack = state.screen;
  show(kind === "terms" ? "terms" : "privacy");
  renderLegal(kind);
}

document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-legal]");
  if (b) openLegal(b.getAttribute("data-legal"));
});
on("#terms-back", "click", () => show(state.legalBack || "feed"));
on("#privacy-back", "click", () => show(state.legalBack || "feed"));

// 2. Email verification: said plainly, with a way to send again.
function renderVerifyBanner() {
  const box = $("#verify-banner");
  if (!box) return;
  const u = state.user;
  const need = Boolean(u) && u.emailVerified === false;
  box.hidden = !need;
}

on("#verify-send", "click", async () => {
  const btn = $("#verify-send");
  btn.disabled = true;
  btn.textContent = "بنبعت…";
  try {
    await sendVerification();
    btn.textContent = "اتبعت. شوف إيميلك.";
  } catch (ex) {
    btn.textContent = ex?.code === "auth/too-many-requests" ? "جرّب بعد شوية." : "الرابط مامشيش.";
  } finally { setTimeout(() => { btn.disabled = false; }, 3000); }
});

// 3. Sessions and devices.
async function startMySession() {
  if (!state.user) return;
  if (state.sessionId) return;
  try {
    state.sessionId = await startSession(state.user.uid);
    if (state.sessionTimer) clearInterval(state.sessionTimer);
    state.sessionTimer = setInterval(() => {
      if (state.user && state.sessionId) touchSession(state.user.uid, state.sessionId);
    }, 120000);
    if (state.mySessionUnsub) { try { state.mySessionUnsub(); } catch {} }
    // If this device's own session disappears, someone cleared it from
    // somewhere else, so this device signs itself out.
    state.mySessionUnsub = watchMySession(state.user.uid, state.sessionId, (s) => {
      // While an account is being deleted its own session is removed on
      // purpose. Signing out here would cancel the deletion halfway.
      if (state.deleting) return;
      if (!s) {
        if (state.sessionTimer) clearInterval(state.sessionTimer);
        state.sessionId = null;
        signOutUser();
      }
    });
  } catch (ex) { console.error(ex); }
}

function renderSessions() {
  const box = $("#sessions-box");
  if (!box) return;
  box.innerHTML = "";
  if (!state.sessions.length) { box.append(el("div", "empty", "مفيش جلسات مسجّلة.")); return; }
  state.sessions.forEach((s) => {
    const row = el("div", "sess-row");
    const left = el("div", null);
    left.append(el("div", null, (s.device || "جهاز") + (s.id === state.sessionId ? " · الجهاز ده" : "")));
    left.append(el("div", "meta", timeAgo(s.lastSeen || s.createdAt)));
    row.append(left);
    if (s.id !== state.sessionId) {
      const out = el("button", "mini", "خروج");
      out.type = "button";
      out.style.cssText = "background:none;border:0;color:var(--accent);font:inherit;font-size:12px;text-decoration:underline;cursor:pointer";
      out.addEventListener("click", async () => {
        out.disabled = true;
        try { await endSession(state.user.uid, s.id); } catch (ex) { console.error(ex); }
        finally { out.disabled = false; }
      });
      row.append(out);
    }
    box.append(row);
  });
}

/* ----- my own data, one file, from my own account ------------------------ */
// Built in the browser from what the rules let a person read about themselves.
// It is a download, not an email, so nothing leaves the device.
on("#export-data", "click", async () => {
  if (!state.user) { show("auth"); return; }
  const btn = $("#export-data");
  if (!btn) return;
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = "بنجهّز الملف…";
  try {
    const data = await exportMyData();
    const blob = new Blob([JSON.stringify(data, null, 1)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
    a.href = url;
    a.download = `echo-my-data-${stamp}.json`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    const c = data.counts;
    toast(`اتنزّل ملفك: ${c.discussions} نقاش · ${c.comments} تعليق · ${c.messages} رسالة.`);
  } catch (ex) {
    toast(ex?.message || "مش عارف أجهّز الملف");
  } finally {
    btn.disabled = false;
    btn.textContent = old;
  }
});

on("#sessions-out-all", "click", async () => {
  if (!state.user) return;
  if (!(await askConfirm("هتخرج من كل الأجهزة، بما فيها الجهاز ده. متأكد؟"))) return;
  const btn = $("#sessions-out-all");
  btn.disabled = true;
  try {
    await clearAllSessions(state.user.uid);
    state.sessionId = null;
    await signOutUser();
  } catch (ex) {
    toast(ex?.message || "مش عارف أخرج من الأجهزة");
  } finally { btn.disabled = false; }
});
