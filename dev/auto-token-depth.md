# Automatic token depth + one rule for the depth switches (2026-12-06)

Owner approval 2026-12-06 ("uruchom też to co na później"): a token picture made by Fast or Batch gets its depth map
automatically, with a setting to turn it off. Code: `scripts/depth/auto-token.mjs`, pure rule
`depth-settings.mjs autoTokenDepthDecision`, hook at the end of `history.mjs applyTargets`, world setting `autoTokenDepth`.

## Provisional choices (awaiting the owner)

1. **Free engine only.** The world setting is on by default, but it only acts when the actor type's depth engine is the
   browser (free). With Runware or the image model configured nothing runs and nothing is asked (console line only).
   Paid engines never run by themselves.
2. **Which depth settings:** the actor's own type (`resolveTypeKey(actor)`), like the pipeline and the readiness board,
   not the token sub-type key.
3. **When:** sources `fast` (generate dialog / its preview), `pick` (pick window, batch pick) and `batch` (a batch result
   applied by itself). Not `pipeline` (its token is a crop with the cropped portrait map), `background`, `undo`, `restore`.
4. **A picture applied to the portrait AND the token** ("both"): skipped; the token shows the portrait, and the portrait's
   depth is the pipeline's job.
5. **No download:** `noDownload: true`; a browser without the model gets one warning per page load ("add depth by hand once").
   The engine is passed as `"browser"` again, so this path can never make a paid call.
6. **Quiet success:** no toast per token (a batch can apply many); a console line. Failures warn.
7. **Picture:** the map is made for the unframed picture (the token parallax reads that picture's map when Tokenizer framed it).
8. Known overlap: the readiness board's Parallax column may plan the same token map after its Token column ran; the
   second run then saves another version of the map (no cost, free engine). Not guarded yet.

## Item 2: where the depth switches disagreed, and what is now the rule

| What | Before | Now |
| --- | --- | --- |
| "Depth on" for a type | Depth tab `depth.enabled` (default off) gated the readiness board, the scene map's auto depth and the portrait menu (non-actors); the Pipeline tab's Depth step (`pipeline.depth`, default on) made maps for actors regardless | one rule `depthOnFor(cfg, {actor})`: Depth tab on, or (actor types) the Pipeline tab's Depth step on. Used by the readiness board, scene map auto depth, portrait menu, automatic token depth |
| Readiness board price | only the image-model engine was paid; Runware was planned as a free browser map ($0) | shared `depth/price.mjs depthPriceInfo` (also the pipeline's price): Runware paid at its documented price |
| Pipeline paid alternative of a failed free depth step | offered the image model even without its provider's key | only with that key |
| Name of the manual action | portrait menu "Generuj głębię" / "Generate depth" vs window and button "Dodaj głębię" / "Add depth" | "Dodaj głębię" / "Add depth" everywhere |
| Dead code | `entry.mjs depthButtonFor` (the old header button, replaced by the portrait menu) still carried the old rule | removed |

Not changed (deliberate): the portrait menu still offers "Dodaj głębię" on every actor portrait even with both switches
off (a click is the consent, as before). The scene map's automatic depth with a paid engine still ASKS the price (it never
pays silently); only the token path skips paid engines without asking.
