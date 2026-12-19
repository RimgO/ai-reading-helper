import type { DiagramSpec, ExplainResult, TreeNode } from "./types";

type Child = Node | string | null | undefined | false;

/** DOMを組み立てる小さなヘルパー。モデルの出力は必ず textContent 経由で入れる */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, unknown> | null = null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = String(v);
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v as EventListener);
    else if (k in el && k !== "list") (el as any)[k] = v;
    else el.setAttribute(k, String(v));
  }
  for (const c of children) if (c) el.append(c);
  return el;
}

const SVG_NS = "http://www.w3.org/2000/svg";
export function s(tag: string, attrs: Record<string, string | number> = {}, ...children: (Node | string)[]): SVGElement {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  el.append(...children);
  return el;
}

function wrap(text: string, perLine: number, maxLines: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length && out.length < maxLines; i += perLine) out.push(text.slice(i, i + perLine));
  if (text.length > perLine * maxLines) out[maxLines - 1] = out[maxLines - 1].slice(0, perLine - 1) + "…";
  return out;
}

function treeEl(n: TreeNode): HTMLElement {
  return h(
    "li",
    null,
    h("span", { class: "node" }, n.label, n.note ? h("small", null, n.note) : null),
    n.children?.length ? h("ul", null, ...n.children.map(treeEl)) : null,
  );
}

function relationSvg(spec: Extract<DiagramSpec, { type: "relation" }>): SVGElement {
  const W = 340, BW = 96, BH = 42;
  const n = spec.nodes.length;
  const R = n <= 2 ? 90 : 112;
  const H = n <= 2 ? 150 : 2 * R + BH + 36;
  const cx = W / 2, cy = H / 2;
  const pos = new Map<string, { x: number; y: number }>();
  spec.nodes.forEach((node, i) => {
    const a = n === 2 ? Math.PI * i : -Math.PI / 2 + (2 * Math.PI * i) / n;
    pos.set(node.id, { x: cx + R * Math.cos(a), y: cy + (n === 2 ? 0 : R * Math.sin(a)) });
  });
  const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": spec.title });
  svg.append(
    s("defs", {}, s("marker", { id: "arh-arrow", viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: "auto" },
      s("path", { d: "M0 0L10 5L0 10z", fill: "#c8402f" }))),
  );
  for (const e of spec.edges) {
    const a = pos.get(e.from)!, b = pos.get(e.to)!;
    const dx = b.x - a.x, dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    // ノードの矩形の縁で線を止める
    const edge = (hw: number, hh: number) => Math.min(hw / (Math.abs(dx) / len || 1e-6), hh / (Math.abs(dy) / len || 1e-6));
    const t = edge(BW / 2 + 3, BH / 2 + 3);
    // 逆向きの線がある場合は、重ならないよう進行方向の右側へずらす
    const twoWay = spec.edges.some((o) => o.from === e.to && o.to === e.from);
    const ox = twoWay ? (-dy / len) * 9 : 0, oy = twoWay ? (dx / len) * 9 : 0;
    const x1 = a.x + (dx / len) * t + ox, y1 = a.y + (dy / len) * t + oy;
    const x2 = b.x - (dx / len) * t + ox, y2 = b.y - (dy / len) * t + oy;
    svg.append(s("line", { x1, y1, x2, y2, stroke: "#c8402f", "stroke-width": 1.5, "marker-end": "url(#arh-arrow)" }));
    if (e.label) {
      svg.append(
        s("text", {
          x: (x1 + x2) / 2 + ox * 1.6, y: (y1 + y2) / 2 + 4 + oy * 1.6, "text-anchor": "middle", "font-size": 11, fill: "#22201c",
          stroke: "#fffdf8", "stroke-width": 4, "paint-order": "stroke", "stroke-linejoin": "round",
        }, e.label.slice(0, 12)),
      );
    }
  }
  for (const node of spec.nodes) {
    const p = pos.get(node.id)!;
    svg.append(s("rect", { x: p.x - BW / 2, y: p.y - BH / 2, width: BW, height: BH, rx: 8, fill: "#fff", stroke: "#22201c", "stroke-width": 1.5 }));
    const lines = wrap(node.label, 7, 2);
    lines.forEach((ln, i) => {
      svg.append(s("text", { x: p.x, y: p.y + 4 + (i - (lines.length - 1) / 2) * 14, "text-anchor": "middle", "font-size": 12, fill: "#22201c" }, ln));
    });
  }
  return svg;
}

export function renderDiagram(spec: DiagramSpec): HTMLElement {
  const root = h("div", { class: "dg" }, h("h3", null, spec.title), spec.summary ? h("p", { class: "sum" }, spec.summary) : null);
  switch (spec.type) {
    case "flow": {
      const box = h("div", { class: "dg-flow" });
      spec.steps.forEach((st, i) => {
        if (i) box.append(h("div", { class: "arrow", "aria-hidden": "true" }, "↓"));
        box.append(h("div", { class: "step" }, h("b", null, st.label), st.note ? h("span", null, st.note) : null));
      });
      root.append(box);
      break;
    }
    case "hierarchy":
      root.append(h("div", { class: "dg-tree" }, h("ul", null, treeEl(spec.root))));
      break;
    case "compare":
      root.append(
        h("table", { class: "dg-table" },
          h("thead", null, h("tr", null, h("th", null, ""), ...spec.columns.map((c) => h("th", null, c)))),
          h("tbody", null, ...spec.rows.map((r) => h("tr", null, h("th", null, r.label), ...r.cells.map((c) => h("td", null, c))))),
        ),
      );
      break;
    case "timeline":
      root.append(h("ol", { class: "dg-time" }, ...spec.events.map((e) => h("li", null, h("b", null, e.when), e.label))));
      break;
    case "relation":
      root.append(relationSvg(spec));
      break;
  }
  return root;
}

export function renderResult(r: ExplainResult): HTMLElement {
  switch (r.kind) {
    case "paraphrase":
      return h("div", null,
        r.point ? h("p", { class: "lead" }, r.point) : null,
        h("div", { class: "kicker" }, "言い換えると"),
        h("p", { style: "margin:0" }, r.paraphrase),
        r.example ? h("div", { class: "kicker" }, "たとえば") : null,
        r.example ? h("p", { style: "margin:0" }, r.example) : null,
      );
    case "terms":
      if (!r.terms.length) return h("p", { class: "notice" }, "この範囲には、説明が必要そうな語句は見つかりませんでした。");
      return h("dl", { class: "terms" },
        ...r.terms.flatMap((t) => [h("dt", null, t.term, t.reading ? h("small", null, t.reading) : null), h("dd", null, t.meaning)]),
      );
    case "diagram":
      return renderDiagram(r.spec);
    case "freeDiagram": {
      // img 経由で表示するので、SVG内のスクリプトは実行されない
      const url = URL.createObjectURL(new Blob([r.svg], { type: "image/svg+xml" }));
      return h("div", { class: "dg" }, h("img", { class: "free", src: url, alt: "AIが描いた図" }));
    }
  }
}

function treeText(n: TreeNode, depth: number): string {
  const self = `${"  ".repeat(depth)}- ${n.label}${n.note ? `(${n.note})` : ""}`;
  return [self, ...(n.children ?? []).map((c) => treeText(c, depth + 1))].join("\n");
}

/** ノートのMarkdown書き出し用 */
export function resultToMarkdown(r: ExplainResult): string {
  switch (r.kind) {
    case "paraphrase":
      return [r.point && `**${r.point}**`, r.paraphrase, r.example && `たとえば: ${r.example}`].filter(Boolean).join("\n\n");
    case "terms":
      return r.terms.map((t) => `- **${t.term}**${t.reading ? `(${t.reading})` : ""}: ${t.meaning}`).join("\n");
    case "freeDiagram":
      return "(AIが描いた図。アプリ内で表示できます)";
    case "diagram": {
      const sp = r.spec;
      const head = `**${sp.title}**${sp.summary ? `\n\n${sp.summary}` : ""}\n\n`;
      switch (sp.type) {
        case "flow":
          return head + sp.steps.map((x, i) => `${i + 1}. ${x.label}${x.note ? ` — ${x.note}` : ""}`).join("\n");
        case "hierarchy":
          return head + treeText(sp.root, 0);
        case "compare":
          return head + [`| | ${sp.columns.join(" | ")} |`, `|${" --- |".repeat(sp.columns.length + 1)}`, ...sp.rows.map((x) => `| ${x.label} | ${x.cells.join(" | ")} |`)].join("\n");
        case "timeline":
          return head + sp.events.map((e) => `- ${e.when}: ${e.label}`).join("\n");
        case "relation": {
          const name = new Map(sp.nodes.map((n) => [n.id, n.label]));
          return head + sp.edges.map((e) => `- ${name.get(e.from)} →${e.label ? `(${e.label})` : ""} ${name.get(e.to)}`).join("\n");
        }
      }
    }
  }
}
