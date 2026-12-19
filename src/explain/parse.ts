import type { DiagramSpec, ExplainKind, ExplainResult, TreeNode } from "./types";

function str(v: unknown, max = 400): string {
  return typeof v === "string" ? v.trim().slice(0, max) : v == null ? "" : String(v).slice(0, max);
}

/** モデルの出力からJSON部分を取り出す(コードフェンスや前置きを許容) */
export function extractJson(text: string): unknown {
  const t = text.replace(/```(?:json)?/gi, "").trim();
  const start = t.search(/[[{]/);
  if (start < 0) throw new Error("JSONが見つかりません");
  const open = t[start];
  const close = open === "{" ? "}" : "]";
  const end = t.lastIndexOf(close);
  if (end <= start) throw new Error("JSONが途中で切れています");
  return JSON.parse(t.slice(start, end + 1));
}

function tree(v: any, depth = 0): TreeNode {
  const n: TreeNode = { label: str(v?.label, 60) || "(無題)" };
  const note = str(v?.note, 120);
  if (note) n.note = note;
  if (depth < 3 && Array.isArray(v?.children) && v.children.length) {
    n.children = v.children.slice(0, 7).map((c: any) => tree(c, depth + 1));
  }
  return n;
}

/** 図解の設計データを検証して整える。壊れていれば例外 */
export function normalizeDiagram(raw: any): DiagramSpec {
  const title = str(raw?.title, 80) || "図解";
  const summary = str(raw?.summary, 200) || undefined;
  switch (raw?.type) {
    case "flow": {
      const steps = (Array.isArray(raw.steps) ? raw.steps : [])
        .slice(0, 8)
        .map((s: any) => ({ label: str(s?.label ?? s, 60), note: str(s?.note, 120) || undefined }))
        .filter((s: { label: string }) => s.label);
      if (steps.length < 2) throw new Error("flow の要素が足りません");
      return { type: "flow", title, summary, steps };
    }
    case "hierarchy": {
      if (!raw.root) throw new Error("hierarchy の root がありません");
      return { type: "hierarchy", title, summary, root: tree(raw.root) };
    }
    case "compare": {
      const columns = (Array.isArray(raw.columns) ? raw.columns : []).slice(0, 4).map((c: any) => str(c, 40));
      const rows = (Array.isArray(raw.rows) ? raw.rows : []).slice(0, 7).map((r: any) => ({
        label: str(r?.label, 40),
        cells: columns.map((_: string, i: number) => str(r?.cells?.[i], 120)),
      }));
      if (!columns.length || !rows.length) throw new Error("compare の要素が足りません");
      return { type: "compare", title, summary, columns, rows };
    }
    case "timeline": {
      const events = (Array.isArray(raw.events) ? raw.events : [])
        .slice(0, 8)
        .map((e: any) => ({ when: str(e?.when, 30), label: str(e?.label, 120) }))
        .filter((e: { label: string }) => e.label);
      if (events.length < 2) throw new Error("timeline の要素が足りません");
      return { type: "timeline", title, summary, events };
    }
    case "relation": {
      const nodes = (Array.isArray(raw.nodes) ? raw.nodes : [])
        .slice(0, 7)
        .map((n: any) => ({ id: str(n?.id, 20), label: str(n?.label, 40) }))
        .filter((n: { id: string; label: string }) => n.id && n.label);
      const ids = new Set(nodes.map((n: { id: string }) => n.id));
      const edges = (Array.isArray(raw.edges) ? raw.edges : [])
        .map((e: any) => ({ from: str(e?.from, 20), to: str(e?.to, 20), label: str(e?.label, 24) || undefined }))
        .filter((e: { from: string; to: string }) => ids.has(e.from) && ids.has(e.to) && e.from !== e.to)
        .slice(0, 10);
      if (nodes.length < 2 || !edges.length) throw new Error("relation の要素が足りません");
      return { type: "relation", title, summary, nodes, edges };
    }
    default:
      throw new Error("図の種類が不明です");
  }
}

/** SVGとして表示してよい形に整える(表示は img 経由なのでスクリプトは実行されない) */
export function extractSvg(text: string): string {
  const m = text.match(/<svg[\s\S]*<\/svg>/i);
  if (!m) throw new Error("SVGが見つかりません");
  let svg = m[0].replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, "");
  if (!/xmlns=/.test(svg)) svg = svg.replace(/<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  return svg;
}

export function parseResult(kind: ExplainKind, text: string): ExplainResult {
  if (kind === "freeDiagram") return { kind, svg: extractSvg(text) };
  const raw = extractJson(text) as any;
  if (kind === "paraphrase") {
    const paraphrase = str(raw?.paraphrase, 1200);
    if (!paraphrase) throw new Error("言い換えが空です");
    return { kind, point: str(raw?.point, 120), paraphrase, example: str(raw?.example, 400) || undefined };
  }
  if (kind === "terms") {
    const list = Array.isArray(raw) ? raw : raw?.terms;
    const terms = (Array.isArray(list) ? list : [])
      .slice(0, 8)
      .map((t: any) => ({ term: str(t?.term, 60), reading: str(t?.reading, 60) || undefined, meaning: str(t?.meaning, 400) }))
      .filter((t: { term: string; meaning: string }) => t.term && t.meaning);
    return { kind, terms };
  }
  return { kind: "diagram", spec: normalizeDiagram(raw) };
}
