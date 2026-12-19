// OCRモデルを ndlocr-lite-wasm のリポジトリから取得して public/models/ に置く。
// すでにあるファイルは取得しない。dev / build の前に自動で走る。
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// 取得元を固定しておく(上流が変わっても同じモデルで動くように)
const COMMIT = "5381df4c3855f93af52de8228b47969747d04293";
const BASE = `https://raw.githubusercontent.com/tamoco-mocomoco/ndlocr-lite-wasm/${COMMIT}/public/models/`;
const FILES = [
  "deim-s-1024x1024.onnx",
  "deim-s-1024x1024_int8.onnx",
  "parseq-ndl-16x768-100-tiny-165epoch-tegaki2.onnx",
];
const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "models");
mkdirSync(dir, { recursive: true });

for (const name of FILES) {
  const dest = join(dir, name);
  if (existsSync(dest)) continue;
  process.stdout.write(`モデルを取得中: ${name} ... `);
  const res = await fetch(BASE + name);
  if (!res.ok) throw new Error(`${name} を取得できませんでした (${res.status})`);
  const buf = Buffer.from(await res.arrayBuffer());
  writeFileSync(dest, buf);
  console.log(`${(buf.length / 1e6).toFixed(1)} MB`);
}
