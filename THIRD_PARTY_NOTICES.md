# Third-party notices

Mecam's own code is MIT (see `LICENSE`). The images and sounds in `public/packs/default` are fan-made material by others and are not covered; see `SOURCES.txt` there. It ships with:

- **MediaPipe** (Google LLC), Apache License 2.0 (`licenses/APACHE-2.0.txt`). Source: https://github.com/google-ai-edge/mediapipe
  - `@mediapipe/tasks-vision` 1.1.0 (npm; its WASM is copied to `public/wasm/` at build time), unmodified
  - `public/models/hand_landmarker.task`, unmodified, sha256 `fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1`
  - `public/models/face_landmarker.task`, unmodified, sha256 `64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff`
- **open-source-hands / hand-gesture-kit**, (c) 2026 abouchedidxcode, MIT: `src/vendor/open-source-hands/` (unmodified, commit dd79fb7), used only for a diagnostic mode. License text: `licenses/MIT-open-source-hands.txt`.
- **Nunito** font (latin, 800) via `@fontsource/nunito` 5.3.1, SIL Open Font License 1.1 (`licenses/OFL-1.1-Nunito.txt`).
- **1€ Filter** algorithm: Casiez, Roussel, Vogel, CHI 2012 (own implementation in `src/core/oneEuro.ts`).

`@mediapipe/tasks-vision` contains a usage-statistics call to `odml.pa.googleapis.com`. Mecam's Content-Security-Policy
(`connect-src 'self'`) makes the browser refuse it.
