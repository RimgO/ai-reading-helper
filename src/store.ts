import { get, set } from "idb-keyval";
import type { ExplainKind, ExplainResult, Level } from "./explain/types";

export interface Settings {
  book: string;
  presetId: string;
  engine: "gemini" | "local";
  geminiKey: string;
  geminiModel: string;
  selMode: "text" | "figure";
}

const SETTINGS_KEY = "arh.settings";
const DEFAULTS: Settings = {
  book: "",
  presetId: "standard",
  engine: "gemini",
  geminiKey: "",
  geminiModel: "gemini-3.6-flash",
  selMode: "text",
};

export function loadSettings(): Settings {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}") };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSettings(s: Settings): void {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
}

export interface Note {
  id: string;
  book: string;
  at: number;
  selMode: "text" | "figure";
  source: string;
  crop?: string; // data URL (図表も含む の切り抜き)
  kind: ExplainKind;
  level: Level;
  engine: string;
  result: ExplainResult;
}

const NOTES_KEY = "arh.notes";

export async function loadNotes(): Promise<Note[]> {
  return (await get<Note[]>(NOTES_KEY)) ?? [];
}

export async function addNote(n: Note): Promise<void> {
  const all = await loadNotes();
  all.unshift(n);
  await set(NOTES_KEY, all);
}

export async function deleteNote(id: string): Promise<void> {
  const all = await loadNotes();
  await set(NOTES_KEY, all.filter((n) => n.id !== id));
}

/** 実機検証用の計測ログ */
export interface RunLog {
  at: string;
  preset: string;
  image: string;
  initMs: number;
  detectMs: number;
  totalMs: number;
  lines: number;
  chars: number;
}

const LOG_KEY = "arh.runlog";

export function loadRunLog(): RunLog[] {
  try {
    return JSON.parse(localStorage.getItem(LOG_KEY) ?? "[]");
  } catch {
    return [];
  }
}

export function pushRunLog(r: RunLog): void {
  const all = loadRunLog();
  all.unshift(r);
  localStorage.setItem(LOG_KEY, JSON.stringify(all.slice(0, 30)));
}
