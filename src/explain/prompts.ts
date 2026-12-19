import type { ExplainRequest, Level } from "./types";

const LEVEL: Record<Level, string> = {
  easy: "中学生にも分かる言葉で、できるだけ短く。専門用語は使わない。",
  normal: "社会人の一般読者向けに、平易かつ正確に。",
  detail: "背景や前提、著者がなぜそう言うのかまで踏み込んで、やや詳しく。",
};

function base(req: ExplainRequest): string {
  const book = req.book ? `本のタイトル: ${req.book}\n` : "";
  const img = req.imageBase64
    ? "添付画像は、読者が枠で囲んだ範囲の切り抜き(図・表・グラフを含む)です。画像の内容を主な手がかりにしてください。\n"
    : "";
  return [
    "あなたは読書を手伝う家庭教師です。読者は本(主にビジネス書)を読んでいて、選択範囲が理解しづらいと感じています。",
    "ページ全体の文字認識結果を文脈として使い、選択範囲だけを解説してください。",
    "文字認識には誤字が混ざることがあります。文脈から自然に補って読んでください。",
    "本に書かれていない内容を、本の主張であるかのように述べないでください。",
    `説明の水準: ${LEVEL[req.level]}`,
    img,
    book,
    "### ページ全体(文脈)",
    req.context.slice(0, 6000) || "(なし)",
    "",
    "### 選択範囲",
    req.selection || "(テキストなし。添付画像を見てください)",
    "",
  ].join("\n");
}

export function buildPrompt(req: ExplainRequest): string {
  switch (req.kind) {
    case "paraphrase":
      return (
        base(req) +
        [
          "### 出力",
          "次のJSONだけを返してください。",
          '{"point": "一言でいうと何か(40字以内)", "paraphrase": "選択範囲の言い換え(2〜4文)", "example": "身近な例え(1〜2文。不要なら空文字)"}',
        ].join("\n")
      );
    case "terms":
      return (
        base(req) +
        [
          "### 出力",
          "選択範囲の中から、読者がつまずきそうな語句を最大6個選び、次のJSONだけを返してください。",
          "meaning は、この文脈での意味を1〜2文で。reading は読みがなが必要な語だけ。",
          '{"terms": [{"term": "語句", "reading": "よみ", "meaning": "説明"}]}',
        ].join("\n")
      );
    case "diagram":
      return (
        base(req) +
        [
          "### 出力",
          "選択範囲の内容を図解するための設計データを、次のいずれか1つの型のJSONだけで返してください。",
          "内容に最も合う型を選ぶこと。ラベルは短く(各20字以内)、要素は多くても7個まで。",
          "- 手順や因果の流れ: {\"type\":\"flow\",\"title\":\"\",\"summary\":\"\",\"steps\":[{\"label\":\"\",\"note\":\"\"}]}",
          "- 分類や構成: {\"type\":\"hierarchy\",\"title\":\"\",\"summary\":\"\",\"root\":{\"label\":\"\",\"children\":[{\"label\":\"\",\"note\":\"\",\"children\":[]}]}}",
          "- 比較や2軸のマトリクス: {\"type\":\"compare\",\"title\":\"\",\"summary\":\"\",\"columns\":[\"観点A\",\"観点B\"],\"rows\":[{\"label\":\"対象\",\"cells\":[\"\",\"\"]}]}",
          "- 時間の経過: {\"type\":\"timeline\",\"title\":\"\",\"summary\":\"\",\"events\":[{\"when\":\"\",\"label\":\"\"}]}",
          "- 要素同士の関係: {\"type\":\"relation\",\"title\":\"\",\"summary\":\"\",\"nodes\":[{\"id\":\"a\",\"label\":\"\"}],\"edges\":[{\"from\":\"a\",\"to\":\"b\",\"label\":\"\"}]}",
          "title は図が示す結論を一文で。summary は図の読み方を1文で。",
        ].join("\n")
      );
    case "freeDiagram":
      return (
        base(req) +
        [
          "### 出力",
          "選択範囲の内容を説明する図を、SVGコードだけで返してください(説明文やコードフェンスは不要)。",
          "条件: viewBox は 0 0 360 H(Hは内容に合わせる)。背景は白。font-family は sans-serif、文字は12px以上。",
          "日本語のラベルは短くし、図形からはみ出さないよう1行12文字以内で改行(tspan)すること。",
          "script、foreignObject、外部参照(href, url)は使わないこと。色は3色以内。",
        ].join("\n")
      );
  }
}
