import {
  watchAuth, signUp, signIn, signOutUser,
  watchDiscussions, createDiscussion, watchPost, watchComments, addComment,
  watchSummary, lockSummary, saveSummary, releaseLock
} from "./api.js";
import { generateSummary, aiEnabled } from "./ai.js";

const $ = (sel, root = document) => root.querySelector(sel);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

const state = {
  user: null,
  screen: "auth",
  signedOut: false,
  discussions: [],
  postId: null,
  post: null,
  comments: [],
  summary: null,
  generating: false,
  tab: "fusha",
  replyTo: null,
  highlight: new Set(),
  unsubs: []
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

function show(screen) {
  state.screen = screen;
  ["auth", "feed", "post"].forEach((s) => {
    $(`#screen-${s}`).hidden = s !== screen;
  });
  $("#topbar-user").hidden = false;
  $("#topbar-user").textContent = state.user
    ? (state.user.displayName || state.user.email)
    : "دخول";
}

function stopWatching() {
  state.unsubs.forEach((u) => { try { u(); } catch {} });
  state.unsubs = [];
}

/* --------------------------------- auth --------------------------------- */
$("#auth-form").addEventListener("submit", async (e) => {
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
    } else {
      await signIn(email, pass);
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

$("#auth-toggle").addEventListener("click", () => {
  const modeEl = $("#auth-mode");
  const up = modeEl.value === "up";
  modeEl.value = up ? "in" : "up";
  $("#auth-name-row").hidden = up;
  $("#auth-submit").textContent = up ? "دخول" : "إنشاء حساب";
  $("#auth-toggle").textContent = up ? "معنديش حساب، أعمل واحد" : "عندي حساب، أدخل";
  $("#auth-error").textContent = "";
});

$("#topbar-user").addEventListener("click", async () => {
  if (!state.user) { show("auth"); return; }
  stopWatching();
  await signOutUser();
});

/* --------------------------------- feed --------------------------------- */
function renderFeed() {
  const list = $("#feed-list");
  list.innerHTML = "";
  $("#fab-new").hidden = state.signedOut;
  if (state.signedOut) {
    const banner = el("div", "card visitor");
    banner.append(el("div", "post-title", "بتقرا كزائر"));
    banner.append(el("div", "post-preview", "تقدر تفتح أي نقاش وتشوف الملخص. عشان تعلّق أو تفتح نقاش، سجّل دخولك."));
    const b = el("button", "btn", "دخول أو حساب جديد");
    b.type = "button";
    b.addEventListener("click", () => show("auth"));
    banner.append(b);
    list.append(banner);
  }
  if (!state.discussions.length) {
    list.append(el("div", "empty", "لسه مفيش نقاش. ابدأ أول واحد من الزرار اللي تحت."));
    return;
  }
  state.discussions.forEach((d) => {
    const card = el("button", "card post-card");
    card.type = "button";
    const t = el("div", "post-title", d.title);
    const meta = el("div", "post-meta",
      `${d.authorName || "مستخدم"} · ${d.commentCount || 0} تعليق · ${timeAgo(d.lastActivityAt)}`);
    const preview = el("div", "post-preview", (d.body || "").slice(0, 140));
    card.append(t, preview, meta);
    card.addEventListener("click", () => openPost(d.id));
    list.append(card);
  });
}

$("#fab-new").addEventListener("click", () => {
  $("#new-form").reset();
  $("#new-modal").hidden = false;
  $("#new-title").focus();
});
$("#new-cancel").addEventListener("click", () => { $("#new-modal").hidden = true; });
$("#new-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const title = $("#new-title").value.trim();
  const body = $("#new-body").value.trim();
  if (!title) return;
  $("#new-submit").disabled = true;
  try {
    const id = await createDiscussion({ title, body });
    $("#new-modal").hidden = true;
    openPost(id);
  } catch (ex) {
    alert(ex?.message || "مش عارف أنشر النقاش");
  } finally {
    $("#new-submit").disabled = false;
  }
});

$("#post-back").addEventListener("click", () => {
  stopWatching();
  state.postId = null;
  state.post = null;
  state.comments = [];
  state.summary = null;
  show("feed");
});

/* ------------------------------ discussion ------------------------------ */
function openPost(postId) {
  stopWatching();
  state.postId = postId;
  state.post = null;
  state.comments = [];
  state.summary = null;
  state.replyTo = null;
  state.highlight = new Set();
  show("post");
  $("#post-title").textContent = "…";
  $("#post-body").textContent = "";
  $("#summary-panel").innerHTML = "";
  $("#comments-list").innerHTML = "";

  const composer = $(".composer");
  if (composer) composer.hidden = state.signedOut;
  state.unsubs.push(watchPost(postId, (p) => {
    state.post = p;
    if (!p) return;
    $("#post-title").textContent = p.title;
    $("#post-body").textContent = p.body || "";
    $("#post-byline").textContent = `${p.authorName || "مستخدم"} · ${timeAgo(p.createdAt)}`;
    renderSummary();
    scheduleRefresh();
  }));

  state.unsubs.push(watchComments(postId, (cs) => {
    state.comments = cs;
    renderComments();
    renderSummary();
    scheduleRefresh();
  }));

  state.unsubs.push(watchSummary(postId, (s) => {
    // stored as { data: <summary>, generatedAt, basedOnCount, model }
    state.summary = s && s.data
      ? { ...s.data, generatedAt: s.generatedAt ?? s.data.generatedAt, basedOnCount: s.basedOnCount ?? s.data.basedOnCount }
      : null;
    renderSummary();
    scheduleRefresh();
  }));
}

/* ----- summary rendering ----- */
function chip(text, kind) {
  const c = el("span", "chip " + (kind || ""), text);
  return c;
}

function tappable(text, ids, kind) {
  const b = el("button", "src" + (kind ? " " + kind : ""));
  b.type = "button";
  b.dataset.ids = ids.join(",");
  b.append(el("span", "src-text", text));
  b.append(el("span", "src-count", `${ids.length}`));
  b.addEventListener("click", () => openSources(ids));
  return b;
}

function renderSummary() {
  const panel = $("#summary-panel");
  const count = state.comments.length;
  panel.innerHTML = "";

  const head = el("div", "sum-head");
  head.append(el("div", "sum-title", "ملخص النقاش بالذكاء الاصطناعي"));
  const s = state.summary;
  const meta = el("div", "sum-meta");
  if (state.generating) meta.textContent = "بيحدّث الملخص دلوقتي…";
  else if (s) meta.textContent = `مبني على ${s.basedOnCount || 0} تعليق · ${timeAgo(s.generatedAt)}`;
  else if (!aiEnabled) meta.textContent = "الملخص الذكي متوقف في النسخة المنشورة";
  else meta.textContent = count < 2 ? "محتاج تعليقين على الأقل عشان يبدأ" : "لسه مفيش ملخص";
  head.append(meta);
  panel.append(head);

  if (state.generating && !s) {
    panel.append(el("div", "sum-loading", "بنجمع الآراء ونلخصها…"));
    return;
  }
  if (!s) {
    if (!aiEnabled) panel.append(el("div", "sum-loading", "النقاش شغال عادي. الملخص بالذكاء الاصطناعي محتاج مفتاح على السيرفر قبل ما يشتغل هنا."));
    return;
  }

  // dialect tabs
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

  if (active.points?.length) {
    const ul = el("ul", "sum-points");
    active.points.forEach((p) => {
      const li = el("li");
      li.append(tappable(p.text, p.commentIds, p.kind === "disagreement" ? "against" : p.kind === "agreement" ? "for" : ""));
      ul.append(li);
    });
    panel.append(ul);
  }

  if (s.topOpinions?.length) {
    const block = el("div", "sum-block");
    block.append(el("h4", null, "أكتر الآراء تكرارًا"));
    s.topOpinions.slice(0, 4).forEach((o, i) => {
      const row = el("div", "rank-row");
      row.append(el("span", "rank", `${i + 1}`));
      row.append(tappable(`${o.text} (${o.count} تعليق)`, o.commentIds));
      block.append(row);
    });
    panel.append(block);
  }

  const two = el("div", "sum-cols");
  if (s.agreements?.length) {
    const b = el("div", "sum-block agree");
    b.append(el("h4", null, "نقاط الاتفاق"));
    s.agreements.forEach((a) => b.append(tappable(a.text, a.commentIds, "for")));
    two.append(b);
  }
  if (s.disagreements?.length) {
    const b = el("div", "sum-block disagree");
    b.append(el("h4", null, "نقاط الاختلاف"));
    s.disagreements.forEach((a) => b.append(tappable(a.text, a.commentIds, "against")));
    two.append(b);
  }
  if (two.children.length) panel.append(two);

  if (s.clusters?.length) {
    const block = el("div", "sum-block");
    block.append(el("h4", null, "التعليقات المتشابهة اتجمعت في"));
    s.clusters.forEach((c) => {
      const row = el("div", "cluster-row");
      const b = tappable(state.tab === "egyptian" ? c.labelEg : c.label, c.commentIds);
      b.prepend(chip(c.stance === "agree" ? "مؤيد" : c.stance === "disagree" ? "معارض" : "مختلط",
        c.stance === "agree" ? "for" : c.stance === "disagree" ? "against" : ""));
      row.append(b);
      if (c.gist) row.append(el("div", "cluster-gist", c.gist));
      block.append(row);
    });
    panel.append(block);
  }

  if (count > (s.basedOnCount || 0)) {
    panel.append(el("div", "sum-stale", `في ${count - (s.basedOnCount || 0)} تعليق جديد، الملخص بيتحدّث لوحده…`));
  }
}

/* ----- comments ----- */
function renderComments() {
  const list = $("#comments-list");
  list.innerHTML = "";
  const roots = state.comments.filter((c) => !c.parentId);
  const repliesOf = (id) => state.comments.filter((c) => c.parentId === id);

  if (!state.comments.length) {
    list.append(el("div", "empty", "مفيش تعليقات. كن أول واحد يقول رأيه."));
    return;
  }

  const node = (c, isReply) => {
    const wrap = el("div", "comment" + (isReply ? " reply" : "") + (state.highlight.has(c.id) ? " hl" : ""));
    wrap.dataset.cid = c.id;
    const top = el("div", "comment-top");
    top.append(el("span", "comment-author", c.authorName || "مستخدم"));
    top.append(el("span", "comment-time", timeAgo(c.createdAt)));
    const body = el("div", "comment-body", c.body);
    const actions = el("div", "comment-actions");
    const rb = el("button", "link-btn", "رد");
    rb.type = "button";
    rb.addEventListener("click", () => setReply(c));
    actions.append(rb);
    wrap.append(top, body, actions);
    return wrap;
  };

  roots.forEach((c) => {
    list.append(node(c, false));
    repliesOf(c.id).forEach((r) => list.append(node(r, true)));
  });
}

function setReply(c) {
  state.replyTo = c;
  $("#reply-chip").hidden = false;
  $("#reply-chip-text").textContent = `بترد على ${c.authorName || "مستخدم"}: ${c.body.slice(0, 40)}…`;
  $("#comment-input").focus();
}
$("#reply-cancel").addEventListener("click", () => {
  state.replyTo = null;
  $("#reply-chip").hidden = true;
});

$("#comment-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = $("#comment-input");
  const body = input.value.trim();
  if (!body) return;
  const btn = $("#comment-submit");
  btn.disabled = true;
  try {
    await addComment(state.postId, {
      body,
      parentId: state.replyTo?.id || null,
      rootId: state.replyTo ? (state.replyTo.rootId || state.replyTo.id) : null
    });
    input.value = "";
    state.replyTo = null;
    $("#reply-chip").hidden = true;
    scheduleRefresh(6000);
  } catch (ex) {
    alert(ex?.message || "التعليق مبعتش");
  } finally {
    btn.disabled = false;
  }
});

/* ----- source sheet ----- */
function openSources(ids) {
  state.highlight = new Set(ids);
  renderComments();
  const picked = ids.map((id) => state.comments.find((c) => c.id === id)).filter(Boolean);
  const sheet = $("#source-sheet");
  const body = $("#source-sheet-body");
  body.innerHTML = "";
  body.append(el("div", "sheet-title", `النقطة دي مبنية على ${picked.length} تعليق`));
  picked.forEach((c) => {
    const card = el("div", "source-card");
    card.append(el("div", "comment-author", c.authorName || "مستخدم"));
    card.append(el("div", "comment-body", c.body));
    body.append(card);
  });
  sheet.hidden = false;
  const first = $(".comment.hl");
  if (first) first.scrollIntoView({ behavior: "smooth", block: "center" });
}
$("#source-sheet-close").addEventListener("click", () => {
  $("#source-sheet").hidden = true;
  state.highlight = new Set();
  renderComments();
});

/* ----- refresh logic: only regenerate when the discussion actually changed ----- */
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
  if (count < 2) return;
  const s = state.summary;
  const based = s?.basedOnCount || 0;
  if (count <= based) return;
  const generatedAt = s?.generatedAt || 0;
  const age = Date.now() - generatedAt;
  if (age < 20000) {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => maybeRefresh(), 20000 - age + 400);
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
  } catch (ex) {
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
      data: result,
      basedOnCount: comments.length,
      generatedAt: result.generatedAt,
      model: result.model,
      postId
    });
  } catch (ex) {
    console.error("summary failed", ex);
    await releaseLock(postId).catch(() => {});
    $("#summary-panel").dataset.error = ex?.message || "فشل";
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => maybeRefresh(), 30000);
  } finally {
    state.generating = false;
    renderSummary();
  }
}

/* --------------------------------- boot --------------------------------- */
watchAuth((user) => {
  state.user = user;
  state.signedOut = !user;
  stopWatching();
  if (!user) $("#auth-form").reset();
  show("feed");
  state.unsubs.push(watchDiscussions((rows, err) => {
    if (err) { console.error(err); return; }
    state.discussions = rows;
    renderFeed();
  }));
});
