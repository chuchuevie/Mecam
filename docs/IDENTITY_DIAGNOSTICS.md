# IDENTITY_DIAGNOSTICS — reading the Hands tab when something is wrong

| What you see | Likely meaning | What to try / send |
|---|---|---|
| Mode A raw label already wrong and stable for one hand | model-level issue (or convention) | Check the agreement % on the Hands tab; run Calibrate (after the uncalibrated test). Export JSON. |
| Raw label correct but Mode C stays Unknown | evidence not reaching `enter`, or geometry disagrees | Look at `geometry chirality`: if its sign is opposite to the true hand, report it (geoSign or depth issue). Try Config `wGeo = 0` as a diagnostic, record separately. |
| Raw label flickers, Mode C stable | the pipeline is doing its job | — |
| Both hands raw `Right` | a known model-level failure mode | Mode C should show at most one Right and one Unknown/Left, never two Right. If not: export + mark failure. |
| `reason = duplicate-side-conflict` | two tracks claimed one side; weaker set to Unknown | normal transient; if persistent, export. |
| `ambiguous-association(close hands)` | crossing/overlap; identity deliberately dropped to Unknown | should clear within a few frames after separation. |
| `occluded (was Left) - history only` dashed ring | track memory, not an observation; never routes actions | — |
| `switch:sustained-opposite-evidence` in the log | the pipeline changed a confirmed side | always worth a failure mark if it was wrong. |
| `MULTI-PERSON SUSPECTED` | hand sizes very different | only one person in frame, similar distance. |

Mode B shows the unmodified public open-source-hands engine on the same frames, for reference only.
