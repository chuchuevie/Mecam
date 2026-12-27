# Vendored reference baseline: open-source-hands (hand-gesture-kit)

- Source: https://github.com/abouchedidxcode/open-source-hands
- Commit: dd79fb7b3a9d2e9868e433611e6b8737dfca3936 (main, 2026-11-02)
- Files: src/kit/{engine,features,poses,motions,oneEuro,types,mediapipe,tracker}.ts, copied **unmodified**.
- License: MIT (see LICENSE in this folder, copyright (c) 2026 abouchedidxcode).

Purpose in Mecam (Claude version): **diagnostic Mode B only**. The Gesture Lab feeds the exact same raw
MediaPipe detections into this unmodified upstream engine (via its own `fromMediaPipe()`), so its
hand labels can be compared side by side with raw MediaPipe (Mode A) and the Mecam pipeline (Mode C).
No Mecam action, routing or identity decision depends on this code.
