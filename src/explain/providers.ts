import { buildPrompt } from "./prompts";
import { parseResult } from "./parse";
import type { ExplainProvider, ExplainRequest, ExplainResult } from "./types";
import type { Settings } from "../store";

const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta/models";

export async function geminiGenerate(
  key: string,
  model: string,
  parts: unknown[],
  json: boolean,
  signal?: AbortSignal,
): Promise<string> {
  const res = await fetch(`${GEMINI_BASE}/${encodeURIComponent(model)}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({
      contents: [{ role: "user", parts }],
      generationConfig: json ? { responseMimeType: "application/json" } : {},
    }),
    signal,
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = body?.error?.message ?? res.statusText;
    throw new Error(`Gemini API エラー (${res.status}): ${msg}`);
  }
  const text = (body?.candidates?.[0]?.content?.parts ?? [])
    .map((p: { text?: string }) => p.text ?? "")
    .join("");
  if (!text) {
    const why = body?.promptFeedback?.blockReason ?? body?.candidates?.[0]?.finishReason ?? "不明";
    throw new Error(`Gemini から本文が返りませんでした (${why})`);
  }
  return text;
}

/** オンラインAI: Gemini API(利用者自身のAPIキーで呼ぶ) */
export function geminiProvider(getSettings: () => Settings): ExplainProvider {
  return {
    id: "gemini",
    label: "Gemini",
    online: true,
    supportsImage: true,
    unavailableReason() {
      if (!getSettings().geminiKey) return "設定画面で Gemini のAPIキーを入れてください。";
      if (!navigator.onLine) return "オフラインです。Gemini はネットワーク接続が必要です。";
      return null;
    },
    async explain(req: ExplainRequest, signal?: AbortSignal): Promise<ExplainResult> {
      const s = getSettings();
      const parts: unknown[] = [{ text: buildPrompt(req) }];
      if (req.imageBase64) parts.push({ inline_data: { mime_type: "image/jpeg", data: req.imageBase64 } });
      const json = req.kind !== "freeDiagram";
      const text = await geminiGenerate(s.geminiKey, s.geminiModel, parts, json, signal);
      try {
        return parseResult(req.kind, text);
      } catch (e) {
        // 図解の設計データが壊れていた場合は、箇条書きに落とす代わりに流れ図1本で救う
        if (req.kind === "diagram") {
          const lines = text.split(/\n+/).map((l) => l.replace(/^[\s\-*・\d.]+/, "").trim()).filter(Boolean).slice(0, 6);
          if (lines.length >= 2) {
            return { kind: "diagram", spec: { type: "flow", title: "要点", steps: lines.map((label) => ({ label: label.slice(0, 60) })) } };
          }
        }
        throw new Error(`応答を読み取れませんでした: ${(e as Error).message}`);
      }
    },
  };
}

/**
 * 端末内AI。iPhone実機での速度・メモリ検証の結果でモデルと推論ライブラリを決めてから実装する。
 * いまは差し込み口だけを用意している。
 */
export function localProvider(): ExplainProvider {
  return {
    id: "local",
    label: "端末内AI",
    online: false,
    supportsImage: false,
    unavailableReason() {
      return "端末内AIは未実装です。実機検証でモデルを決めてから組み込みます。";
    },
    async explain(): Promise<ExplainResult> {
      throw new Error("端末内AIは未実装です");
    },
  };
}
