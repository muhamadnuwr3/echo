// ---------------------------------------------------------------------------
// Gemini summarisation.
//
// The key never lives in this page. The browser calls a small Apps Script web
// app on the same Google account, which holds the key and forwards the request.
// A direct-to-Gemini path stays here for a private deployment where a key in the
// page is acceptable; it is off unless config.js carries a key.
// ---------------------------------------------------------------------------
import { gemini } from "./config.js";
import { auth } from "./api.js";

const hasEndpoint = Boolean(gemini.endpoint && gemini.endpoint.indexOf("https://") === 0);
const hasKey = Boolean(gemini.apiKey && gemini.apiKey.length > 10);
export const aiEnabled = hasEndpoint || hasKey;

const SYSTEM = [
  "أنت محلل نقاشات عربي محترف. بتقرا تعليقات نقاش وترجّع تحليل منظم بصيغة JSON فقط.",
  "قواعد صارمة:",
  "1. استخدم بس التعليقات اللي اتبعتتلك. ممنوع تخترع أو تعدّل معرّف تعليق.",
  "2. كل نقطة لازم يكون معاها معرّفات التعليقات اللي اتبنت عليها، من القايمة اللي اتبعتتلك بالحرف.",
  "3. لو مفيش تعليقات بتأيد فكرة، متخترعش رأي. سيب القايمة فاضية.",
  "4. اكتب بالفصحى في fusha، وبالعامية المصرية في egyptian (زي ما المصريين بيكتبوا على السوشيال ميديا).",
  "5. اجمّع التعليقات المتشابهة في مجموعة واحدة (cluster). متحسبش أعداد ولا تكتبها: الأعداد بتتحسب من البيانات نفسها.",
  "6. ممنوع أي كلام خارج JSON."
].join("\n");

function buildPrompt({ title, body, comments }) {
  const payload = comments.map((c) => ({
    id: c.id,
    author: c.authorName || "مستخدم",
    text: c.body,
    reply_to: c.parentId || null
  }));
  return [
    "الموضوع: " + title,
    body ? "نص الموضوع: " + body : "",
    "",
    "التعليقات (JSON):",
    JSON.stringify(payload),
    "",
    "رجّع JSON بالشكل ده بالظبط:",
    `{
  "fusha": { "overview": "جملتين لتلاتة بتلخص النقاش", "points": [ { "text": "نقطة", "commentIds": ["id1","id2"], "kind": "agreement|disagreement|repeated|context" } ] },
  "egyptian": { "overview": "نفس الملخص بالعامية المصرية", "points": [ { "text": "نقطة", "commentIds": ["id1"], "kind": "agreement|disagreement|repeated|context" } ] },
  "clusters": [ { "label": "اسم المجموعة بالفصحى", "labelEg": "اسم المجموعة بالمصري", "stance": "agree|disagree|mixed", "gist": "الفكرة المشتركة", "commentIds": ["id1","id2"] } ],
  "agreements": [ { "text": "نقطة اتفاق", "commentIds": ["id1"] } ],
  "disagreements": [ { "text": "نقطة خلاف", "commentIds": ["id2","id3"] } ],
  "topOpinions": [ { "text": "الرأي الأكتر تكرارًا", "commentIds": ["id1","id2","id3"] } ],
  "openQuestions": [ { "text": "سؤال اتسأل ومحدش رد عليه", "commentIds": ["id1"] } ]
}`,
    "",
    "خلي بالك: commentIds لازم تكون معرّفات موجودة في القايمة فوق بالحرف. متكتبش أي أرقام أو أعداد."
  ].filter(Boolean).join("\n");
}

/* ------------------------------ transports ------------------------------ */
// The endpoint spends real quota, so every call carries the Firebase ID token
// of the person signed in. The script verifies it with Google before spending
// anything: the shared token in the page is not enough on its own.
async function idToken() {
  const u = auth.currentUser;
  if (!u) return null;
  try { return await u.getIdToken(); } catch { return null; }
}

async function callEndpoint(prompt, mode) {
  // text/plain keeps this a "simple request" so the browser sends no preflight,
  // which Apps Script cannot answer.
  const fresh = await idToken();
  if (!fresh) throw new Error("سجّل دخولك الأول عشان تستخدم الذكاء الاصطناعي");
  const res = await fetch(gemini.endpoint, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify({ token: gemini.token, idToken: fresh, prompt, mode: mode || "summary" })
  });
  if (!res.ok) throw new Error(`الخدمة ردت ${res.status}`);
  const data = await res.json();
  if (data.error) {
    if (data.error === "unauthorized") throw new Error("الخدمة رفضت الطلب: سجّل دخولك تاني وجرّب.");
    throw new Error(data.error);
  }
  if (mode === "ask") return data.answer || null;
  if (mode === "translate") return data.translation || null;
  if (!data.summary) throw new Error("الخدمة رجعت رد فاضي");
  return data.summary;
}

async function callDirect(prompt) {
  const models = [gemini.model, gemini.fallbackModel].filter(Boolean);
  let lastError = null;
  for (const model of models) {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${gemini.apiKey}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM }] },
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.25,
            responseMimeType: "application/json",
            maxOutputTokens: 4096,
            thinkingConfig: { thinkingBudget: 0 }
          }
        })
      }
    );
    if (res.ok) {
      const data = await res.json();
      const raw = (data?.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
      return parseJson(raw);
    }
    lastError = `Gemini ${res.status}`;
    if (res.status !== 503 && res.status !== 429) break;
  }
  throw new Error(lastError || "تعذر الوصول للموديل");
}

function parseJson(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    const s = raw.indexOf("{");
    const t = raw.lastIndexOf("}");
    return JSON.parse(raw.slice(s, t + 1));
  }
}

/* ------------------------------ validation ------------------------------ */
function clean(list, valid, mapText) {
  return (Array.isArray(list) ? list : [])
    .map((item) => {
      const ids = (Array.isArray(item.commentIds) ? item.commentIds : []).filter((id) => valid.has(id));
      return { ...item, commentIds: [...new Set(ids)], text: mapText(item) };
    })
    .filter((item) => item.text && item.commentIds.length > 0);
}

function normalize(parsed, comments) {
  const byId = new Map(comments.map((c) => [c.id, c]));

  // Everything the summary claims is measured from the comments themselves:
  // how many different people said it, and how much reaction those comments
  // drew. The model supplies the grouping and the wording, never the numbers.
  const measure = (ids) => {
    const seen = new Set();
    let likes = 0;
    ids.forEach((id) => {
      const c = byId.get(id);
      if (!c) return;
      if (c.authorId) seen.add(c.authorId);
      likes += (c.likedBy || []).length;
    });
    return { people: seen.size, likes };
  };

  const withMeasure = (item) => {
    const ids = [...new Set((Array.isArray(item.commentIds) ? item.commentIds : []).filter((id) => byId.has(id)))];
    const { people, likes } = measure(ids);
    return { ...item, commentIds: ids, people, likes };
  };

  // A point with no real comment behind it is not shown at all. This is what
  // stops the model inventing a claim the discussion never made.
  const keep = (item) => item.text && item.commentIds.length > 0 && item.people > 0;
  const rank = (a, b) => (b.people - a.people) || (b.likes - a.likes) || (b.commentIds.length - a.commentIds.length);

  const cleanList = (list) =>
    (Array.isArray(list) ? list : [])
      .map((item) => withMeasure({ ...item, text: (item.text || "").trim() }))
      .filter(keep)
      .sort(rank);

  const section = (s) => ({
    overview: typeof s?.overview === "string" ? s.overview : "",
    points: cleanList(s?.points)
  });

  const clusters = (Array.isArray(parsed.clusters) ? parsed.clusters : [])
    .map((c) => withMeasure({
      label: (c.label || "").trim(),
      labelEg: (c.labelEg || c.label || "").trim(),
      stance: ["agree", "disagree", "mixed"].includes(c.stance) ? c.stance : "mixed",
      gist: (c.gist || "").trim(),
      commentIds: c.commentIds
    }))
    .filter((c) => c.commentIds.length > 0 && c.people > 0 && (c.label || c.gist))
    .sort(rank);

  const out = {
    fusha: section(parsed.fusha),
    egyptian: section(parsed.egyptian),
    clusters,
    agreements: cleanList(parsed.agreements),
    disagreements: cleanList(parsed.disagreements),
    topOpinions: cleanList(parsed.topOpinions),
    // Questions people actually asked that nobody answered. Every one carries
    // the comment that asked it, so an invented question cannot survive.
    openQuestions: cleanList(parsed.openQuestions).slice(0, 5),
    model: gemini.model || "apps-script",
    generatedAt: Date.now(),
    basedOnCount: comments.length,
    basedOnPeople: new Set(comments.map((c) => c.authorId).filter(Boolean)).size
  };

  const usable = out.fusha.points.length + out.clusters.length + out.agreements.length + out.disagreements.length;
  if (!usable) throw new Error("الملخص رجع فاضي، جرّب تاني");
  return out;
}

export async function generateSummary({ title, body, comments }) {
  const prompt = buildPrompt({ title, body, comments });
  const parsed = hasEndpoint ? await callEndpoint(prompt, "summary") : await callDirect(prompt);
  return normalize(parsed, comments);
}

/* --------------------------- ask about this discussion --------------------------- */
//
// One question, one call. The answer may only come from this discussion's own
// comments, and it must name them. If the discussion does not answer the
// question, the honest answer is «مفيش حاجة في النقاش ده بتجاوب على السؤال», and
// an answer with no usable citation is treated as no answer rather than shown.

const NOT_FOUND = "مفيش حاجة في النقاش ده بتجاوب على السؤال.";

function buildAskPrompt({ title, body, comments, question }) {
  const payload = comments.map((c) => ({
    id: c.id,
    author: c.authorName || "مستخدم",
    text: c.body,
    reply_to: c.parentId || null
  }));
  return [
    "الموضوع: " + (title || ""),
    body ? "نص الموضوع: " + body : "",
    "",
    "التعليقات (JSON):",
    JSON.stringify(payload),
    "",
    "السؤال: " + question,
    "",
    "رجّع JSON بالشكل ده بالظبط:",
    '{"found": true, "text": "الجواب بالعامية المصرية في جملة أو تلاتة", "commentIds": ["id1","id2"]}',
    "أو لو النقاش مش فيه الجواب:",
    '{"found": false, "text": "مفيش حاجة في النقاش ده بتجاوب على السؤال.", "commentIds": []}'
  ].filter(Boolean).join("\n");
}

export async function askDiscussion({ title, body, comments, question }) {
  const prompt = buildAskPrompt({ title, body, comments, question });
  const parsed = hasEndpoint ? await callEndpoint(prompt, "ask") : await callDirect(prompt);
  return normalizeAsk(parsed, comments);
}

function normalizeAsk(parsed, comments) {
  const known = new Set(comments.map((c) => c.id));
  const ids = Array.isArray(parsed?.commentIds) ? parsed.commentIds.filter((id) => known.has(id)) : [];
  const text = String(parsed?.text || "").trim();
  if (!parsed || parsed.found === false) {
    return { found: false, text: text || NOT_FOUND, commentIds: [] };
  }
  // A claim with nothing behind it is not an answer. Drop it rather than show it.
  if (!ids.length) return { found: false, text: NOT_FOUND, commentIds: [] };
  if (!text) return { found: false, text: NOT_FOUND, commentIds: [] };
  return { found: true, text, commentIds: ids };
}


// On demand only: nothing is translated unless someone presses the button, and
// the text that comes back is labelled as a translation wherever it is shown.
export async function translateText({ text, target }) {
  const clean = String(text || "").trim();
  if (!clean) return "";
  const wanted = target === "en" ? "English" : "Arabic";
  const prompt = `Translate the following text into ${wanted}. Keep the meaning and the tone. ` +
    `Return only the translation, with no explanation and no quotes.\n\n${clean}`;
  const out = await callEndpoint(prompt, "translate");
  const text2 = String(out || "").trim();
  if (!text2) throw new Error("مفيش ترجمة رجعت. جرّب تاني.");
  return text2;
}
