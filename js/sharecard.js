// ---------------------------------------------------------------------------
// ECHO — sharing a discussion's summary as a picture.
//
// The card is drawn here, in the app's own colours, with the same Cairo font the
// page already loads. Nothing is screenshotted: a screenshot of a webpage looks
// like a screenshot, and it carries whatever the person's screen happened to
// show. This draws a fixed 1080x1350 card with the question, the strongest
// points and the mark, so what a person sends to a friend looks made on purpose.
//
// Nothing on the card claims anything the app does not do: the counts come from
// the comments, and the footnote says the summary is machine-made from them.
// ---------------------------------------------------------------------------

const W = 1080;
const H = 1350;
const M = 78;                 // side margin
const SITE = "muhamadnuwr3.github.io/echo";
const MARK_SRC = "./icons/mark.png";

const COL = {
  bg0: "#0b0710",
  bg1: "#170d23",
  ink: "#f4eefb",
  muted: "#b9a9d1",
  muted2: "#8b7aa6",
  accent: "#a855f7",
  accent2: "#e0399b",
  for: "#3ddc97"
};

const font = (weight, px) => `${weight} ${px}px Cairo, "Noto Sans Arabic", "Segoe UI", sans-serif`;

// The font is fetched per unicode-range subset, so it is asked for with Arabic
// text. Asking with Latin would load a subset without a single Arabic glyph and
// the card would fall back to whatever the phone has.
async function ensureFonts() {
  const sample = "ملخص النقاش آراء الناس";
  const loads = [
    document.fonts.load(font(700, 56), sample),
    document.fonts.load(font(600, 36), sample),
    document.fonts.load(font(400, 28), sample)
  ];
  try { await Promise.all(loads); } catch (e) { /* the fallback stack still draws */ }
  try { await document.fonts.ready; } catch (e) {}
}

function loadImage(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    try { img.src = new URL(src, document.baseURI).href; } catch (e) { img.src = src; }
  });
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// Words are measured one by one and packed into lines. Arabic letters are
// joined by the browser's own text engine at fillText time, so a line drawn
// here comes out shaped and connected exactly like a line on the page.
function wrap(ctx, text, maxWidth) {
  const words = String(text || "").replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  const lines = [];
  let line = "";
  for (const word of words) {
    const next = line ? line + " " + word : word;
    if (ctx.measureText(next).width <= maxWidth || !line) {
      line = next;
    } else {
      lines.push(line);
      line = word;
    }
    // A single word wider than the line (a long link, a run with no spaces) is
    // cut by character so it cannot bleed off the card.
    if (!line.includes(" ") && ctx.measureText(line).width > maxWidth) {
      let cut = line;
      while (ctx.measureText(cut).width > maxWidth && cut.length > 1) cut = cut.slice(0, -1);
      if (cut.length < line.length) {
        lines.push(cut);
        line = line.slice(cut.length);
      }
    }
  }
  if (line) lines.push(line);
  return lines;
}

function drawLines(ctx, lines, x, y, lh, max) {
  const shown = lines.slice(0, max);
  shown.forEach((l, i) => ctx.fillText(l, x, y + i * lh));
  if (lines.length > max && shown.length) {
    const last = shown[shown.length - 1];
    ctx.fillText(last.replace(/\s+\S*$/, "") + " …", x, y + (shown.length - 1) * lh);
  }
  return shown.length;
}

// Points that carry a count of people say it; points that do not say nothing.
// A made-up number on a shared card would be a claim the app cannot back.
function pointMeasure(p) {
  const people = Number(p.people) || 0;
  const likes = Number(p.likes) || 0;
  if (!people) return "";
  const bits = [`${people} ${people === 1 ? "شخص" : "أشخاص"}`];
  if (likes > 0) bits.push(`${likes} لايك`);
  return bits.join(" · ");
}

/**
 * Draw the share card.
 * @param {{question:string, points:Array<{text:string,people?:number,likes?:number}>,
 *          comments?:number, people?:number, mark?:string}} data
 * @returns {Promise<HTMLCanvasElement>}
 */
export async function renderSummaryCard(data) {
  await ensureFonts();
  const mark = await loadImage(data.mark || MARK_SRC);

  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  ctx.direction = "rtl";
  ctx.textAlign = "right";
  ctx.textBaseline = "alphabetic";

  // ---- ground: the app's near-black purple, with the mark's two colours
  // glowing faintly in the corners so the card reads as ECHO at a glance.
  const bg = ctx.createLinearGradient(0, 0, W * 0.4, H);
  bg.addColorStop(0, COL.bg1);
  bg.addColorStop(0.55, COL.bg0);
  bg.addColorStop(1, "#0d0813");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  const glowA = ctx.createRadialGradient(W - 60, 40, 10, W - 60, 40, 620);
  glowA.addColorStop(0, "rgba(168,85,247,.30)");
  glowA.addColorStop(1, "rgba(168,85,247,0)");
  ctx.fillStyle = glowA;
  ctx.fillRect(0, 0, W, H);

  const glowB = ctx.createRadialGradient(40, H - 20, 10, 40, H - 20, 560);
  glowB.addColorStop(0, "rgba(224,57,155,.22)");
  glowB.addColorStop(1, "rgba(224,57,155,0)");
  ctx.fillStyle = glowB;
  ctx.fillRect(0, 0, W, H);

  // ---- header: the phoenix, the name, and what this card is
  const rightX = W - M;
  const hy = 132;
  if (mark) {
    const size = 66;
    ctx.drawImage(mark, rightX - size, hy - size + 10, size, size);
  }
  ctx.fillStyle = COL.ink;
  ctx.font = font(700, 42);
  ctx.fillText("إيكو", rightX - 92, hy);

  ctx.fillStyle = COL.muted2;
  ctx.font = font(400, 24);
  ctx.direction = "ltr";
  ctx.textAlign = "left";
  ctx.fillText("ECHO · WASLA", M, hy - 4);
  ctx.direction = "rtl";
  ctx.textAlign = "right";

  ctx.strokeStyle = "rgba(168,85,247,.35)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(M, 176);
  ctx.lineTo(rightX, 176);
  ctx.stroke();

  // ---- everything between the header and the footer is measured first, then
  // drawn, so the block can be centred in the space it has instead of leaving a
  // dead band above the footer on a short summary.
  const footerTop = H - 196;
  const top = 214;
  const bottom = footerTop - 34;
  const qLabelH = 52;
  const qLh = 76;
  const textRight = rightX - 44;
  const pointsLabelH = 66;
  const measureLine = 42;

  ctx.font = font(700, 56);
  const qLines = wrap(ctx, data.question || "نقاش", W - M * 2);
  const qShown = Math.min(qLines.length, 4);
  const qH = qLabelH + qShown * qLh;

  let points = (data.points || []).filter((p) => p && String(p.text || "").trim()).slice(0, 4);

  const measure = () => {
    ctx.font = font(400, 34);
    const blocks = points.map((p) => {
      const lines = wrap(ctx, p.text, W - M * 2 - 44);
      const shown = Math.min(lines.length, 3);
      const h = shown * 52 + (pointMeasure(p) ? measureLine : 0);
      return { p, lines, shown, h };
    });
    return blocks;
  };

  let blocks = measure();
  let pointsH = blocks.reduce((n, b) => n + b.h, 0);
  const gapFor = (n, h) => {
    if (!n) return 0;
    const spare = bottom - top - qH - pointsLabelH - h - 40;
    return Math.max(0, Math.min(92, spare / n));
  };

  // Drop the weakest points until the block fits. The card is a fixed size, so
  // something has to give, and the least useful point is the one that goes.
  let gap = gapFor(blocks.length, pointsH);
  while (blocks.length > 1 && top + qH + 40 + pointsLabelH + pointsH + gap * blocks.length > bottom) {
    points.pop();
    blocks = measure();
    pointsH = blocks.reduce((n, b) => n + b.h, 0);
    gap = gapFor(blocks.length, pointsH);
  }

  const contentH = qH + (blocks.length ? 40 + pointsLabelH + pointsH + gap * blocks.length : 0);
  const shift = Math.max(0, Math.min(96, (bottom - top - contentH) / 3));
  let y = top + shift;

  // ---- the question
  ctx.fillStyle = COL.accent;
  ctx.font = font(600, 27);
  ctx.fillText("سؤال النقاش", rightX, y + 8);
  y += qLabelH;

  ctx.fillStyle = COL.ink;
  ctx.font = font(700, 56);
  const shownQ = drawLines(ctx, qLines, rightX, y + 18, qLh, 4);
  y += shownQ * qLh + 40;

  // ---- the points
  if (blocks.length) {
    ctx.fillStyle = COL.muted2;
    ctx.font = font(600, 26);
    ctx.fillText("أهم النقاط", rightX, y + 22);
    y += pointsLabelH;

    for (const b of blocks) {
      // A violet dot marks the start of each point instead of a rank number:
      // the order follows how often people said it, and a "1" would read like
      // a ranking of who is right.
      ctx.fillStyle = COL.accent;
      ctx.beginPath();
      ctx.arc(rightX - 13, y - 11, 7, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = COL.ink;
      ctx.font = font(400, 34);
      b.lines.slice(0, b.shown).forEach((line, i) => ctx.fillText(line, textRight, y + i * 52));

      const m = pointMeasure(b.p);
      if (m) {
        ctx.fillStyle = COL.muted2;
        ctx.font = font(400, 24);
        ctx.fillText(m, textRight, y + b.shown * 52 + 10);
      }
      y += b.h + gap;
    }
  }

  // A short summary leaves room under the points. Rather than a dead band, the
  // phoenix sits there, faint, so the card still reads as finished.
  const leftover = bottom - y;
  if (mark && leftover > 210) {
    const size = Math.min(400, leftover - 40);
    ctx.save();
    ctx.globalAlpha = 0.10;
    ctx.drawImage(mark, (W - size) / 2, y + (leftover - size) / 2, size, size);
    ctx.restore();
  }

  // ---- footer: the mark again, the address, and what the card is
  ctx.strokeStyle = "rgba(185,169,209,.20)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(M, footerTop);
  ctx.lineTo(rightX, footerTop);
  ctx.stroke();

  const fY = footerTop + 62;
  if (mark) ctx.drawImage(mark, rightX - 44, fY - 44, 44, 44);
  ctx.fillStyle = COL.ink;
  ctx.font = font(600, 26);
  ctx.fillText("إيكو — نقاشات بتلخّص آراء الناس", rightX - 62, fY - 2);

  ctx.direction = "ltr";
  ctx.textAlign = "left";
  ctx.fillStyle = COL.accent;
  ctx.font = font(600, 26);
  ctx.fillText(SITE, M, fY - 2);
  ctx.direction = "rtl";
  ctx.textAlign = "right";

  const nComments = Number(data.comments) || 0;
  const nPeople = Number(data.people) || 0;
  let note = "ملخص آلي مبني على كلام المشاركين، مش حكم على النقاش.";
  if (nComments) {
    note = `ملخص آلي مبني على ${nComments} تعليق${nPeople ? ` من ${nPeople} أشخاص` : ""}، مش حكم على النقاش.`;
  }
  ctx.fillStyle = COL.muted2;
  ctx.font = font(400, 23);
  ctx.fillText(note, rightX, fY + 44);

  return canvas;
}

function toBlob(canvas) {
  return new Promise((resolve, reject) => {
    if (canvas.toBlob) {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("empty image"))), "image/png");
    } else {
      reject(new Error("no blob"));
    }
  });
}

/**
 * Send the card to the phone's share sheet, or download it when the browser has
 * no share sheet (a desktop browser, an older Android). Resolves with what
 * happened so the page can say it in its own words.
 * @returns {Promise<"shared"|"downloaded"|"cancelled">}
 */
export async function shareCard(canvas, { fileName = "echo-summary.png", text = "" } = {}) {
  const blob = await toBlob(canvas);
  const file = new File([blob], fileName, { type: "image/png" });
  const nav = navigator;
  if (nav.canShare && nav.share) {
    let ok = false;
    try { ok = nav.canShare({ files: [file] }); } catch (e) { ok = false; }
    if (ok) {
      try {
        await nav.share({ files: [file], text });
        return "shared";
      } catch (ex) {
        // The person closed the share sheet. That is not a failure and must not
        // turn into a download they did not ask for.
        if (ex && (ex.name === "AbortError" || ex.name === "NotAllowedError")) return "cancelled";
        // Anything else: fall through to the download rather than lose the card.
      }
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 20000);
  return "downloaded";
}
