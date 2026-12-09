import { OPENAI_RATES, GEMINI_REF_TOKENS, getModel, fitGeminiSize, fitOpenAIQuality, geminiThoughtTokens, openaiSizeFor, openaiOutputTokens, openrouterEstimate } from "../providers/models.mjs";

// Stawki batch (USD / token) i koszt z usage. Port z roleplay workshopBatch/cost.ts.
// OpenAI batch = sync ÷ 2: text-in $2.50, image-in $4, image-out $15 za 1M tok.
// Stawki w OPENAI_RATES (providers/models.mjs).
export const OPENAI_BATCH_TEXT_IN = OPENAI_RATES.batch.textIn / 1e6;
export const OPENAI_BATCH_IMAGE_IN = OPENAI_RATES.batch.imageIn / 1e6;
export const OPENAI_BATCH_OUT = OPENAI_RATES.batch.imageOut / 1e6;

// Stawki batch Gemini (USD / token) wg modelu (oficjalny cennik 2026-10; tier z models.mjs).
const GEMINI_BATCH = {
  nb21: { in: 0.75 / 1e6, outImage: 15 / 1e6, outText: 3.75 / 1e6 },
  nb3: { in: 0.75 / 1e6, outImage: 15 / 1e6, outText: 3.75 / 1e6 }, // Nano Banana 3 (cennik 2026-12-08): te same stawki co 2.1
  nano: { in: 0.125 / 1e6, outImage: 15 / 1e6, outText: 0.75 / 1e6 },
  flash: { in: 0.25 / 1e6, outImage: 30 / 1e6, outText: 1.5 / 1e6 },
  pro: { in: 1.0 / 1e6, outImage: 60 / 1e6, outText: 6.0 / 1e6 },
};

export function geminiTierOf(model = "") {
  const m = String(model).toLowerCase();
  if (m.includes("nano-banana-3")) return "nb3";
  if (m.includes("nano-banana-2.1")) return "nb21";
  if (m.includes("pro")) return "pro";
  if (m.includes("lite")) return "nano";
  if (m.includes("flash")) return "flash";
  return "pro"; // nieznany model Gemini: ostrożnie jak najdroższy tier
}

const num = (...v) => { for (const x of v) { const n = Number(x); if (Number.isFinite(n) && n > 0) return n; } return 0; };

/**
 * Koszt jednej odpowiedzi Gemini z usageMetadata (stawki batch). Brak rozbicia → całość jak obraz.
 * Tokeny „thinking" (thoughtsTokenCount) rozliczane są jak wyjście tekstowe; działa też dla wiersza
 * bez obrazu (odmowa/sam tekst), bo tokeny i tak zostały naliczone. Nazwy pól Interactions API ZWERYFIKOWANE prawdziwymi
 * wywołaniami NB3 (pilot 2026-12-09: total_input_tokens, total_output_tokens, output_tokens_by_modality [{modality:"image",
 * tokens}], total_thought_tokens; koszt z nich = rachunek co do grosza, dev/test-depth-nb3-perception.mjs); input_tokens /
 * output_tokens / thought_tokens zostają jako zapas.
 */
export function geminiBatchCost(u, model) {
  const r = GEMINI_BATCH[geminiTierOf(model)];
  const inTok = num(u?.promptTokenCount, u?.prompt_token_count, u?.total_input_tokens, u?.input_tokens);
  const outTok = num(u?.candidatesTokenCount, u?.candidates_token_count, u?.total_output_tokens, u?.output_tokens);
  const thoughts = num(u?.thoughtsTokenCount, u?.thoughts_token_count, u?.total_thought_tokens, u?.thought_tokens);
  // generateContent: candidatesTokensDetails [{modality:"IMAGE", tokenCount}]; Interactions: output_tokens_by_modality
  // [{modality:"image", tokens}] (schemat OpenAPI Interactions, Usage.ModalityTokens)
  const details = u?.candidatesTokensDetails ?? u?.candidates_tokens_details ?? u?.output_tokens_by_modality ?? [];
  const outImg = Array.isArray(details)
    ? details.filter((d) => String(d?.modality ?? "").toUpperCase() === "IMAGE")
      .reduce((s, d) => s + (Number(d?.tokenCount ?? d?.token_count ?? d?.tokens) || 0), 0)
    : 0;
  const img = outImg || outTok;
  const text = Math.max(0, outTok - img);
  return inTok * r.in + img * r.outImage + (text + thoughts) * r.outText;
}

/** Koszt odpowiedzi Gemini SYNC z usage: stawki standard = 2× batch (zgodne z cennikiem). */
export const geminiSyncCost = (u, model) => geminiBatchCost(u, model) * 2;

/** Koszt jednej odpowiedzi OpenAI batch z usage (rozbicie text/image gdy jest). */
export function openaiBatchCost(u) {
  const inTok = Number(u?.input_tokens) || 0;
  const outTok = Number(u?.output_tokens) || 0;
  const det = u?.input_tokens_details;
  const img = Number(det?.image_tokens);
  const txt = Number(det?.text_tokens);
  const inCost = isFinite(img) && isFinite(txt) && img + txt > 0
    ? img * OPENAI_BATCH_IMAGE_IN + txt * OPENAI_BATCH_TEXT_IN
    : inTok * OPENAI_BATCH_IMAGE_IN;
  return inCost + outTok * OPENAI_BATCH_OUT;
}

/**
 * Tokeny tekstu promptu (wejście): ~4 znaki na token (zmierzone 2026-12: prompt szkicu 8 450 znaków = 1 991 tokenów
 * text_tokens), nie mniej niż TEXT_TOKENS_MIN (krótkie prompty: zmierzone ~140). Bez znanej długości: TEXT_TOKENS_MIN.
 * (fix 2026-12-09: długi prompt mapy ze szkicu był liczony jak 150 tokenów; prawdziwe ~2 000 to ~$0,01 na obraz)
 */
export const TEXT_TOKENS_MIN = 150;
export const CHARS_PER_TOKEN = 4;
export const textTokens = (promptChars) => Math.max(TEXT_TOKENS_MIN, Math.ceil((Number(promptChars) || 0) / CHARS_PER_TOKEN));

/**
 * Cena jednego tokenu tekstu promptu (wejście) w trybie `mode` ("sync" = stawki standard = 2× batch, "batch"); 0 tam, gdzie
 * tabela nie wycenia długości promptu (OpenRouter). Ta sama stawka, co w estimateBatchCost / estimateSyncCost. Gemini: stawka
 * wejścia tieru modelu (`model`; bez modelu: nieznany = najdroższy tier, jak geminiTierOf).
 * (fix 2026-12-09: wyuczona cena — mediana z logu — pomijała długość promptu: perspektywa ~900 znaków dłuższa, ta sama cena)
 * (fix 2026-12-08, NB3: Gemini też — prompt szkicu to 3 212 tokenów tekstu, prawdziwe wywołanie)
 */
export const textTokenPrice = (provider, mode = "sync", model = "") => {
  const k = mode === "batch" ? 1 : 2;
  if (provider === "openai") return OPENAI_BATCH_TEXT_IN * k;
  if (provider === "gemini") return GEMINI_BATCH[geminiTierOf(model)].in * k;
  return 0;
};

/**
 * Tokeny jednego obrazu Gemini przed wysłaniem (Teraz i Batch, okna i rekord batcha): obraz wyjścia wg rozmiaru (katalog
 * `tokens`), thinking wg poziomu (katalog `thoughts`, geminiThoughtTokens), tekst promptu wg długości (textTokens, jak OpenAI),
 * GEMINI_REF_TOKENS na obraz wejściowy (referencje, schemat szkicu).
 * (fix 2026-12-08, dwa prawdziwe wywołania NB3 1K: portret 47 tok. tekstu + 1 120 obrazu + 1 522 thinking = $0.0451 przy
 * szacunku $0.0338; szkic 3 212 tekstu + 1 120 schematu + 1 120 + 1 579 thinking = $0.0519 przy $0.0342: thinking, tekst
 * i schemat nie były liczone)
 * @returns {{in:number, image:number, thoughts:number}}
 */
export function geminiEstimateTokens(model, { imageSize, thinkingLevel, refs = 0, promptChars } = {}) {
  const m = getModel("gemini", model);
  const image = m?.tokens?.[fitGeminiSize(model, imageSize)] ?? 2000; // nieznany model: ostrożnie
  // thinking also by the size tier where measured (NB3 8K thinks ~3.5x as long as 1K: catalogue `thoughtsBySize`)
  return { in: textTokens(promptChars) + GEMINI_REF_TOKENS * refs, image, thoughts: geminiThoughtTokens(model, thinkingLevel, imageSize) };
}

/**
 * SZACUNEK kosztu batcha przed wysłaniem (do limitów). OpenAI: tokeny wyjścia wg jakości i rozmiaru (outputShape), tekst
 * promptu wg jego długości (`promptChars` pozycji, textTokens); Gemini: geminiEstimateTokens (obraz wg rozmiaru, thinking wg
 * poziomu, tekst promptu, obrazy wejściowe).
 */
export function estimateBatchCost(provider, model, items) {
  let total = 0;
  for (const it of items) {
    const refs = it.refs?.length ?? 0;
    if (provider === "openai") {
      const quality = fitOpenAIQuality(model, it.quality ?? "medium");
      const [w, h] = openaiSizeFor(model, { width: it.width, height: it.height }).split("x").map(Number);
      // tokeny z pomiarów niezależnych testerów (models.mjs), bez skalowania liniowego po polu; tabela wg rodziny (2.6 / 2.5).
      // gpt-image-2.6 nie ma Batch API: dla niego liczy się tylko estimateSyncCost (= ta kwota × 2, czyli stawki standard).
      const outCost = openaiOutputTokens(model, quality, w, h) * OPENAI_BATCH_OUT;
      total += outCost + refs * 1536 * OPENAI_BATCH_IMAGE_IN + textTokens(it.promptChars) * OPENAI_BATCH_TEXT_IN;
    } else if (provider === "gemini") {
      const r = GEMINI_BATCH[geminiTierOf(model)];
      const t = geminiEstimateTokens(model, { imageSize: it.imageSize, thinkingLevel: it.thinkingLevel, refs, promptChars: it.promptChars });
      total += t.image * r.outImage + t.thoughts * r.outText + t.in * r.in;
    }
  }
  return total;
}

/**
 * SZACUNEK kosztu żądania SYNC (Fast) do limitów: OpenAI/Gemini = 2× batch (stawki standard);
 * OpenRouter nie ma cennika w kodzie, więc stała ostrożna kwota za obraz (openrouterEstimate).
 */
export function estimateSyncCost(provider, model, items) {
  if (provider === "openrouter") return items.length * openrouterEstimate(model);
  return estimateBatchCost(provider, model, items) * 2;
}
