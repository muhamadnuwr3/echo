// ---------------------------------------------------------------------------
// Gemini call. Runs in the browser on purpose: the free tier needs no billing
// account and no server. The key is referrer-restricted to this site, so a
// stolen copy fails anywhere else. When WASLA grows a backend this moves behind
// one route and the prompt below stays as it is.
// ---------------------------------------------------------------------------
import { gemini } from "./config.js";

export const aiEnabled = Boolean(gemini.apiKey && gemini.apiKey.length > 10);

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

function clean(list, valid, mapText) {
  return (Array.isArray(list) ? list : [])
    .map((item) => {
      const ids = (Array.isArray(item.commentIds) ? item.commentIds : []).filter((id) => valid.has(id));
      return { ...item, commentIds: [...new Set(ids)], text: mapText(item) };
    })
    .filter((item) => item.text && item.commentIds.length > 0);
}

async function callGemini(model, system, userPrompt) {
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${gemini.apiKey}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: userPrompt }] }],
        generationConfig: {
          temperature: 0.25,
          responseMimeType: "application/json",
          maxOutputTokens: 4096,
          thinkingConfig: { thinkingBudget: 0 }
        }
      })
    }
  );
  if (res.status === 503 || res.status === 429) {
    await new Promise((r) => setTimeout(r, 1800));
    return callGemini(model, system, userPrompt);
  }
  return res;
}

export async function generateSummary({ title, body, comments }) {
  const valid = new Set(comments.map((c) => c.id));
  const userPrompt = buildPrompt({ title, body, comments });

  let res = null;
  let lastError = null;
  for (const model of [gemini.model, gemini.fallbackModel].filter(Boolean)) {
    res = await callGemini(model, SYSTEM, userPrompt);
    if (res.ok) break;
    lastError = `Gemini ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`;
    res = null;
  }
  if (!res) throw new Error(lastError || "تعذر الوصول لموديل الذكاء الاصطناعي");

  const json = await res.json();
  const raw = json?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "";
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    parsed = JSON.parse(raw.slice(start, end + 1));
  }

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
    model: gemini.model,
    generatedAt: Date.now(),
    basedOnCount: comments.length
  };

  const usable = out.fusha.points.length + out.clusters.length + out.agreements.length + out.disagreements.length;
  if (!usable) throw new Error("الملخص رجع فاضي، جرّب تاني");
  return out;
}
