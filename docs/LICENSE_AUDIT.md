# LICENSE_AUDIT

## Code and runtime shipped in this repository / build

| Item | Source | License | Status |
|---|---|---|---|
| Mecam source (`src/core`, `src/app`, `src/qa`, `src/diag`, tests, scripts) | written for this project | **No license chosen** (private; owner decides before any release) | — |
| `src/vendor/open-source-hands/*.ts` (8 files, unmodified) | abouchedidxcode/open-source-hands @ dd79fb7 | MIT, notice kept in `src/vendor/open-source-hands/LICENSE` | OK; diagnostic Mode B only |
| `@mediapipe/tasks-vision` 1.1.0 (npm) and its WASM copied to `public/wasm/` at build | Google | Apache-2.0 (`licenses/APACHE-2.0.txt`) | OK; redistributed unmodified |
| `public/models/hand_landmarker.task` | Google MediaPipe model, byte-identical to the official float16 v1 release (sha256 fbc2a300…cde1) | Apache-2.0 per MediaPipe; see Google's model card for intended use/limitations | OK; unmodified |
| `public/models/face_landmarker.task` (v0.8) | Google MediaPipe FaceLandmarker float16 v1 (sha256 64184e22…e0bc9ff, 3,758,596 bytes; zip of face_detector / face_landmarks_detector / face_blendshapes tflite). Obtained via the npm package ptmaker-vision-models@1.1.0, which states it republishes the official models unmodified; its hand_landmarker.task is byte-identical to ours, which supports that claim | Apache-2.0 per MediaPipe | OK; unmodified; used only for on-device blendshapes (open-mouth laugh) |
| Dev tooling: vite, vitest, typescript, tsx, @types/node | npm | MIT / Apache-2.0 | dev only, not shipped |

## Content / assets

- **No Meme, IP or third-party media is bundled.** All sounds are original synthesized test tones (`src/app/audio.ts`); visuals are coloured placeholder blocks labelled "PLACEHOLDER".
- `naiwa-universe` has no license file → all rights reserved by default; nothing copied. Its README says it is a non-commercial fan prototype claiming no image rights; that does not grant reuse rights. Naiwa/奶龙-derived imagery and audio need a separate rights decision before P2+ assets (handoff §11).
- Repos without a license (GestureLab, gesturesynth, Aura, FacePulse, naiwa-universe) were only read, never copied.
- Google's `hand_model.png` (Apache-2.0 repo) was used only as a local test input, not shipped.

## Network / privacy

- Model and WASM are served from the same origin (no CDN).
- **Finding:** `@mediapipe/tasks-vision` 1.1.0 contains a usage-statistics logger (minified class in `vision_bundle.mjs`) that POSTs protobuf batches to `https://odml.pa.googleapis.com/v1/log` every 60 s and on `close()` (task type, running mode, performance counters; no image data was seen in the code path, but this was not exhaustively audited). The first e2e run of this build observed a request to `odml.pa.googleapis.com`.
- **Mitigation:** both pages set `Content-Security-Policy: connect-src 'self' blob: data:`, so the browser refuses any non-same-origin connection. After the change the e2e check "all network requests same-origin" passes (`['127.0.0.1:5174']` only). The upstream kit (and therefore any build using it with this runtime unchanged) would send these beacons unless it blocks them too.
- Camera frames never leave the browser. Exports contain landmarks and decisions only, saved only when the user clicks Export.

## User packs (P2)

"My pack" media are files the user picks on their own computer. They are stored only in the browser's IndexedDB (`mecam-claude`), never uploaded, never committed, and excluded from any build. The pack manifest records a rights status (original / licensed / unverified personal use). Only original or authorized content may be bundled for a public release; Naiwa or other third-party IP is not bundled here.
