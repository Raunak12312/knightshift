/** Remember settings and the current game in this browser (auto-save / resume). */
import type { Outcome } from "../chess/game";
import type { Level } from "../engine/levels";

export interface Settings {
  level: Level;
  colorChoice: "white" | "black" | "random";
  boardTheme: string;
  sound: boolean;
  coordinates: boolean;
  theme: "auto" | "light" | "dark";
  voiceEngine: "whisper" | "browser";
  voiceModel: "tiny" | "base";
  voiceMode: "push" | "handsfree";
  speakMoves: boolean; // read the AI's moves aloud
  voiceConfirm: boolean; // ask "play Nf3?" before playing a spoken move
}

export interface SavedGame {
  startFen: string;
  moves: string[];
  level: Level;
  playerColor: "white" | "black";
  flipped: boolean;
  outcome: Outcome | null;
}

export const DEFAULT_SETTINGS: Settings = {
  level: "intermediate",
  colorChoice: "white",
  boardTheme: "walnut",
  sound: true,
  coordinates: true,
  theme: "auto",
  voiceEngine: "whisper",
  voiceModel: "tiny",
  voiceMode: "push",
  speakMoves: true,
  voiceConfirm: false,
};

const KEY_SETTINGS = "knightshift.settings.v1";
const KEY_GAME = "knightshift.game.v1";

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null; // private mode, blocked storage, corrupt data
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage unavailable: the game still works, it just won't be remembered
  }
}

export const loadSettings = (): Settings => ({ ...DEFAULT_SETTINGS, ...(read<Partial<Settings>>(KEY_SETTINGS) ?? {}) });
export const saveSettings = (s: Settings): void => write(KEY_SETTINGS, s);
export const loadGame = (): SavedGame | null => read<SavedGame>(KEY_GAME);
export const saveGame = (g: SavedGame): void => write(KEY_GAME, g);
