/** The KnightShift page: board rendering, input wiring, AI turns, dialogs, sound and auto-save. */
import { Game, type Outcome } from "../chess/game";
import { describeMove, toSan, uciToMove } from "../chess/notation";
import {
  BLACK,
  F_CAPTURE,
  fileOf,
  KING,
  moveFlags,
  moveFrom,
  movePromo,
  moveTo,
  pieceColor,
  pieceType,
  rankOf,
  square,
  squareName,
  START_FEN,
  WHITE,
} from "../chess/position";
import { CancelledError, EngineClient } from "../engine/client";
import { materialBalance } from "../engine/evaluate";
import { LEVEL_INFO, type Level } from "../engine/levels";
import { MoveInput, type InputResult } from "./input";
import { pieceImage } from "./pieces";
import { play as sound } from "./sound";
import { loadGame, loadSettings, saveGame, saveSettings, type Settings } from "./storage";
import { VoiceController, type VoiceState } from "../voice/controller";
import { interpret, moveToSpeech, type VoiceCommand } from "../voice/phrases";

const BOARD_THEMES = ["walnut", "ocean", "slate", "forest", "rose"];
const PIECE_NAMES = ["", "pawn", "knight", "bishop", "rook", "queen", "king"];
const COMMAND_LABELS: Record<VoiceCommand, string> = { undo: "Undo", hint: "Hint", flip: "Flip board", "new-game": "New game", resign: "Resign", cancel: "Cancel", yes: "Yes", no: "No" };
const AI_MIN_DELAY_MS = 350; // instant replies feel robotic
const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

type Color = "white" | "black";

export class App {
  private settings: Settings = loadSettings();
  private game = new Game();
  private level: Level = this.settings.level;
  private human: Color = "white";
  private flipped = false;
  private outcome: Outcome | null = null;
  private thinking = false;
  private aiToken = 0;
  private lastMove: number | null = null;
  private hint: { from: number; to: number } | null = null;
  private cursor = square(4, 1);
  private readonly engine = new EngineClient();
  private readonly input: MoveInput;
  private readonly squares: HTMLDivElement[] = []; // indexed by 0x88 square
  private drag: { from: number; startX: number; startY: number; ghost: HTMLDivElement | null; wasSelected: boolean } | null = null;

  private readonly board = $<HTMLDivElement>("board");
  private readonly voice: VoiceController;
  private pendingVoiceMove: number | null = null;
  private lastVoiceMs = 0;

  constructor() {
    this.input = new MoveInput({
      position: () => this.game.pos,
      legal: () => this.game.legal(),
      canMove: () => this.humanToMove(),
      humanColor: () => (this.human === "white" ? WHITE : BLACK),
    });
    this.applyAppearance();
    this.buildBoard();
    this.bindControls();
    this.bindPointer();
    this.bindKeyboard();
    this.voice = new VoiceController({
      state: (state, detail) => this.renderVoiceState(state, detail),
      transcript: (alternatives, info) => {
        this.lastVoiceMs = info.ms;
        this.onVoice(alternatives);
        this.lastVoiceMs = 0;
      },
      level: (level) => ($("voiceMeter").style.width = `${Math.round(level * 100)}%`),
    });
    this.bindVoice();
    this.restoreOrStart();
  }

  // ---------------------------------------------------------------- game flow

  private restoreOrStart(): void {
    const saved = loadGame();
    if (saved) {
      try {
        this.game = Game.fromUci(saved.startFen, saved.moves);
        this.level = saved.level;
        this.human = saved.playerColor;
        this.flipped = saved.flipped;
        this.outcome = saved.outcome ?? this.game.outcome();
        this.lastMove = this.game.moves.at(-1) ?? null;
        this.cursor = this.human === "white" ? square(4, 1) : square(4, 6);
        this.render();
        if (!this.outcome) {
          this.setStatusNote("Welcome back: your game was restored.");
          if (!this.humanToMove()) void this.aiTurn();
          return;
        }
      } catch {
        // corrupt save: fall through to a fresh game
      }
    }
    this.render();
    this.openNewGameDialog(false);
  }

  private startGame(level: Level, colorChoice: Settings["colorChoice"]): void {
    this.engine.cancel();
    this.aiToken++;
    this.thinking = false;
    this.game = new Game(START_FEN);
    this.level = level;
    this.human = colorChoice === "random" ? (Math.random() < 0.5 ? "white" : "black") : colorChoice;
    this.flipped = this.human === "black";
    this.outcome = null;
    this.lastMove = null;
    this.hint = null;
    this.input.clear();
    this.cursor = this.human === "white" ? square(4, 1) : square(4, 6);
    this.statusNote = "";
    this.setInputMessage("");
    this.save();
    this.render();
    this.announce(`New game at ${LEVEL_INFO[level].label} level. You play ${this.human}.`);
    if (!this.humanToMove()) void this.aiTurn();
  }

  private humanToMove(): boolean {
    return !this.outcome && !this.thinking && this.game.turn === this.human;
  }

  private commit(move: number, byHuman: boolean): void {
    const pos = this.game.pos;
    const captured = moveFlags(move) & F_CAPTURE;
    const words = describeMove(pos, move);
    const speech = !byHuman && this.voice.on && this.settings.speakMoves ? moveToSpeech(pos, move, toSan(pos, move, this.game.legal())) : "";
    const san = this.game.play(move);
    this.pendingVoiceMove = null;
    $("voiceConfirmBox").hidden = true;
    this.lastMove = move;
    this.hint = null;
    this.input.clear();
    this.outcome = this.game.outcome();
    this.save();
    this.render(move);
    const check = this.game.inCheck();
    sound(this.outcome ? "end" : check ? "check" : captured ? "capture" : "move", this.settings.sound);
    this.announce(`${byHuman ? "You" : "AI"}: ${san}, ${words}${check && !this.outcome ? ". Check" : ""}.`);
    if (speech) this.speak(speech);
    if (this.outcome) this.finish();
    else if (byHuman) void this.aiTurn();
  }

  private async aiTurn(): Promise<void> {
    if (this.outcome || this.game.turn === this.human) return;
    const token = ++this.aiToken;
    this.thinking = true;
    this.render();
    const started = performance.now();
    try {
      const reply = await this.engine.ask({
        kind: "move",
        startFen: this.game.startFen,
        moves: this.game.uciHistory(),
        level: this.level,
      });
      const wait = AI_MIN_DELAY_MS - (performance.now() - started);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      if (token !== this.aiToken) return; // undone / new game meanwhile
      const move = uciToMove(this.game.pos, reply.uci, this.game.legal());
      if (move < 0) throw new Error(`engine returned an illegal move: ${reply.uci}`);
      this.thinking = false;
      this.commit(move, false);
    } catch (err) {
      if (err instanceof CancelledError || token !== this.aiToken) return;
      this.thinking = false;
      this.render();
      this.setInputMessage(`The AI ran into a problem (${(err as Error).message}). Press Undo or start a new game.`, true);
    }
  }

  private async askHint(): Promise<void> {
    if (!this.humanToMove()) return;
    const token = this.aiToken;
    this.setInputMessage("💡 Thinking about a good move…");
    try {
      const reply = await this.engine.ask({ kind: "hint", startFen: this.game.startFen, moves: this.game.uciHistory(), level: this.level, timeMs: 1200 });
      if (token !== this.aiToken || !this.humanToMove()) return;
      const move = uciToMove(this.game.pos, reply.uci, this.game.legal());
      if (move < 0) return;
      this.hint = { from: moveFrom(move), to: moveTo(move) };
      this.setInputMessage(`💡 Hint: ${toSan(this.game.pos, move, this.game.legal())}`);
      this.render();
    } catch (err) {
      if (!(err instanceof CancelledError)) this.setInputMessage("Couldn't compute a hint.", true);
    }
  }

  private undo(): void {
    if (this.game.moves.length === 0) return;
    this.engine.cancel();
    this.aiToken++;
    this.thinking = false;
    this.game.undo();
    while (this.game.moves.length > 0 && this.game.turn !== this.human) this.game.undo();
    this.outcome = null;
    this.lastMove = this.game.moves.at(-1) ?? null;
    this.hint = null;
    this.input.clear();
    this.save();
    this.setInputMessage("↶ Move taken back.");
    this.render();
    if (this.game.turn !== this.human) void this.aiTurn(); // you play Black and undid everything
  }

  private async resign(): Promise<void> {
    if (this.outcome || this.game.moves.length === 0) return;
    if (!(await this.confirm("Resign this game?"))) return;
    this.engine.cancel();
    this.aiToken++;
    this.thinking = false;
    const winner: Color = this.human === "white" ? "black" : "white";
    this.outcome = { result: winner === "white" ? "1-0" : "0-1", reason: "resignation", winner };
    this.save();
    this.render();
    sound("end", this.settings.sound);
    this.finish();
  }

  private finish(): void {
    const o = this.outcome;
    if (!o) return;
    const won = o.winner === this.human;
    const lost = o.winner !== null && !won;
    $("resultEmoji").textContent = won ? "🏆" : lost ? "🤖" : "🤝";
    $("resultTitle").textContent = won ? "You win!" : lost ? (o.reason === "resignation" ? "You resigned" : "The AI wins") : "Draw";
    $("resultText").textContent = `${capitalize(o.reason)} · ${o.result} · ${LEVEL_INFO[this.level].label} level · ${Math.ceil(this.game.moves.length / 2)} moves`;
    this.announce(`${$("resultTitle").textContent}. ${$("resultText").textContent}.`);
    window.setTimeout(() => showDialog("resultDialog"), 450);
  }

  private save(): void {
    saveGame({
      startFen: this.game.startFen,
      moves: this.game.uciHistory(),
      level: this.level,
      playerColor: this.human,
      flipped: this.flipped,
      outcome: this.outcome,
    });
  }

  // ---------------------------------------------------------------- input handling

  private handle(result: InputResult): void {
    switch (result.kind) {
      case "move":
        this.setInputMessage("");
        this.commit(result.move, true);
        return;
      case "selected":
      case "deselected":
        this.render();
        return;
      case "promotion":
        this.render();
        this.choosePromotion(result.options);
        return;
      case "ambiguous": {
        const msg = $("inputMsg");
        msg.className = "input-msg";
        msg.textContent = "Which one? ";
        for (const m of result.candidates) {
          const b = document.createElement("button");
          b.type = "button";
          b.className = "btn";
          b.textContent = `${toSan(this.game.pos, m, this.game.legal())} (${squareName(moveFrom(m))})`;
          b.onclick = () => this.humanToMove() && this.commit(m, true);
          msg.appendChild(b);
        }
        return;
      }
      case "illegal":
        this.setInputMessage(result.message, true);
        sound("illegal", this.settings.sound);
        this.board.classList.remove("shake");
        void this.board.offsetWidth;
        this.board.classList.add("shake");
        this.render();
        return;
      case "not-your-turn":
        this.setInputMessage(this.outcome ? "The game is over. Start a new game or take back a move." : "Wait for the AI to move…", true);
    }
  }

  private choosePromotion(options: number[]): void {
    const wrap = $("promoOptions");
    wrap.replaceChildren();
    const color = this.human === "white" ? WHITE : BLACK;
    for (const m of options) {
      const b = document.createElement("button");
      b.type = "button";
      b.title = PIECE_NAMES[movePromo(m)];
      b.setAttribute("aria-label", `Promote to ${PIECE_NAMES[movePromo(m)]}`);
      b.style.backgroundImage = pieceImage(movePromo(m), color);
      b.onclick = () => {
        closeDialog("promoDialog");
        if (this.humanToMove()) this.commit(m, true);
      };
      wrap.appendChild(b);
    }
    showDialog("promoDialog");
    (wrap.firstElementChild as HTMLButtonElement | null)?.focus();
  }

  private bindPointer(): void {
    this.board.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      const sq = this.squareAt(e.clientX, e.clientY);
      if (sq < 0) return;
      this.board.classList.remove("kbd");
      this.cursor = sq;
      const p = this.game.pos.board[sq];
      const own = p && pieceColor(p) === (this.human === "white" ? WHITE : BLACK);
      if (own && this.humanToMove()) {
        const wasSelected = this.input.selected === sq;
        if (!wasSelected) this.handle(this.input.square(sq));
        this.drag = { from: sq, startX: e.clientX, startY: e.clientY, ghost: null, wasSelected };
        this.board.setPointerCapture(e.pointerId);
        e.preventDefault();
      } else {
        this.handle(this.input.square(sq));
      }
    });
    this.board.addEventListener("pointermove", (e) => {
      const d = this.drag;
      if (!d) return;
      if (!d.ghost && Math.hypot(e.clientX - d.startX, e.clientY - d.startY) > 5) {
        const pieceEl = this.squares[d.from].querySelector<HTMLDivElement>(".piece");
        if (!pieceEl) return;
        const size = pieceEl.getBoundingClientRect().width;
        const ghost = document.createElement("div");
        ghost.className = "ghost";
        ghost.style.width = ghost.style.height = `${size}px`;
        ghost.style.backgroundImage = pieceEl.style.backgroundImage;
        document.body.appendChild(ghost);
        pieceEl.classList.add("dragging");
        d.ghost = ghost;
      }
      if (d.ghost) {
        const size = d.ghost.getBoundingClientRect().width;
        d.ghost.style.left = `${e.clientX - size / 2}px`;
        d.ghost.style.top = `${e.clientY - size / 2}px`;
      }
    });
    const end = (e: PointerEvent): void => {
      const d = this.drag;
      if (!d) return;
      this.drag = null;
      d.ghost?.remove();
      this.squares[d.from].querySelector(".piece")?.classList.remove("dragging");
      const target = this.squareAt(e.clientX, e.clientY);
      if (e.type === "pointercancel") return this.render();
      if (d.ghost) {
        if (target >= 0 && target !== d.from) this.handle(this.input.drop(d.from, target));
        else this.render();
      } else if (d.wasSelected) {
        this.handle(this.input.square(d.from)); // second click on the same piece: deselect
      }
    };
    this.board.addEventListener("pointerup", end);
    this.board.addEventListener("pointercancel", end);
  }

  private bindKeyboard(): void {
    this.board.addEventListener("keydown", (e) => {
      const dir: Record<string, [number, number]> = { ArrowUp: [0, 1], ArrowDown: [0, -1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
      if (dir[e.key]) {
        e.preventDefault();
        this.board.classList.add("kbd");
        let [df, dr] = dir[e.key];
        if (this.flipped) {
          df = -df;
          dr = -dr;
        }
        const f = Math.min(7, Math.max(0, fileOf(this.cursor) + df));
        const r = Math.min(7, Math.max(0, rankOf(this.cursor) + dr));
        this.cursor = square(f, r);
        this.render();
        const p = this.game.pos.board[this.cursor];
        this.announce(`${squareName(this.cursor)}${p ? `, ${pieceColor(p) === WHITE ? "white" : "black"} ${PIECE_NAMES[pieceType(p)]}` : ""}`);
      } else if (e.key === "Enter" || (e.key === " " && !this.pushToTalkActive())) {
        e.preventDefault();
        this.board.classList.add("kbd");
        this.handle(this.input.square(this.cursor));
      } else if (e.key === "Escape") {
        this.input.clear();
        this.render();
      }
    });

    document.addEventListener("keydown", (e) => {
      const el = document.activeElement;
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || document.querySelector("dialog[open]")) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === " " && this.pushToTalkActive()) {
        e.preventDefault();
        if (!e.repeat) this.voice.pushStart();
        $("voiceTalk").classList.add("active");
        return;
      }
      if (key === "v") this.toggleVoice();
      if (key === "/") {
        e.preventDefault();
        $<HTMLInputElement>("moveInput").focus();
      } else if (key === "u") this.undo();
      else if (key === "h") void this.askHint();
      else if (key === "f") this.flip();
      else if (key === "n") this.openNewGameDialog(true);
      else if (key === "m") this.toggleSound();
    });
    document.addEventListener("keyup", (e) => {
      if (e.key === " " && $("voiceTalk").classList.contains("active")) {
        e.preventDefault(); // otherwise Space would also "click" a focused button (e.g. turn voice off)
        $("voiceTalk").classList.remove("active");
        void this.voice.pushEnd();
      }
    });
  }

  private bindControls(): void {
    $("btnNew").onclick = () => this.openNewGameDialog(true);
    $("btnUndo").onclick = () => this.undo();
    $("btnHint").onclick = () => void this.askHint();
    $("btnFlip").onclick = () => this.flip();
    $("btnResign").onclick = () => void this.resign();
    $("btnSound").onclick = () => this.toggleSound();
    $("btnCoords").onclick = () => {
      this.settings.coordinates = !this.settings.coordinates;
      saveSettings(this.settings);
      this.render();
    };
    $("btnBoardTheme").onclick = () => {
      const i = BOARD_THEMES.indexOf(this.settings.boardTheme);
      this.settings.boardTheme = BOARD_THEMES[(i + 1) % BOARD_THEMES.length];
      saveSettings(this.settings);
      this.applyAppearance();
    };
    $("btnTheme").onclick = () => {
      const dark = this.settings.theme === "dark" || (this.settings.theme === "auto" && matchMedia("(prefers-color-scheme: dark)").matches);
      this.settings.theme = dark ? "light" : "dark";
      saveSettings(this.settings);
      this.applyAppearance();
    };

    $("moveForm").addEventListener("submit", (e) => {
      e.preventDefault();
      const field = $<HTMLInputElement>("moveInput");
      const text = field.value.trim();
      if (!text) return;
      const result = this.input.text(text);
      if (result.kind === "move") field.value = "";
      this.handle(result);
    });

    const form = $<HTMLFormElement>("newGameForm");
    form.addEventListener("submit", (e) => {
      const submitter = (e as SubmitEvent).submitter as HTMLButtonElement | null;
      if (submitter?.value !== "start") return;
      const data = new FormData(form);
      this.settings.level = (data.get("level") as Level) ?? "intermediate";
      this.settings.colorChoice = (data.get("color") as Settings["colorChoice"]) ?? "white";
      saveSettings(this.settings);
      this.startGame(this.settings.level, this.settings.colorChoice);
    });
    $<HTMLDialogElement>("newGameDialog").addEventListener("cancel", (e) => {
      if (this.game.moves.length === 0 && !loadGame()) e.preventDefault(); // first visit: must pick
    });

    $("resultNew").onclick = () => {
      closeDialog("resultDialog");
      this.openNewGameDialog(true);
    };
    $("resultClose").onclick = () => closeDialog("resultDialog");
    $("resultUndo").onclick = () => {
      closeDialog("resultDialog");
      this.undo();
    };
  }

  private openNewGameDialog(cancellable: boolean): void {
    const form = $<HTMLFormElement>("newGameForm");
    (form.querySelector(`input[name=level][value=${this.settings.level}]`) as HTMLInputElement).checked = true;
    (form.querySelector(`input[name=color][value=${this.settings.colorChoice}]`) as HTMLInputElement).checked = true;
    $("newGameCancel").hidden = !cancellable;
    showDialog("newGameDialog");
    $("newGameStart").focus();
  }

  private confirm(text: string): Promise<boolean> {
    return new Promise((resolve) => {
      $("confirmText").textContent = text;
      const done = (answer: boolean): void => {
        closeDialog("confirmDialog");
        resolve(answer);
      };
      $("confirmYes").onclick = () => done(true);
      $("confirmNo").onclick = () => done(false);
      $<HTMLDialogElement>("confirmDialog").oncancel = () => resolve(false);
      showDialog("confirmDialog");
      $("confirmNo").focus();
    });
  }

  private flip(): void {
    this.flipped = !this.flipped;
    this.save();
    this.render();
  }

  private toggleSound(): void {
    this.settings.sound = !this.settings.sound;
    saveSettings(this.settings);
    this.render();
  }

  private applyAppearance(): void {
    const root = document.documentElement;
    if (this.settings.theme === "auto") delete root.dataset.theme;
    else root.dataset.theme = this.settings.theme;
    root.dataset.board = this.settings.boardTheme;
  }

  // ---------------------------------------------------------------- voice

  private bindVoice(): void {
    const v = this.voice;
    v.engine = this.settings.voiceEngine;
    v.model = this.settings.voiceModel;
    v.mode = this.settings.voiceMode;
    $("btnVoice").onclick = () => this.toggleVoice();

    const talk = $("voiceTalk");
    talk.addEventListener("pointerdown", (e) => {
      if (v.mode !== "push") return;
      e.preventDefault();
      talk.setPointerCapture(e.pointerId);
      talk.classList.add("active");
      v.pushStart();
    });
    const release = (): void => {
      if (!talk.classList.contains("active")) return;
      talk.classList.remove("active");
      void v.pushEnd();
    };
    talk.addEventListener("pointerup", release);
    talk.addEventListener("pointercancel", release);
    talk.addEventListener("click", () => {
      // hands-free: the button pauses / resumes listening
      if (v.mode === "handsfree") this.toggleVoice();
    });

    for (const radio of document.querySelectorAll<HTMLInputElement>("input[name=voiceMode]")) {
      radio.checked = radio.value === this.settings.voiceMode;
      radio.onchange = () => {
        this.settings.voiceMode = radio.value as Settings["voiceMode"];
        saveSettings(this.settings);
        v.setMode(this.settings.voiceMode);
        this.renderVoicePanel();
      };
    }
    const engine = $<HTMLSelectElement>("voiceEngine");
    const model = $<HTMLSelectElement>("voiceModel");
    engine.value = this.settings.voiceEngine;
    model.value = this.settings.voiceModel;
    const restart = (): void => {
      this.settings.voiceEngine = engine.value as Settings["voiceEngine"];
      this.settings.voiceModel = model.value as Settings["voiceModel"];
      saveSettings(this.settings);
      v.engine = this.settings.voiceEngine;
      v.model = this.settings.voiceModel;
      this.renderVoicePanel();
      if (v.on) void v.enable();
    };
    engine.onchange = restart;
    model.onchange = restart;
    const speak = $<HTMLInputElement>("speakMoves");
    const confirmBox = $<HTMLInputElement>("voiceConfirm");
    speak.checked = this.settings.speakMoves;
    confirmBox.checked = this.settings.voiceConfirm;
    speak.onchange = () => {
      this.settings.speakMoves = speak.checked;
      saveSettings(this.settings);
    };
    confirmBox.onchange = () => {
      this.settings.voiceConfirm = confirmBox.checked;
      saveSettings(this.settings);
    };
    $("voiceConfirmYes").onclick = () => this.confirmVoiceMove(true);
    $("voiceConfirmNo").onclick = () => this.confirmVoiceMove(false);

    // Lets the browser test "speak" without a microphone: ?voicetest in the URL.
    if (new URLSearchParams(location.search).has("voicetest")) {
      (window as unknown as { knightshift: unknown }).knightshift = { hear: (...alternatives: string[]) => this.onVoice(alternatives) };
    }
    this.renderVoicePanel();
  }

  private toggleVoice(): void {
    if (this.voice.on) this.voice.disable();
    else {
      $("voicePanel").hidden = false;
      void this.voice.enable();
    }
    this.renderVoicePanel();
  }

  private pushToTalkActive(): boolean {
    return this.voice.on && this.voice.mode === "push";
  }

  private onVoice(alternatives: string[]): void {
    const said = alternatives[0]?.trim() ?? "";
    if (!said) return;
    const intent = interpret(alternatives, this.game.pos, this.game.legal(), this.input.selected);

    // a question is open: "yes" / "no" answer it
    if ($<HTMLDialogElement>("confirmDialog").open) {
      if (intent.kind === "command" && (intent.command === "yes" || intent.command === "no")) {
        this.showHeard(said, intent.command === "yes" ? "Yes" : "No", true);
        $(intent.command === "yes" ? "confirmYes" : "confirmNo").click();
      }
      return;
    }
    if (this.pendingVoiceMove !== null && intent.kind === "command" && ["yes", "no", "cancel"].includes(intent.command)) {
      this.showHeard(said, intent.command === "yes" ? "Yes" : "Cancelled", intent.command === "yes");
      this.confirmVoiceMove(intent.command === "yes");
      return;
    }

    switch (intent.kind) {
      case "command":
        this.showHeard(said, COMMAND_LABELS[intent.command], true);
        this.runVoiceCommand(intent.command);
        return;
      case "move": {
        if (!this.humanToMove()) {
          this.showHeard(said, this.outcome ? "the game is over" : "wait for the AI's move", false);
          return;
        }
        const san = toSan(this.game.pos, intent.move, this.game.legal());
        if (this.settings.voiceConfirm) {
          this.pendingVoiceMove = intent.move;
          this.showHeard(said, `${san}?`, true);
          $("voiceConfirmText").textContent = `Play ${san}? Say "yes" or "no".`;
          $("voiceConfirmBox").hidden = false;
          this.hint = { from: moveFrom(intent.move), to: moveTo(intent.move) };
          this.render();
          return;
        }
        this.showHeard(said, san, true);
        this.handle({ kind: "move", move: intent.move });
        return;
      }
      case "square": {
        const result = this.input.square(intent.square);
        this.showHeard(said, result.kind === "move" ? toSan(this.game.pos, result.move, this.game.legal()) : squareName(intent.square), result.kind === "move");
        this.handle(result);
        return;
      }
      case "ambiguous":
        this.showHeard(said, "which one?", false);
        this.handle(intent);
        return;
      case "illegal":
        this.showHeard(said, intent.message, false);
        this.handle(this.humanToMove() ? intent : { kind: "not-your-turn" });
        return;
      case "unknown":
        this.showHeard(said, "not a move I know. Try \"knight to f3\"", false);
    }
  }

  private runVoiceCommand(command: VoiceCommand): void {
    if (command === "undo") this.undo();
    else if (command === "hint") void this.askHint();
    else if (command === "flip") this.flip();
    else if (command === "new-game") this.openNewGameDialog(true);
    else if (command === "resign") void this.resign();
    else if (command === "cancel" || command === "no") {
      this.input.clear();
      this.pendingVoiceMove = null;
      $("voiceConfirmBox").hidden = true;
      this.render();
    }
  }

  private confirmVoiceMove(play: boolean): void {
    const move = this.pendingVoiceMove;
    this.pendingVoiceMove = null;
    $("voiceConfirmBox").hidden = true;
    this.hint = null;
    if (play && move !== null && this.humanToMove() && this.game.legal().includes(move)) this.handle({ kind: "move", move });
    else this.render();
  }

  private showHeard(said: string, result: string, ok: boolean): void {
    const el = $("voiceHeard");
    el.hidden = false;
    el.className = `heard ${ok ? "ok" : "bad"}`;
    el.replaceChildren();
    const q = document.createElement("q");
    q.textContent = said;
    const b = document.createElement("b");
    b.textContent = result;
    el.append("🎤 Heard ", q, ok ? " → " : ": ", b, ok ? " ✓" : "");
    if (this.lastVoiceMs) {
      const t = document.createElement("small");
      t.textContent = ` · ${(this.lastVoiceMs / 1000).toFixed(1)} s`;
      el.append(t);
    }
    this.announce(`Heard ${said}. ${result}`);
  }

  /** Read text aloud; the microphone ignores what it hears meanwhile. */
  private speak(text: string): void {
    if (!("speechSynthesis" in window)) return;
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "en-US";
    u.rate = 1.05;
    this.voice.muted = true;
    u.onend = u.onerror = () => window.setTimeout(() => (this.voice.muted = false), 300);
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
    window.setTimeout(() => (this.voice.muted = false), 6000); // safety net
  }

  private renderVoiceState(state: VoiceState, detail?: string): void {
    const cpu = this.voice.engine === "whisper" && this.voice.device === "wasm";
    const engineNote = this.voice.engine === "whisper" ? `Whisper ${this.voice.model} · ${cpu ? "CPU" : "GPU"}` : "browser speech";
    const text: Record<VoiceState, string> = {
      off: "Voice is off",
      loading: "Loading…",
      // without GPU access Whisper takes several seconds per move; the built-in recognizer is instant
      idle: cpu ? `Ready · ${engineNote} (slow here: try "Browser built-in" in settings)` : `Ready · ${engineNote}`,
      listening: this.voice.mode === "handsfree" ? `Listening · ${engineNote}` : "Listening… release to finish",
      transcribing: "Understanding…",
      error: "Voice unavailable",
    };
    $("voiceState").textContent = detail ?? text[state];
    $("voiceState").title = detail ?? text[state];
    $("voiceDot").className = `voice-dot ${state}`;
    if (this.voice.engine !== this.settings.voiceEngine) $<HTMLSelectElement>("voiceEngine").value = this.voice.engine;
    this.renderVoicePanel();
  }

  private renderVoicePanel(): void {
    const on = this.voice.on;
    const btn = $("btnVoice");
    btn.setAttribute("aria-pressed", String(on));
    btn.title = on ? "Turn voice moves off (V)" : "Turn voice moves on (V)";
    $("voicePanel").hidden = !on;
    const push = this.voice.mode === "push";
    $("voiceTalkLabel").textContent = !on ? "Voice off" : push ? "Hold to talk" : "Stop listening";
    $<HTMLButtonElement>("voiceTalk").disabled = !on || this.voice.state === "loading";
    $("voiceModel").closest("label")!.hidden = this.settings.voiceEngine !== "whisper";
  }

  // ---------------------------------------------------------------- rendering

  private buildBoard(): void {
    for (let i = 0; i < 64; i++) {
      const el = document.createElement("div");
      el.setAttribute("role", "gridcell");
      this.board.appendChild(el);
    }
  }

  /** 0x88 square shown at visual index i (0 = top-left). */
  private squareAtIndex(i: number): number {
    const row = Math.floor(i / 8);
    const col = i % 8;
    return this.flipped ? square(7 - col, row) : square(col, 7 - row);
  }

  private squareAt(x: number, y: number): number {
    const rect = this.board.getBoundingClientRect();
    if (x < rect.left || y < rect.top || x >= rect.right || y >= rect.bottom) return -1;
    const col = Math.floor(((x - rect.left) / rect.width) * 8);
    const row = Math.floor(((y - rect.top) / rect.height) * 8);
    return this.squareAtIndex(row * 8 + col);
  }

  private render(animate?: number): void {
    const pos = this.game.pos;
    const selected = this.input.selected;
    const targets = selected !== null ? this.input.targetsOf(selected) : [];
    const kingInCheck = this.game.inCheck() ? pos.kings[pos.side >> 3] : -1;
    const children = this.board.children;
    this.board.classList.toggle("no-coords", !this.settings.coordinates);

    for (let i = 0; i < 64; i++) {
      const sq = this.squareAtIndex(i);
      const el = children[i] as HTMLDivElement;
      this.squares[sq] = el;
      const dark = (fileOf(sq) + rankOf(sq)) % 2 === 0;
      const p = pos.board[sq];
      const cls = ["sq"];
      if (dark) cls.push("dark");
      if (this.lastMove !== null && (moveFrom(this.lastMove) === sq || moveTo(this.lastMove) === sq)) cls.push("last");
      if (sq === selected) cls.push("selected");
      if (this.hint && (this.hint.from === sq || this.hint.to === sq)) cls.push("hint");
      if (sq === kingInCheck) cls.push("check");
      if (targets.includes(sq)) cls.push("target", p ? "capture" : "");
      if (sq === this.cursor) cls.push("cursor");
      el.className = cls.filter(Boolean).join(" ");
      el.dataset.square = squareName(sq);
      el.setAttribute("aria-label", `${squareName(sq)}${p ? ` ${pieceColor(p) === WHITE ? "white" : "black"} ${PIECE_NAMES[pieceType(p)]}` : ""}`);

      el.replaceChildren();
      const row = Math.floor(i / 8);
      const col = i % 8;
      if (row === 7) el.appendChild(coord("file", "abcdefgh"[fileOf(sq)]));
      if (col === 0) el.appendChild(coord("rank", String(rankOf(sq) + 1)));
      if (p) {
        const piece = document.createElement("div");
        piece.className = "piece";
        piece.style.backgroundImage = pieceImage(pieceType(p), pieceColor(p));
        el.appendChild(piece);
      }
    }
    if (animate !== undefined) this.animateMove(animate);

    this.renderArrows();
    this.renderPlayers();
    this.renderMoves();
    this.renderStatus();
    $("thinking").hidden = !this.thinking;
    $("btnSound").textContent = this.settings.sound ? "🔊" : "🔇";
    $<HTMLButtonElement>("btnUndo").disabled = this.game.moves.length === 0;
    $<HTMLButtonElement>("btnHint").disabled = !this.humanToMove();
    $<HTMLButtonElement>("btnResign").disabled = !!this.outcome || this.game.moves.length === 0;
    $("levelBadge").textContent = `${LEVEL_INFO[this.level].label} · you are ${this.human}`;
    const list = $("legalList");
    list.replaceChildren();
    if (this.humanToMove()) {
      const legal = this.game.legal();
      for (const m of legal) {
        const o = document.createElement("option");
        o.value = toSan(pos, m, legal);
        list.appendChild(o);
      }
    }
  }

  private animateMove(move: number): void {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const fromEl = this.squares[moveFrom(move)];
    const toEl = this.squares[moveTo(move)];
    const piece = toEl?.querySelector<HTMLDivElement>(".piece");
    if (!fromEl || !piece) return;
    const a = fromEl.getBoundingClientRect();
    const b = toEl.getBoundingClientRect();
    piece.style.transition = "none";
    piece.style.transform = `translate(${a.left - b.left}px, ${a.top - b.top}px)`;
    piece.style.zIndex = "4";
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        piece.style.transition = "transform 180ms ease-out";
        piece.style.transform = "";
        piece.addEventListener("transitionend", () => (piece.style.zIndex = ""), { once: true });
      });
    });
  }

  private renderArrows(): void {
    const layer = $("arrowLayer");
    layer.replaceChildren();
    if (!this.hint) return;
    const center = (sq: number): [number, number] => {
      const col = this.flipped ? 7 - fileOf(sq) : fileOf(sq);
      const row = this.flipped ? rankOf(sq) : 7 - rankOf(sq);
      return [col + 0.5, row + 0.5];
    };
    const [x1, y1] = center(this.hint.from);
    const [x2, y2] = center(this.hint.to);
    const len = Math.hypot(x2 - x1, y2 - y1);
    const shorten = 0.32 / len;
    const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
    line.setAttribute("x1", String(x1));
    line.setAttribute("y1", String(y1));
    line.setAttribute("x2", String(x2 - (x2 - x1) * shorten));
    line.setAttribute("y2", String(y2 - (y2 - y1) * shorten));
    line.setAttribute("marker-end", "url(#head)");
    layer.appendChild(line);
  }

  private renderPlayers(): void {
    const caps = this.game.captured();
    const balance = materialBalance(this.game.pos); // + = white ahead
    const bottomColor: Color = this.flipped ? "black" : "white";
    const topColor: Color = bottomColor === "white" ? "black" : "white";
    const card = (el: HTMLElement, color: Color): void => {
      const isHuman = color === this.human;
      const taken = color === "white" ? caps.white : caps.black;
      const takenColor = color === "white" ? BLACK : WHITE;
      const adv = color === "white" ? balance : -balance;
      el.replaceChildren();
      const avatar = document.createElement("div");
      avatar.className = "avatar";
      avatar.textContent = isHuman ? "🙂" : "🤖";
      const who = document.createElement("div");
      who.innerHTML = `<div class="name"></div><div class="sub"></div>`;
      (who.firstElementChild as HTMLElement).textContent = isHuman ? "You" : `AI · ${LEVEL_INFO[this.level].label}`;
      (who.lastElementChild as HTMLElement).textContent = `${capitalize(color)}${this.game.turn === color && !this.outcome ? " · to move" : ""}`;
      const capsEl = document.createElement("div");
      capsEl.className = "caps";
      capsEl.setAttribute("aria-label", `captured: ${taken.map((t) => PIECE_NAMES[t]).join(", ") || "nothing"}`);
      for (const t of [...taken].sort((x, y) => x - y)) {
        if (t === KING) continue;
        const i = document.createElement("i");
        i.style.backgroundImage = pieceImage(t, takenColor);
        capsEl.appendChild(i);
      }
      if (adv > 0) {
        const b = document.createElement("b");
        b.textContent = `+${Math.round(adv / 100)}`;
        capsEl.appendChild(b);
      }
      el.append(avatar, who, capsEl);
      el.classList.toggle("active", this.game.turn === color && !this.outcome);
    };
    card($("playerTop"), topColor);
    card($("playerBottom"), bottomColor);
  }

  private renderMoves(): void {
    const list = $("moveList");
    list.replaceChildren();
    const sans = this.game.sans;
    const startsWithBlack = this.game.startFen.split(" ")[1] === "b";
    if (!sans.length) {
      const li = document.createElement("li");
      li.className = "empty";
      li.textContent = "No moves yet.";
      list.appendChild(li);
      return;
    }
    const cells: (string | null)[] = startsWithBlack ? [null, ...sans] : [...sans];
    for (let i = 0; i < cells.length; i += 2) {
      const num = document.createElement("li");
      num.className = "num";
      num.textContent = `${i / 2 + 1}.`;
      list.appendChild(num);
      for (let k = 0; k < 2; k++) {
        const li = document.createElement("li");
        li.className = "mv";
        const san = cells[i + k];
        li.textContent = san ?? (k === 0 ? "…" : "");
        if (san && i + k === cells.length - 1) li.classList.add("current");
        list.appendChild(li);
      }
    }
    list.scrollTop = list.scrollHeight;
  }

  private statusNote = "";

  private setStatusNote(text: string): void {
    this.statusNote = text;
    this.renderStatus();
    window.setTimeout(() => {
      if (this.statusNote === text) {
        this.statusNote = "";
        this.renderStatus();
      }
    }, 3500);
  }

  private renderStatus(): void {
    const el = $("status");
    el.className = "status";
    if (this.outcome) {
      const won = this.outcome.winner === this.human;
      const draw = this.outcome.winner === null;
      el.textContent = `${draw ? "🤝 Draw" : won ? "🏆 You win" : "🤖 AI wins"} by ${this.outcome.reason} (${this.outcome.result})`;
      el.classList.add(draw ? "status" : won ? "win" : "loss");
    } else if (this.thinking) {
      el.textContent = "🤖 AI is thinking…";
    } else if (this.statusNote) {
      el.textContent = this.statusNote;
    } else {
      el.textContent = this.game.inCheck() ? "⚠️ Check! Your move" : "Your move";
    }
  }

  private setInputMessage(text: string, error = false): void {
    const el = $("inputMsg");
    el.className = `input-msg${error ? " error" : ""}`;
    el.textContent = text;
  }

  private announce(text: string): void {
    $("live").textContent = text;
  }
}

function coord(kind: "file" | "rank", text: string): HTMLSpanElement {
  const s = document.createElement("span");
  s.className = `coord ${kind}`;
  s.textContent = text;
  return s;
}

function showDialog(id: string): void {
  const d = $<HTMLDialogElement>(id);
  if (!d.open) d.showModal();
}

function closeDialog(id: string): void {
  const d = $<HTMLDialogElement>(id);
  if (d.open) d.close();
}

const capitalize = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
