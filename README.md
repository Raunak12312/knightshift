# ♞ KnightShift

**Play chess against an AI in your browser**, at Beginner, Intermediate or Advanced level, with
the mouse, touch, the keyboard, typed moves or **your voice** ("knight to f3"), and switch between
them at any time. The chess rules and the AI are written from scratch in TypeScript; speech is
recognized by **OpenAI's Whisper running inside your browser**, so your voice never leaves your device.

**▶️ Play now: https://raunak12312.github.io/knightshift/** (no install, works on phones)

![CI](https://github.com/Raunak12312/knightshift/actions/workflows/ci.yml/badge.svg)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6)
![License: MIT](https://img.shields.io/badge/license-MIT-green)

![KnightShift game with a hint arrow](docs/screenshot-game.png)

## Features

- **Three AI levels**: Beginner (looks one move ahead, makes human-like mistakes), Intermediate
  (thinks a few moves ahead), Advanced (deep search with a time budget).
- **Play your way**: drag & drop or click-click with the mouse, tap on a phone, arrow keys + Enter,
  or type a move (`e4`, `Nf3`, `exd5`, `O-O`, `e7e8q`). All methods share one move pipeline, so
  they can be mixed, even within a move (click a knight, then type `f3`).
- **🎤 Voice moves**: say *"knight to f3"*, *"e4"*, *"bishop takes c6"*, *"castle kingside"*, or
  commands like *"undo"*, *"hint"*, *"flip the board"*, *"resign"*. Push-to-talk (hold <kbd>Space</kbd>
  or the button) or hands-free. Copes with mishearings ("night", "rock", "D for", "9-2-F-3"),
  only ever plays legal moves, and asks *"which one?"* when two pieces fit. Optional "ask before
  playing" mode and read-aloud of the AI's moves.
- **Full chess rules**: castling, en passant, promotion (with a piece picker), check, checkmate,
  stalemate, the fifty-move rule, threefold repetition and insufficient material.
- **Helpers**: legal-move dots, last-move and check highlights, **hint** (the engine's suggestion
  drawn as an arrow), **undo** (takes back your move and the AI's reply), flip board, resign.
- **Game info**: move list in standard notation, captured pieces and material balance.
- **Choose your colour**: White, Black or random; the board turns automatically.
- **Auto-save**: close the tab and your game is still there when you come back.
- **Polish**: animated moves, synthesized sound effects, 5 board themes, dark/light mode, phone
  layout, original piece artwork, screen-reader announcements.

| Voice | New game | Phone |
|---|---|---|
| ![Voice panel: heard "9-2-F-3", played Nf3](docs/screenshot-voice.png) | ![New game dialog](docs/screenshot-new-game.png) | <img src="docs/screenshot-phone.png" alt="Phone layout" width="200"> |

## How to play

1. Open **https://raunak12312.github.io/knightshift/**
2. Pick a level and your colour, press **Start game**.
3. Move pieces by dragging or clicking, with the arrow keys + <kbd>Enter</kbd>, or type a move and press <kbd>Enter</kbd>.
4. **Voice:** press 🎤 (or <kbd>V</kbd>), allow the microphone, then hold <kbd>Space</kbd> (or the
   *Hold to talk* button) and say your move. The first time, the speech model downloads once
   (~65 MB including the runtime); after that it loads from the browser cache.

Shortcuts: <kbd>/</kbd> type a move · <kbd>U</kbd> undo · <kbd>H</kbd> hint · <kbd>F</kbd> flip · <kbd>N</kbd> new game · <kbd>M</kbd> sound · <kbd>V</kbd> voice · hold <kbd>Space</kbd> to talk.

**Voice privacy:** with Whisper (the default), audio is processed on your device and never
uploaded. The optional "Browser built-in" recognizer is faster on devices without GPU access,
but your browser sends the audio to its vendor's speech service. The microphone only works on
`https://` pages (GitHub Pages is https) or `localhost`.

## Architecture

```
 🖱️ mouse / touch ─┐
 ⌨️ keyboard       ├─► MoveInput (one pipeline) ─► Game (rules, history, results) ─► board UI
 ✍️ typed moves    ─┤                                   │
 🎤 voice ─────────┘                                    │ start position + moves
   │                                                    ▼
   │                              Web Worker: AI engine (search + evaluation) ─► best move
   ▼
 mic → 16 kHz audio → Web Worker: Whisper (Transformers.js + ONNX Runtime, WebGPU/WASM)
     → "night to F3" → phrase matcher (only legal moves) → Nf3
```

| Layer | File | What it does |
|---|---|---|
| Rules | `src/chess/position.ts` | 0x88 board, legal move generation, make/unmake, attacks, FEN, Zobrist hashing |
| Notation | `src/chess/notation.ts` | Writes SAN (`Nbd7`, `exd6`, `e8=Q+`) and understands typed moves, incl. ambiguity |
| Game | `src/chess/game.ts` | History, undo, checkmate/stalemate and all draw rules, captured pieces |
| Engine | `src/engine/search.ts` | Negamax + alpha-beta, iterative deepening, quiescence, transposition table, null-move pruning, late-move reductions, killer/history ordering, time limit |
| Evaluation | `src/engine/evaluate.ts` | Material, piece-square tables blended middlegame→endgame, bishop pair, pawn structure, rooks on open files |
| Levels | `src/engine/levels.ts` | How deep each level searches and how it picks among good moves |
| Worker | `src/engine/worker.ts`, `client.ts` | Runs the engine off the main thread; searches can be cancelled instantly |
| Input | `src/ui/input.ts` | The shared move pipeline for every input method |
| Voice: audio | `src/voice/recorder.ts` | Microphone capture, resampling to 16 kHz, voice-activity detection for hands-free mode |
| Voice: speech-to-text | `src/voice/whisper.worker.ts`, `mel.ts` | Whisper tiny.en in a Web Worker: encoder on the GPU (WebGPU) when available, 8-bit decoder on the CPU; own fast log-mel features (FFT, only the frames that contain audio) |
| Voice: control | `src/voice/controller.ts` | Push-to-talk / hands-free, fallback to the browser's speech recognition |
| Voice: understanding | `src/voice/phrases.ts` | Transcript → move or command: mishearing tables, matching against legal moves, ambiguity |
| UI | `src/ui/app.ts`, `styles.css`, `pieces.ts`, `sound.ts` | Board, dialogs, animations, sounds, themes, auto-save |

## How well it works (measured)

- **Rules verified with perft**: the number of possible move sequences from 5 standard test
  positions (start position to depth 4; "Kiwipete", positions 3, 4 and 5) matches the published
  totals exactly. These counts catch almost any rule bug (castling, en passant, pins, promotions).
- **Engine speed**: about 600,000–1,000,000 positions per second; the Advanced level reaches
  **9–12 half-moves deep** in its 2.5-second budget (measured in Node.js on the author's laptop;
  the engine uses the CPU only, and speed in a browser depends on the device).
- **Tactics**: finds mate-in-one, mate-in-two by sacrifice (`Ra6!!`), takes hanging pieces, avoids
  stalemating a won position (unit tests).
- **Levels really differ**: in engine-vs-engine matches (`npm run match`, 10 games per pairing,
  colours alternating, Advanced limited to 0.25 s per move instead of its in-game 2.5 s):

  | Match | Result |
  |---|---|
  | Intermediate vs Beginner | 10 – 0 |
  | Advanced vs Beginner | 10 – 0 |
  | Advanced vs Intermediate | 10 – 0 |

  Engines aren't humans: the levels' strength against people isn't measured (no rating estimate).
- **Voice, with real audio**: spoken phrases (made with Windows text-to-speech) played into Edge
  as a fake microphone (`npm run voice-test`): *"Knight to F3"* (heard as "9-2-F-3"), *"pawn to
  E4"* (heard as "Pontu E4") and *"castle kingside"* all became the right move. Time from the end
  of speech to the move, on the author's laptop:

  | Where Whisper runs | Per move | First start (model cached) |
  |---|---|---|
  | GPU (WebGPU, integrated Intel graphics) | **0.9 – 1.8 s** | ~10 s |
  | CPU only (no WebGPU) | ~6.3 s | ~17 s |

  Two optimizations got the GPU case there from 8–10 s: computing Whisper's audio features only
  for the frames that contain sound (identical output, checked against Transformers.js to 1e-6)
  and running the encoder on the GPU. Real human voices, accents and noisy rooms aren't measured.

## Develop

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # 58 unit tests: rules, perft, engine, input pipeline, voice phrases, FFT
npm run build      # production build in dist/ (~100 KB; Whisper loads separately, only when voice is used)
npm run e2e        # 34 checks in a real browser (installed Edge or Chrome), screenshots in e2e-screenshots/
npm run match      # let the levels play each other
npm run voice-test -- speech.wav g1f3   # real Whisper test: a WAV file as the microphone (needs internet)
```

CI runs the type check, unit tests, build and the browser test on every push, and deploys to
GitHub Pages on every push to `main`.

## Roadmap

- Faster voice on CPU-only devices (multi-threaded WebAssembly needs cross-origin isolation).
- Evaluation bar, post-game review (blunders and better moves), opening names, chess clocks,
  PGN/FEN export, player statistics.

## License

MIT
