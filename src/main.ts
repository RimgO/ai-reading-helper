import type { WorkerResponse } from "./worker/ocr.worker";
import type { Detection } from "./engine/deim";
import { MODEL_PRESETS } from "./config/model-config";
import { h, s, renderResult, resultToMarkdown } from "./explain/render";
import { geminiGenerate, geminiProvider, localProvider } from "./explain/providers";
import type { ExplainKind, ExplainProvider, ExplainResult, Level } from "./explain/types";
import {
  addNote, deleteNote, loadNotes, loadRunLog, loadSettings, pushRunLog, saveSettings,
  type Note, type Settings,
} from "./store";

// ───────────────────────── 状態 ─────────────────────────

interface Line { text: string; x: number; y: number; w: number; h: number }
interface Box { x: number; y: number; w: number; h: number }
interface Page {
  url: string;
  blob: Blob;
  w: number;
  h: number;
  lines: Line[];
  figs: Box[];
  stats: string;
}
interface Selection { mode: "text" | "figure"; text: string; crop?: string }

let settings: Settings = loadSettings();
let page: Page | null = null;
let busy: { label: string; ratio: number } | null = null;
let zoom = 1;
const selLines = new Set<number>();
let anchor: number | null = null;
let figBox: Box | null = null;
let cameraOn = false;
let stream: MediaStream | null = null;

function stopCamera(): void {
  stream?.getTracks().forEach((tr) => tr.stop());
  stream = null;
}

const providers: Record<string, ExplainProvider> = {
  gemini: geminiProvider(() => settings),
  local: localProvider(),
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const viewRead = $("view-read");
const viewNotes = $("view-notes");
const viewSettings = $("view-settings");
const FIG_CLASSES = new Set(["block_fig", "block_table", "block_chart", "block_eqn"]);

function toast(msg: string): void {
  document.querySelector(".toast")?.remove();
  const el = h("div", { class: "toast", role: "status" }, msg);
  document.body.append(el);
  setTimeout(() => el.remove(), 2400);
}

function updateSettings(patch: Partial<Settings>): void {
  settings = { ...settings, ...patch };
  saveSettings(settings);
  $("bookLabel").textContent = settings.book ? `『${settings.book}』` : "";
}

// ───────────────────────── 画像の取り込みとOCR ─────────────────────────

const MAX_SIDE = 2400;

async function prepareImage(file: Blob): Promise<{ blob: Blob; w: number; h: number }> {
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * scale), hh = Math.round(bmp.height * scale);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = hh;
  canvas.getContext("2d")!.drawImage(bmp, 0, 0, w, hh);
  bmp.close();
  const blob = await new Promise<Blob>((ok, ng) =>
    canvas.toBlob((b) => (b ? ok(b) : ng(new Error("画像を変換できませんでした"))), "image/jpeg", 0.92),
  );
  return { blob, w, h: hh };
}

let worker: Worker | null = null;
function getWorker(): Worker {
  worker ??= new Worker(new URL("./worker/ocr.worker.ts", import.meta.url), { type: "module" });
  return worker;
}

function setBusy(label: string, ratio: number): void {
  busy = { label, ratio };
  renderRead();
}

async function handleFile(file: Blob): Promise<void> {
  try {
    setBusy("画像を準備しています", 0.02);
    const img = await prepareImage(file);
    await runOcr(img.blob, img.w, img.h);
  } catch (e) {
    busy = null;
    renderRead();
    toast((e as Error).message || "読み込みに失敗しました");
  }
}

interface OcrOut { lines: Line[]; figs: Box[]; chars: number; initMs: number; totalMs: number }

/** 画像1枚を端末内でOCRする。進み具合は onProgress で受け取る */
function ocr(blob: Blob, w: number, hh: number, onProgress: (label: string, ratio: number) => void): Promise<OcrOut> {
  return new Promise((resolve, reject) => {
    const wk = getWorker();
    const presetId = settings.presetId;
    const t0 = performance.now();
    let tInit = 0, tDetect = 0, phase: "init" | "run" = "init";
    wk.onerror = (ev) => reject(new Error(ev.message || "OCRワーカーでエラーが起きました"));
    wk.onmessage = (ev: MessageEvent<WorkerResponse>) => {
      const m = ev.data;
      if (m.type === "init-progress") {
        const r = m.total ? m.loaded / m.total : 0;
        onProgress(`文字認識モデルを準備中: ${m.model}`, 0.05 + 0.25 * r);
      } else if (m.type === "init-done") {
        if (phase === "init") {
          phase = "run";
          tInit = performance.now();
          onProgress("構成を調べています", 0.35);
          wk.postMessage({ type: "run", imageBlob: blob, presetId });
        }
      } else if (m.type === "detect-done") {
        tDetect = performance.now();
        onProgress(`文字を読んでいます (${m.numDetections} 領域)`, 0.45);
      } else if (m.type === "recognize-progress") {
        onProgress(`文字を読んでいます ${m.current} / ${m.total} 行`, 0.45 + 0.55 * (m.current / Math.max(1, m.total)));
      } else if (m.type === "error") {
        reject(new Error(m.message));
      } else if (m.type === "result") {
        const tEnd = performance.now();
        const lines = m.lines.filter((l) => l.w > 0 && l.h > 0 && l.text.trim());
        const figs = (m.detections as Detection[])
          .filter((d) => FIG_CLASSES.has(d.className))
          .map((d) => ({ x: d.box[0], y: d.box[1], w: d.box[2] - d.box[0], h: d.box[3] - d.box[1] }));
        const chars = lines.reduce((n, l) => n + l.text.length, 0);
        pushRunLog({
          at: new Date().toISOString(), preset: presetId, image: `${w}x${hh}`,
          initMs: Math.round(tInit - t0), detectMs: Math.round(tDetect - tInit), totalMs: Math.round(tEnd - tInit),
          lines: lines.length, chars,
        });
        resolve({ lines, figs, chars, initMs: tInit - t0, totalMs: tEnd - tInit });
      }
    };
    wk.postMessage({ type: "init", presetId });
  });
}

async function runOcr(blob: Blob, w: number, hh: number): Promise<void> {
  const r = await ocr(blob, w, hh, setBusy);
  const sec = (ms: number) => (ms / 1000).toFixed(1);
  if (page) URL.revokeObjectURL(page.url);
  page = {
    url: URL.createObjectURL(blob), blob, w, h: hh, lines: r.lines, figs: r.figs,
    stats: `${r.lines.length}行・${r.chars}字 / 認識 ${sec(r.totalMs)}秒(準備 ${sec(r.initMs)}秒)`,
  };
  selLines.clear();
  anchor = null;
  figBox = null;
  zoom = 1;
  busy = null;
  renderRead();
}

// ───────────────────────── 「読む」画面 ─────────────────────────

function renderRead(): void {
  viewRead.replaceChildren();
  if (busy) {
    const bar = h("i");
    bar.style.width = `${Math.round(busy.ratio * 100)}%`;
    viewRead.append(
      h("div", { class: "progress" },
        h("div", { class: "label" }, busy.label),
        h("div", { class: "bar" }, bar),
        h("p", { class: "hint", style: "margin-top:14px" }, "初回はモデルのダウンロードがあります(約80MB)。2回目以降は通信なしで動きます。"),
      ),
    );
    return;
  }
  if (cameraOn && !page) {
    viewRead.append(buildLive());
    return;
  }
  if (!page) {
    viewRead.append(
      h("div", { class: "start" },
        h("h2", null, "読んでいて分からない所だけ、", h("br"), "その場で聞く。"),
        h("p", null, "カメラを本に向けて、分からない所を囲むだけ。文字認識はこの端末の中だけで行われます。"),
        h("div", { class: "stack" },
          h("button", { class: "btn primary", onclick: () => { cameraOn = true; renderRead(); } }, "カメラで読む"),
          h("button", { class: "btn", onclick: () => $("fileCamera").click() }, "ページ全体を撮影して読む"),
          h("button", { class: "btn", onclick: () => $("fileLibrary").click() }, "写真から選ぶ"),
          h("button", { class: "btn", onclick: loadSample }, "サンプルのページで試す"),
        ),
        h("ol", { class: "steps" },
          h("li", null, "カメラを本に向け、文字がはっきり見える距離に合わせる"),
          h("li", null, "分からない所を指でなぞって囲む(触れた瞬間に映像が止まります)"),
          h("li", null, "「わからない」を押すと、言い換え・用語・図解が出る"),
        ),
      ),
    );
    return;
  }
  viewRead.append(buildPage(page));
}

/** カメラを映したまま、必要な箇所だけを囲んで読み取る画面 */
function buildLive(): HTMLElement {
  const video = h("video", { muted: true, autoplay: true });
  video.setAttribute("playsinline", "");
  const canvas = h("canvas", { hidden: true });
  const svg = s("svg", { preserveAspectRatio: "none" }) as SVGSVGElement;
  const boxEl = s("rect", { class: "box" });
  const handles = [0, 1, 2, 3].map(() => s("circle", { class: "handle" }));
  svg.append(boxEl, ...handles);
  const frame = h("div", { class: "frame" }, video, canvas, svg as unknown as Node);
  const msg = h("div", { class: "livemsg" }, "カメラを起動しています…");
  const stage = h("div", { class: "live" }, frame, msg);
  const info = h("div", { class: "info" });
  const redo = h("button", { class: "btn small", onclick: () => unfreeze() }, "やり直す");
  const ask = h("button", { class: "btn primary", onclick: () => read() }, "わからない");
  const torch = h("button", { class: "icon-btn", "aria-label": "ライト", hidden: true }, "☀");

  let vw = 0, vh = 0, frozen = false, working = false;
  let box: Box | null = null;

  const fit = () => {
    if (!vw) return;
    const r = stage.getBoundingClientRect();
    const sc = Math.min(r.width / vw, r.height / vh);
    frame.style.width = `${Math.floor(vw * sc)}px`;
    frame.style.height = `${Math.floor(vh * sc)}px`;
  };
  new ResizeObserver(fit).observe(stage);

  function paint(): void {
    const show = !!box;
    boxEl.style.display = show ? "" : "none";
    handles.forEach((c, k) => {
      c.style.display = show && !working ? "" : "none";
      if (box) {
        c.setAttribute("cx", String(box.x + (k % 2) * box.w));
        c.setAttribute("cy", String(box.y + (k > 1 ? 1 : 0) * box.h));
        c.setAttribute("r", String(Math.max(vw, vh) / 90));
      }
    });
    if (box) {
      boxEl.setAttribute("x", String(box.x));
      boxEl.setAttribute("y", String(box.y));
      boxEl.setAttribute("width", String(box.w));
      boxEl.setAttribute("height", String(box.h));
    }
    const ok = !!box && box.w > 24 && box.h > 24;
    ask.disabled = !ok || working;
    redo.hidden = !frozen || working;
    if (!working) {
      info.textContent = !vw
        ? ""
        : ok
          ? "この範囲を読み取ります。四隅で調整できます。"
          : "分からない所を指でなぞって囲んでください。";
    }
  }

  function freeze(): void {
    canvas.width = vw;
    canvas.height = vh;
    canvas.getContext("2d")!.drawImage(video, 0, 0, vw, vh);
    canvas.hidden = false;
    frozen = true;
  }
  function unfreeze(): void {
    canvas.hidden = true;
    frozen = false;
    box = null;
    paint();
  }

  const toImg = (ev: PointerEvent) => {
    const r = svg.getBoundingClientRect();
    return {
      x: Math.min(vw, Math.max(0, ((ev.clientX - r.left) / r.width) * vw)),
      y: Math.min(vh, Math.max(0, ((ev.clientY - r.top) / r.height) * vh)),
    };
  };
  let drag: { fx: number; fy: number } | null = null;
  svg.addEventListener("pointerdown", (ev) => {
    if (!vw || working) return;
    // 触れた瞬間の映像で止める(手ぶれで枠がずれないように)
    if (!frozen) freeze();
    const pt = toImg(ev);
    const hi = handles.indexOf(ev.target as SVGElement);
    drag = hi >= 0 && box
      ? { fx: box.x + (hi % 2 ? 0 : box.w), fy: box.y + (hi > 1 ? 0 : box.h) }
      : { fx: pt.x, fy: pt.y };
    if (hi < 0) box = null;
    svg.setPointerCapture(ev.pointerId);
    ev.preventDefault();
  });
  svg.addEventListener("pointermove", (ev) => {
    if (!drag) return;
    const pt = toImg(ev);
    box = { x: Math.min(pt.x, drag.fx), y: Math.min(pt.y, drag.fy), w: Math.abs(pt.x - drag.fx), h: Math.abs(pt.y - drag.fy) };
    paint();
  });
  const end = () => {
    if (!drag) return;
    drag = null;
    // 囲まずに離した場合は、映像を動かし直す
    if (!box || box.w <= 24 || box.h <= 24) unfreeze();
    else paint();
  };
  svg.addEventListener("pointerup", end);
  svg.addEventListener("pointercancel", end);

  async function read(): Promise<void> {
    if (!box || working) return;
    working = true;
    paint();
    try {
      const b = box;
      // 小さな範囲は拡大して読み取る(文字が小さすぎると認識が落ちるため)
      const up = Math.min(2, Math.max(1, 1200 / Math.max(b.w, b.h)));
      const c = document.createElement("canvas");
      c.width = Math.round(b.w * up);
      c.height = Math.round(b.h * up);
      const cx = c.getContext("2d")!;
      cx.imageSmoothingQuality = "high";
      cx.drawImage(canvas, b.x, b.y, b.w, b.h, 0, 0, c.width, c.height);
      const blob = await new Promise<Blob>((ok, ng) => c.toBlob((x) => (x ? ok(x) : ng(new Error("画像を変換できませんでした"))), "image/jpeg", 0.92));
      const r = await ocr(blob, c.width, c.height, (label) => (info.textContent = label));
      const text = r.lines.map((l) => l.text).join("\n");
      const fig = settings.selMode === "figure";
      if (!text && !fig) {
        toast("文字を読み取れませんでした。近づけて、もう一度囲んでください。");
        return;
      }
      info.textContent = `${r.lines.length}行・${r.chars}字 / 認識 ${(r.totalMs / 1000).toFixed(1)}秒`;
      await openSheet({ mode: fig ? "figure" : "text", text, crop: fig ? c.toDataURL("image/jpeg", 0.85) : undefined }, text);
    } catch (e) {
      toast((e as Error).message || "読み取りに失敗しました");
    } finally {
      working = false;
      paint();
    }
  }

  const segBtn = (m: "text" | "figure", label: string) =>
    h("button", { "aria-pressed": String(settings.selMode === m), onclick: () => { updateSettings({ selMode: m }); syncSeg(); } }, label);
  const seg = h("div", { class: "seg", role: "group", "aria-label": "選択モード" });
  const syncSeg = () => seg.replaceChildren(segBtn("text", "文章のみ"), segBtn("figure", "図表も含む"));
  syncSeg();

  const el = h("div", { class: "page" },
    h("div", { class: "toolbar" }, seg, h("span", { class: "spacer" }), torch,
      h("button", { class: "btn small", onclick: () => { cameraOn = false; stopCamera(); renderRead(); } }, "カメラを閉じる")),
    stage,
    h("div", { class: "askbar" }, info, redo, ask),
  );

  (async () => {
    try {
      stopCamera();
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("このブラウザではカメラを使えません(HTTPSで開いているか確認してください)。");
      const st = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: "environment" }, width: { ideal: 3840 }, height: { ideal: 2160 } },
      });
      if (!el.isConnected) return st.getTracks().forEach((tr) => tr.stop());
      stream = st;
      video.srcObject = st;
      await video.play();
      vw = video.videoWidth;
      vh = video.videoHeight;
      svg.setAttribute("viewBox", `0 0 ${vw} ${vh}`);
      msg.hidden = true;
      fit();
      paint();
      const track = st.getVideoTracks()[0];
      const caps = (track.getCapabilities?.() ?? {}) as { torch?: boolean };
      if (caps.torch) {
        let on = false;
        torch.hidden = false;
        torch.addEventListener("click", async () => {
          on = !on;
          await track.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] }).catch(() => (on = false));
          torch.setAttribute("aria-pressed", String(on));
        });
      }
    } catch (e) {
      const err = e as Error;
      msg.replaceChildren(
        err.name === "NotAllowedError" ? "カメラの使用が許可されていません。ブラウザの設定で許可してください。" : err.message || "カメラを起動できませんでした。",
        h("div", { style: "margin-top:12px" }, h("button", { class: "btn small", onclick: () => $("fileCamera").click() }, "代わりに撮影して読む")),
      );
    }
  })();

  paint();
  return el;
}

async function loadSample(): Promise<void> {
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}sample.jpg`);
    if (!res.ok) throw new Error("サンプル画像を取得できませんでした");
    await handleFile(await res.blob());
  } catch (e) {
    toast((e as Error).message);
  }
}

function buildPage(p: Page): HTMLElement {
  const mode = settings.selMode;
  const svg = s("svg", { viewBox: `0 0 ${p.w} ${p.h}`, preserveAspectRatio: "none" }) as SVGSVGElement;
  if (mode === "figure") svg.classList.add("figmode");

  p.figs.forEach((f) => svg.append(s("rect", { class: "fig", x: f.x, y: f.y, width: f.w, height: f.h })));
  const lineEls = p.lines.map((l, i) => {
    const r = s("rect", { class: "ln", x: l.x, y: l.y, width: l.w, height: l.h, "data-i": i });
    r.addEventListener("click", () => tapLine(i));
    svg.append(r);
    return r;
  });
  const boxEl = s("rect", { class: "box" });
  const handles = [0, 1, 2, 3].map(() => s("circle", { class: "handle" }));
  svg.append(boxEl, ...handles);

  const info = h("div", { class: "info" });
  const ask = h("button", { class: "btn primary", onclick: openSheetFromPage }, "わからない");

  function paint(): void {
    lineEls.forEach((el, i) => {
      el.classList.toggle("sel", mode === "text" && selLines.has(i));
      el.classList.toggle("anchor", mode === "text" && anchor === i && selLines.size === 1);
    });
    const show = mode === "figure" && figBox;
    boxEl.style.display = show ? "" : "none";
    const hr = Math.max(p.w, p.h) / 110;
    handles.forEach((c, k) => {
      c.style.display = show ? "" : "none";
      if (figBox) {
        c.setAttribute("cx", String(figBox.x + (k % 2) * figBox.w));
        c.setAttribute("cy", String(figBox.y + (k > 1 ? 1 : 0) * figBox.h));
        c.setAttribute("r", String(hr));
      }
    });
    if (figBox) {
      boxEl.setAttribute("x", String(figBox.x));
      boxEl.setAttribute("y", String(figBox.y));
      boxEl.setAttribute("width", String(figBox.w));
      boxEl.setAttribute("height", String(figBox.h));
    }
    const has = mode === "text" ? selLines.size > 0 : !!figBox && figBox.w > 12 && figBox.h > 12;
    ask.disabled = !has;
    info.textContent =
      mode === "text"
        ? selLines.size === 0
          ? "行をタップして選ぶ。続けて別の行をタップすると、その間をまとめて選べます。"
          : selLines.size === 1
            ? "1行を選択中。終わりの行をタップすると範囲になります。"
            : `${selLines.size}行を選択中`
        : figBox
          ? "枠を選択中。四隅をドラッグして調整できます。"
          : "指でなぞって枠で囲む。緑の点線(検出した図表)はタップでも選べます。";
  }

  function tapLine(i: number): void {
    if (settings.selMode !== "text") return;
    if (selLines.size === 1 && anchor !== null && anchor !== i) {
      const [a, b] = anchor < i ? [anchor, i] : [i, anchor];
      selLines.clear();
      for (let k = a; k <= b; k++) selLines.add(k);
      anchor = null;
    } else if (selLines.size === 1 && selLines.has(i)) {
      selLines.clear();
      anchor = null;
    } else {
      selLines.clear();
      selLines.add(i);
      anchor = i;
    }
    paint();
  }

  // 図表も含む: ドラッグで枠を描く・四隅で調整・検出済み図表はタップで選ぶ
  const toImg = (ev: PointerEvent) => {
    const r = svg.getBoundingClientRect();
    return {
      x: Math.min(p.w, Math.max(0, ((ev.clientX - r.left) / r.width) * p.w)),
      y: Math.min(p.h, Math.max(0, ((ev.clientY - r.top) / r.height) * p.h)),
    };
  };
  let drag: { fixedX: number; fixedY: number; sx: number; sy: number; moved: boolean; prev: Box | null } | null = null;
  svg.addEventListener("pointerdown", (ev) => {
    if (settings.selMode !== "figure") return;
    const pt = toImg(ev);
    const hi = handles.indexOf(ev.target as SVGElement);
    if (hi >= 0 && figBox) {
      // 対角の角を固定して動かす
      drag = { fixedX: figBox.x + (hi % 2 ? 0 : figBox.w), fixedY: figBox.y + (hi > 1 ? 0 : figBox.h), sx: ev.clientX, sy: ev.clientY, moved: true, prev: figBox };
    } else {
      drag = { fixedX: pt.x, fixedY: pt.y, sx: ev.clientX, sy: ev.clientY, moved: false, prev: figBox };
    }
    svg.setPointerCapture(ev.pointerId);
    ev.preventDefault();
  });
  svg.addEventListener("pointermove", (ev) => {
    if (!drag) return;
    if (!drag.moved && Math.hypot(ev.clientX - drag.sx, ev.clientY - drag.sy) < 8) return;
    drag.moved = true;
    const pt = toImg(ev);
    figBox = { x: Math.min(pt.x, drag.fixedX), y: Math.min(pt.y, drag.fixedY), w: Math.abs(pt.x - drag.fixedX), h: Math.abs(pt.y - drag.fixedY) };
    paint();
  });
  const endDrag = (ev: PointerEvent) => {
    if (!drag) return;
    if (!drag.moved) {
      const pt = toImg(ev);
      const hit = p.figs.find((f) => pt.x >= f.x && pt.x <= f.x + f.w && pt.y >= f.y && pt.y <= f.y + f.h);
      figBox = hit ? { ...hit } : null;
    }
    drag = null;
    paint();
  };
  svg.addEventListener("pointerup", endDrag);
  svg.addEventListener("pointercancel", endDrag);

  const img = h("img", { src: p.url, alt: "撮影したページ", draggable: false });
  const wrap = h("div", { class: "sheetwrap" }, img, svg as unknown as Node);
  const applyZoom = () => (wrap.style.width = `${Math.round(zoom * 100)}%`);
  applyZoom();

  const segBtn = (m: "text" | "figure", label: string) =>
    h("button", {
      "aria-pressed": String(mode === m),
      onclick: () => {
        if (settings.selMode === m) return;
        updateSettings({ selMode: m });
        renderRead();
      },
    }, label);

  const el = h("div", { class: "page" },
    h("div", { class: "toolbar" },
      h("div", { class: "seg", role: "group", "aria-label": "選択モード" }, segBtn("text", "文章のみ"), segBtn("figure", "図表も含む")),
      h("span", { class: "spacer" }),
      h("button", { class: "icon-btn", "aria-label": "縮小", onclick: () => { zoom = Math.max(1, zoom - 0.5); applyZoom(); } }, "−"),
      h("button", { class: "icon-btn", "aria-label": "拡大", onclick: () => { zoom = Math.min(4, zoom + 0.5); applyZoom(); } }, "＋"),
      h("button", { class: "btn small", onclick: () => { if (page) URL.revokeObjectURL(page.url); page = null; renderRead(); } }, "閉じる"),
    ),
    h("div", { class: "stage" }, wrap, h("p", { class: "hint", style: "padding:6px 12px;margin:0" }, p.stats)),
    h("div", { class: "askbar" }, info, ask),
  );
  paint();
  return el;
}

// ───────────────────────── 解説シート ─────────────────────────

async function cropBox(p: Page, b: Box): Promise<string> {
  const bmp = await createImageBitmap(p.blob);
  const scale = Math.min(1, 1280 / Math.max(b.w, b.h));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(b.w * scale));
  c.height = Math.max(1, Math.round(b.h * scale));
  c.getContext("2d")!.drawImage(bmp, b.x, b.y, b.w, b.h, 0, 0, c.width, c.height);
  bmp.close();
  return c.toDataURL("image/jpeg", 0.85);
}

async function currentSelection(): Promise<Selection | null> {
  if (!page) return null;
  if (settings.selMode === "text") {
    const idx = [...selLines].sort((a, b) => a - b);
    if (!idx.length) return null;
    return { mode: "text", text: idx.map((i) => page!.lines[i].text).join("\n") };
  }
  if (!figBox) return null;
  const b = figBox;
  const inside = page.lines.filter((l) => {
    const cx = l.x + l.w / 2, cy = l.y + l.h / 2;
    return cx >= b.x && cx <= b.x + b.w && cy >= b.y && cy <= b.y + b.h;
  });
  return { mode: "figure", text: inside.map((l) => l.text).join("\n"), crop: await cropBox(page, b) };
}

const TABS: { id: "paraphrase" | "terms" | "diagram"; label: string }[] = [
  { id: "paraphrase", label: "言い換え" },
  { id: "terms", label: "用語" },
  { id: "diagram", label: "図解" },
];
const LEVELS: { id: Level; label: string }[] = [
  { id: "easy", label: "やさしく" },
  { id: "normal", label: "ふつう" },
  { id: "detail", label: "詳しく" },
];

/** ページ画像モードで選んだ範囲から解説シートを開く */
async function openSheetFromPage(): Promise<void> {
  const sel = await currentSelection();
  if (!sel || !page) return;
  await openSheet(sel, page.lines.map((l) => l.text).join("\n"));
}

async function openSheet(sel: Selection, context: string): Promise<void> {
  let tab: (typeof TABS)[number]["id"] = sel.mode === "figure" ? "diagram" : "paraphrase";
  let level: Level = "normal";
  let free = false;
  let imageApproved = false;
  let abort: AbortController | null = null;
  const cache = new Map<string, ExplainResult>();
  let shown: { kind: ExplainKind; result: ExplainResult } | null = null;

  const body = h("div", { class: "body" });
  const tabsRow = h("div", { class: "tabsrow" });
  const actions = h("div", { class: "actions" });
  const styleRow = h("div", { class: "stylerow" });
  const close = () => {
    abort?.abort();
    scrim.remove();
    sheet.remove();
  };
  const scrim = h("div", { class: "scrim", onclick: close });
  const sheet = h("div", { class: "sheet", role: "dialog", "aria-label": "解説" },
    h("div", { class: "src" },
      sel.crop ? h("img", { src: sel.crop, alt: "選択した範囲" }) : null,
      h("div", { class: "txt" }, sel.text || "(枠内に認識できた文字はありません)"),
      h("button", { class: "icon-btn", "aria-label": "閉じる", onclick: close }, "×"),
    ),
    tabsRow, styleRow, body, actions,
  );

  const kindNow = (): ExplainKind => (tab === "diagram" && free ? "freeDiagram" : tab);

  function chrome(): void {
    const prov = providers[settings.engine];
    tabsRow.replaceChildren(
      h("div", { class: "seg", role: "tablist" },
        ...TABS.map((t) => h("button", { role: "tab", "aria-pressed": String(tab === t.id), onclick: () => { tab = t.id; load(); } }, t.label)),
      ),
      h("span", { class: "spacer" }),
      h("div", { class: "seg", role: "group", "aria-label": "解説に使うAI" },
        h("button", { "aria-pressed": String(prov.id === "local"), onclick: () => { updateSettings({ engine: "local" }); load(); } }, "端末内"),
        h("button", { "aria-pressed": String(prov.id === "gemini"), onclick: () => { updateSettings({ engine: "gemini" }); load(); } }, "Gemini"),
      ),
    );
    const items = [
      h("div", { class: "seg", role: "group", "aria-label": "説明の水準" },
        ...LEVELS.map((l) => h("button", { "aria-pressed": String(level === l.id), onclick: () => { level = l.id; load(); } }, l.label)),
      ),
      h("span", { class: "spacer" }),
      h("button", { class: "btn small primary", disabled: !shown, onclick: save }, "ノートに保存"),
    ];
    actions.replaceChildren(...items);
    styleRow.hidden = tab !== "diagram";
    styleRow.replaceChildren(
      h("div", { class: "seg", role: "group", "aria-label": "図の描き方" },
        h("button", { "aria-pressed": String(!free), onclick: () => { free = false; load(); } }, "定型図"),
        h("button", { "aria-pressed": String(free), disabled: !prov.online, onclick: () => { free = true; load(); } }, "自由作図"),
      ),
      h("span", { class: "hint" }, free ? "AIが図そのものを描きます" : "AIの設計データを定型の図に描きます"),
    );
  }

  async function save(): Promise<void> {
    if (!shown) return;
    await addNote({
      id: crypto.randomUUID(), book: settings.book, at: Date.now(), selMode: sel!.mode,
      source: sel!.text, crop: sel!.crop, kind: shown.kind, level, engine: providers[settings.engine].label, result: shown.result,
    });
    toast("ノートに保存しました");
  }

  async function load(): Promise<void> {
    abort?.abort();
    abort = null;
    shown = null;
    const prov = providers[settings.engine];
    if (free && !prov.online) free = false;
    const kind = kindNow();
    const key = `${prov.id}|${kind}|${level}`;
    chrome();

    const hit = cache.get(key);
    if (hit) return show(kind, hit);

    const reason = prov.unavailableReason();
    if (reason) {
      body.replaceChildren(
        h("div", { class: "notice" }, reason,
          prov.id === "gemini" && !settings.geminiKey
            ? h("div", { style: "margin-top:10px" }, h("button", { class: "btn small", onclick: () => { close(); switchView("settings"); } }, "設定を開く"))
            : null,
        ),
      );
      return;
    }
    if (prov.online && sel!.crop && !imageApproved) {
      body.replaceChildren(
        h("div", { class: "notice" },
          h("p", { style: "margin:0 0 8px" }, "この切り抜き画像と枠内の文字を Gemini に送信します。ページ全体の画像は送りません。"),
          h("img", { src: sel!.crop, alt: "送信する切り抜き", style: "max-width:100%;max-height:180px;border:1px solid var(--rule);border-radius:6px" }),
          h("div", { class: "row", style: "margin-top:10px" },
            h("button", { class: "btn small primary", onclick: () => { imageApproved = true; load(); } }, "送信して解説する"),
            h("button", { class: "btn small", onclick: close }, "やめる"),
          ),
        ),
      );
      return;
    }

    body.replaceChildren(h("div", { class: "spinner", role: "status", "aria-label": "解説を作成中" }));
    const ctl = new AbortController();
    abort = ctl;
    try {
      const result = await prov.explain(
        {
          kind, level, selection: sel!.text, context, book: settings.book,
          imageBase64: sel!.crop && prov.supportsImage ? sel!.crop.split(",")[1] : undefined,
        },
        ctl.signal,
      );
      if (ctl.signal.aborted) return;
      cache.set(key, result);
      show(kind, result);
    } catch (e) {
      if (ctl.signal.aborted) return;
      body.replaceChildren(
        h("div", { class: "notice error" }, (e as Error).message,
          h("div", { style: "margin-top:10px" }, h("button", { class: "btn small", onclick: load }, "もう一度試す")),
        ),
      );
    }
  }

  function show(kind: ExplainKind, result: ExplainResult): void {
    shown = { kind, result };
    body.replaceChildren(
      renderResult(result),
      h("p", { class: "disclaimer" }, "AIの解説は誤ることがあります。原文と見比べて確かめてください。"),
    );
    body.scrollTop = 0;
    chrome();
  }

  document.body.append(scrim, sheet);
  load();
}

// ───────────────────────── ノート画面 ─────────────────────────

const KIND_LABEL: Record<ExplainKind, string> = { paraphrase: "言い換え", terms: "用語", diagram: "図解", freeDiagram: "図解" };

function notesToMarkdown(notes: Note[]): string {
  const byBook = new Map<string, Note[]>();
  for (const n of notes) byBook.set(n.book || "(本の名前なし)", [...(byBook.get(n.book || "(本の名前なし)") ?? []), n]);
  const out: string[] = ["# 読書ノート", ""];
  for (const [book, list] of byBook) {
    out.push(`## ${book}`, "");
    for (const n of list) {
      out.push(`### ${KIND_LABEL[n.kind]} — ${new Date(n.at).toLocaleString("ja-JP")}`, "");
      if (n.source) out.push(...n.source.split("\n").map((l) => `> ${l}`), "");
      out.push(resultToMarkdown(n.result), "");
    }
  }
  return out.join("\n");
}

async function renderNotes(query = ""): Promise<void> {
  const all = await loadNotes();
  const q = query.trim();
  const notes = q ? all.filter((n) => JSON.stringify([n.book, n.source, n.result]).includes(q)) : all;
  const list = h("div");
  if (!notes.length) {
    list.append(h("p", { class: "notice" }, all.length ? "条件に合うノートはありません。" : "まだノートはありません。解説シートの「ノートに保存」で、ここに残せます。"));
  }
  for (const n of notes) {
    list.append(
      h("article", { class: "card note" },
        h("div", { class: "meta" },
          h("span", { class: "tag" }, KIND_LABEL[n.kind]),
          h("span", null, new Date(n.at).toLocaleDateString("ja-JP")),
          h("span", null, n.book ? `『${n.book}』` : ""),
          h("span", { class: "spacer" }),
          h("button", { class: "btn small", onclick: async () => { if (confirm("このノートを削除しますか?")) { await deleteNote(n.id); renderNotes(query); } } }, "削除"),
        ),
        n.crop ? h("img", { class: "crop", src: n.crop, alt: "選択した範囲" }) : null,
        n.source ? h("blockquote", null, n.source) : null,
        renderResult(n.result),
      ),
    );
  }
  const search = h("input", { type: "search", placeholder: "ノートを検索", value: query, "aria-label": "ノートを検索" });
  search.addEventListener("change", () => renderNotes(search.value));
  viewNotes.replaceChildren(
    h("h2", { class: "sec" }, "読書ノート"),
    h("div", { class: "row", style: "margin-bottom:12px" },
      h("div", { style: "flex:1;min-width:160px" }, search),
      h("button", {
        class: "btn small", disabled: !all.length,
        onclick: () => {
          const url = URL.createObjectURL(new Blob([notesToMarkdown(all)], { type: "text/markdown" }));
          const a = h("a", { href: url, download: "reading-notes.md" });
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        },
      }, "Markdownで書き出す"),
    ),
    list,
  );
}

// ───────────────────────── 設定画面 ─────────────────────────

async function renderSettings(): Promise<void> {
  const field = (label: string, input: HTMLElement) => h("div", null, h("label", { class: "f" }, label), input);
  const book = h("input", { type: "text", value: settings.book, placeholder: "例: イシューからはじめよ" });
  book.addEventListener("change", () => updateSettings({ book: book.value.trim() }));

  const preset = h("select", null, ...MODEL_PRESETS.map((p) => h("option", { value: p.id, selected: p.id === settings.presetId }, `${p.label} — ${p.description}`)));
  preset.addEventListener("change", () => updateSettings({ presetId: preset.value }));

  const key = h("input", { type: "password", value: settings.geminiKey, placeholder: "AI Studio で発行したキー", autocomplete: "off" });
  key.addEventListener("change", () => updateSettings({ geminiKey: key.value.trim() }));
  const model = h("input", { type: "text", value: settings.geminiModel, autocapitalize: "off", autocomplete: "off" });
  model.addEventListener("change", () => updateSettings({ geminiModel: model.value.trim() || "gemini-3.6-flash" }));
  const testOut = h("span", { class: "hint" });
  const test = h("button", {
    class: "btn small",
    onclick: async () => {
      testOut.textContent = "確認中…";
      try {
        const t = await geminiGenerate(settings.geminiKey, settings.geminiModel, [{ text: "「OK」とだけ返してください。" }], false);
        testOut.textContent = `接続できました(応答: ${t.trim().slice(0, 20)})`;
      } catch (e) {
        testOut.textContent = (e as Error).message;
      }
    },
  }, "接続を確認");

  let storage = "";
  try {
    const est = await navigator.storage?.estimate?.();
    if (est) storage = `使用中 ${((est.usage ?? 0) / 1e6).toFixed(0)}MB / 上限 ${((est.quota ?? 0) / 1e6).toFixed(0)}MB`;
  } catch { /* 取得できない環境 */ }
  const persisted = (await navigator.storage?.persisted?.().catch(() => false)) ?? false;

  const logs = loadRunLog();
  const env = [
    `UA: ${navigator.userAgent}`,
    `論理コア数: ${navigator.hardwareConcurrency ?? "?"} / マルチスレッド: ${self.crossOriginIsolated ? "有効" : "無効"} / WebGPU: ${"gpu" in navigator ? "あり" : "なし"}`,
    storage && `保存領域: ${storage}(永続化: ${persisted ? "済" : "未"})`,
  ].filter(Boolean).join("\n");
  const logText = [env, "", "日時 | モデル | 画像 | 準備ms | 構成検出ms | 認識合計ms | 行 | 字",
    ...logs.map((r) => [r.at, r.preset, r.image, r.initMs, r.detectMs, r.totalMs, r.lines, r.chars].join(" | "))].join("\n");

  viewSettings.replaceChildren(
    h("h2", { class: "sec" }, "設定"),
    h("div", { class: "card" }, h("h3", null, "いま読んでいる本"), field("タイトル(解説の文脈とノートの分類に使います)", book)),
    h("div", { class: "card" }, h("h3", null, "文字認識(端末内)"), field("モデル", preset),
      h("p", { class: "hint" }, "切り替えると、次の認識時にモデルを読み込み直します。")),
    h("div", { class: "card" }, h("h3", null, "オンラインAI(Gemini)"),
      field("APIキー", key), field("モデル名", model),
      h("div", { class: "row", style: "margin-top:10px" }, test, testOut),
      h("p", { class: "hint" }, "キーはこの端末の中にだけ保存します。Gemini を使うと、選んだ範囲の文字とページの文脈(「図表も含む」では切り抜き画像も)が Google に送信されます。")),
    h("div", { class: "card" }, h("h3", null, "端末内AI"),
      h("p", { class: "hint", style: "margin:0" }, "未実装です。下の検証ログでこの端末の性能を確かめてから、モデルを選んで組み込みます。")),
    h("div", { class: "card" }, h("h3", null, "実機検証ログ"),
      h("div", { class: "row" },
        h("button", { class: "btn small", onclick: async () => { await navigator.clipboard.writeText(logText); toast("コピーしました"); } }, "ログをコピー"),
        h("button", { class: "btn small", onclick: async () => { const ok = await navigator.storage?.persist?.(); toast(ok ? "保存領域を永続化しました" : "永続化は許可されませんでした"); renderSettings(); } }, "保存領域を永続化"),
      ),
      h("pre", { class: "log" }, logText)),
    h("div", { class: "card" }, h("h3", null, "クレジット"),
      h("p", { class: "hint", style: "margin:0" },
        "文字認識は、国立国会図書館の NDLOCR-Lite をブラウザ向けに移植した ",
        h("a", { href: "https://github.com/tamoco-mocomoco/ndlocr-lite-wasm", target: "_blank", rel: "noopener" }, "ndlocr-lite-wasm"),
        "(CC BY 4.0)を利用しています。着想は ",
        h("a", { href: "https://github.com/tamoco-mocomoco/offline-ocr", target: "_blank", rel: "noopener" }, "offline-ocr"),
        "。推論は ONNX Runtime Web(MIT)。")),
  );
}

// ───────────────────────── 画面切替と起動 ─────────────────────────

function switchView(name: "read" | "notes" | "settings"): void {
  viewRead.hidden = name !== "read";
  viewNotes.hidden = name !== "notes";
  viewSettings.hidden = name !== "settings";
  document.querySelectorAll<HTMLButtonElement>("#nav button").forEach((b) => b.setAttribute("aria-current", String(b.dataset.view === name)));
  if (name !== "read") stopCamera();
  else if (cameraOn && !stream && !page) renderRead();
  if (name === "notes") renderNotes();
  if (name === "settings") renderSettings();
}

document.querySelectorAll<HTMLButtonElement>("#nav button").forEach((b) =>
  b.addEventListener("click", () => switchView(b.dataset.view as "read" | "notes" | "settings")),
);

for (const id of ["fileCamera", "fileLibrary"]) {
  const input = $<HTMLInputElement>(id);
  input.addEventListener("change", () => {
    const f = input.files?.[0];
    input.value = "";
    if (f) {
      switchView("read");
      handleFile(f);
    }
  });
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) stopCamera();
  else if (cameraOn && !stream && !page && !viewRead.hidden) renderRead();
});

updateSettings({});
renderRead();

// Service Worker: オフライン起動用のキャッシュと、WASMマルチスレッドに必要なヘッダーの付与
if ("serviceWorker" in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).then(async () => {
    await navigator.serviceWorker.ready;
    // 初回はSWがまだページを制御していないので、一度だけ読み込み直してヘッダーを有効にする
    if (!self.crossOriginIsolated && !sessionStorage.getItem("arh.reloaded")) {
      sessionStorage.setItem("arh.reloaded", "1");
      location.reload();
    }
  }).catch(() => { /* SWなしでも単一スレッドで動く */ });
}
