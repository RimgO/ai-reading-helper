export type ExplainKind = "paraphrase" | "terms" | "diagram" | "freeDiagram";
export type Level = "easy" | "normal" | "detail";

export interface ExplainRequest {
  kind: ExplainKind;
  level: Level;
  /** 選択範囲のテキスト(図表も含むの場合は枠内の認識テキスト) */
  selection: string;
  /** ページ全体の認識テキスト(読み順) */
  context: string;
  /** 本のタイトル(任意) */
  book: string;
  /** 図表も含むの場合の切り抜き画像(JPEG, base64 本体のみ) */
  imageBase64?: string;
}

export interface Paraphrase {
  kind: "paraphrase";
  point: string;
  paraphrase: string;
  example?: string;
}

export interface Terms {
  kind: "terms";
  terms: { term: string; reading?: string; meaning: string }[];
}

export interface TreeNode {
  label: string;
  note?: string;
  children?: TreeNode[];
}

export type DiagramSpec = { title: string; summary?: string } & (
  | { type: "flow"; steps: { label: string; note?: string }[] }
  | { type: "hierarchy"; root: TreeNode }
  | { type: "compare"; columns: string[]; rows: { label: string; cells: string[] }[] }
  | { type: "timeline"; events: { when: string; label: string }[] }
  | {
      type: "relation";
      nodes: { id: string; label: string }[];
      edges: { from: string; to: string; label?: string }[];
    }
);

export interface Diagram {
  kind: "diagram";
  spec: DiagramSpec;
}

export interface FreeDiagram {
  kind: "freeDiagram";
  svg: string;
}

export type ExplainResult = Paraphrase | Terms | Diagram | FreeDiagram;

/**
 * 解説エンジンの共通インターフェース。
 * 端末内AIとオンラインAIを同じ口で差し替える。
 */
export interface ExplainProvider {
  id: string;
  label: string;
  /** 使える状態か。使えない場合は理由を返す */
  unavailableReason(): string | null;
  /** 図表の切り抜き画像を扱えるか */
  supportsImage: boolean;
  /** 端末の外にデータを送るか */
  online: boolean;
  explain(req: ExplainRequest, signal?: AbortSignal): Promise<ExplainResult>;
}
