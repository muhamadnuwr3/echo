// ---------------------------------------------------------------------------
// Gemini summarisation.
//
// The key never lives in this page. The browser calls a small Apps Script web
// app on the same Google account, which holds the key and forwards the request.
// A direct-to-Gemini path stays here for a private deployment where a key in the
// page is acceptable; it is off unless config.js carries a key.
// ---------------------------------------------------------------------------
import { gemini } from "./config.js";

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
  "5. اجمّع التعليقات المتشابهة في مجموعة واحدة (cluster) واذكر عدد التعليقات فيها.",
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
  "topOpinions": [ { "text": "الرأي الأكتر تكرارًا", "count": 3, "commentIds": ["id1","id2","id3"] } ]
}`,
    "",
    "خلي بالك: commentIds لازم تكون معرّفات موجودة في القايمة فوق. topOpinions مرتبة من الأكتر تكرارًا للأقل."
  ].filter(Boolean).join("\n");
}

/* ------------------------------ transports ------------------------------ */
async function callEndpoint(prompt) {
  // text/plain keeps this a "simple request" so the browser sends no preflight,
  // which Apps Script cannot answer.
  const res = await fetch(gemini.endpoint, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify({ token: gemini.token, prompt })
  });
  if (!res.ok) throw new Error(`الخدمة ردت ${res.status}`);
  const data = await res.json();
  if (data.error) throw new Error(data.error);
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
  const valid = new Set(comments.map((c) => c.id));
  const section = (s) => ({
    overview: typeof s?.overview === "string" ? s.overview : "",
    points: clean(s?.points, valid, (p) => (p.text || "").trim())
  });

  const clusters = (Array.isArray(parsed.clusters) ? parsed.clusters : [])
    .map((c) => ({
      label: (c.label || "").trim(),
      labelEg: (c.labelEg || c.label || "").trim(),
      stance: ["agree", "disagree", "mixed"].includes(c.stance) ? c.stance : "mixed",
      gist: (c.gist || "").trim(),
      commentIds: (Array.isArray(c.commentIds) ? c.commentIds : []).filter((id) => valid.has(id))
    }))
    .filter((c) => c.commentIds.length > 0)
    .map((c) => ({ ...c, count: c.commentIds.length }))
    .sort((a, b) => b.count - a.count);

  const topOpinions = clean(parsed.topOpinions, valid, (p) => (p.text || "").trim())
    .map((p) => ({ ...p, count: Number(p.count) > 0 ? Number(p.count) : p.commentIds.length }))
    .sort((a, b) => b.count - a.count);

  const out = {
    fusha: section(parsed.fusha),
    egyptian: section(parsed.egyptian),
    clusters,
    agreements: clean(parsed.agreements, valid, (p) => (p.text || "").trim()),
    disagreements: clean(parsed.disagreements, valid, (p) => (p.text || "").trim()),
    topOpinions,
    model: gemini.model || "apps-script",
    generatedAt: Date.now(),
    basedOnCount: comments.length
  };

  const usable = out.fusha.points.length + out.clusters.length + out.agreements.length + out.disagreements.length;
  if (!usable) throw new Error("الملخص رجع فاضي، جرّب تاني");
  return out;
}

export async function generateSummary({ title, body, comments }) {
  const prompt = buildPrompt({ title, body, comments });
  const parsed = hasEndpoint ? await callEndpoint(prompt) : await callDirect(prompt);
  return normalize(parsed, comments);
}
