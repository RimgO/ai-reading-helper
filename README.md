# AI Reading Helper

紙の本をスマホで撮り、読んでいて分からない所だけをAIに聞く読書支援アプリ(PWA)です。
文字認識(OCR)は端末の中だけで行い、解説は Gemini(オンライン)で作ります。端末内AIによる解説は未実装です。

## できること(v0.1)

- **カメラで読む(標準)**: カメラを映したまま、分からない所を指でなぞって囲む。触れた瞬間に映像が止まり、囲んだ範囲だけを端末内でOCRして解説する
- **ページ全体を読む**: 撮影または写真から選択し、ページ全体をOCRしてから行や図表を選ぶ
- **端末内OCR**: NDLOCR-Lite(DEIM → XY-Cut → PARSeq)をブラウザ内で実行。初回にモデル(約80MB)を取得し、以降は通信なしで動作
- **範囲選択の2モード**
  - 文章のみ: 囲んだ範囲(ページ全体モードでは選んだ行)の文字だけをAIに渡す
  - 図表も含む: 囲んだ範囲の切り抜き画像もAIに渡す
- **解説シート**: 言い換え / 用語 / 図解。説明の水準は「やさしく・ふつう・詳しく」
- **図解**: 定型図(流れ・階層・比較・時系列・関係の5種)と、AIが直接描く自由作図(SVG)
- **読書ノート**: 解説を本ごとに保存、検索、Markdownで書き出し
- **実機検証ログ**: OCRの所要時間や端末情報を設定画面に記録(コピー可)

## 動かし方

```bash
npm install
npm run dev      # http://localhost:6174/ai-reading-helper/
```

`dev` と `build` の前に、OCRモデルを `public/models/` へ自動で取得します(`npm run models`)。

### iPhoneで試す

カメラとService WorkerはHTTPSが必要なので、GitHub Pagesに置くのが手軽です。

1. GitHubに `ai-reading-helper` という名前のリポジトリを作り、このフォルダをpushする
2. リポジトリの Settings → Pages で Source を「GitHub Actions」にする
3. `.github/workflows/deploy.yml` が走り、`https://<ユーザー名>.github.io/ai-reading-helper/` で公開される
4. iPhoneのSafariで開く。共有メニューの「ホーム画面に追加」でアプリとして使える

リポジトリ名を変える場合は、`BASE=/別の名前/ npm run build` のようにベースパスを指定してください。

### Gemini の設定

設定画面で APIキー(Google AI Studio で発行)とモデル名を入れ、「接続を確認」を押します。
キーは端末内(localStorage)にだけ保存されます。Gemini を使うと、選んだ範囲の文字とページの文脈、
「図表も含む」の場合は枠内の切り抜き画像が Google に送信されます。ページ全体の画像は送りません。

## 構成

```
src/
├── main.ts                 画面(読む / ノート / 設定)、範囲選択、解説シート
├── store.ts                設定・ノート・検証ログの保存
├── explain/
│   ├── types.ts            解説エンジンの共通インターフェース(ExplainProvider)
│   ├── prompts.ts          言い換え・用語・図解のプロンプト
│   ├── parse.ts            AIの応答の検証と整形
│   ├── providers.ts        Gemini の実装と、端末内AIの差し込み口
│   └── render.ts           解説と5種類の定型図の描画、Markdown書き出し
├── worker/ocr.worker.ts    OCRパイプライン(Web Worker)
└── engine/ parser/ reading-order/ config/ storage/   ndlocr-lite-wasm 由来のOCR実装
public/
├── sw.js                   オフライン起動用キャッシュと COOP/COEP ヘッダーの付与
└── manifest.webmanifest
```

端末内AIを足すときは、`ExplainProvider` を実装して `main.ts` の `providers` に登録します。

## まだないもの

- 端末内AIによる解説(実機検証の結果でモデルを決めてから実装)
- 台形補正と撮影ガイド
- 英語OCR(オプション)
- 前のページの文脈の引き継ぎ(カメラで読む場合、AIに渡す文脈は囲んだ範囲だけ)

## クレジットとライセンス

このリポジトリのうち、新しく書いた部分(`src/main.ts`, `src/store.ts`, `src/explain/`, `public/sw.js`, `index.html` など)は
MIT ライセンス(`LICENSE`)です。下記の ndlocr-lite-wasm 由来のOCR実装は MIT ではなく **CC BY 4.0** のままです。

- OCRの実装(`src/engine`, `src/parser`, `src/reading-order`, `src/config`, `src/storage`, `src/worker`)は
  [ndlocr-lite-wasm](https://github.com/tamoco-mocomoco/ndlocr-lite-wasm)(CC BY 4.0)を基にしています。
  変更点: ONNX Runtime Web の読み込みを WASM 専用ビルドに変更。
  ライセンス全文は `third_party/ndlocr-lite-wasm/` にあります。
- OCRモデルは国立国会図書館の [NDLOCR-Lite](https://github.com/ndl-lab/ndlocr-lite) のもので、同ライセンスに従います。
- 着想は [offline-ocr](https://github.com/tamoco-mocomoco/offline-ocr)。
- 推論は [ONNX Runtime Web](https://github.com/microsoft/onnxruntime)(MIT)。
- サンプル画像(`public/sample.jpg`)は ndlocr-lite-wasm 同梱の国立国会図書館デジタルコレクションの画像です。
