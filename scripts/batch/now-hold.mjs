// A paid "Now" picture is written to disk the moment the provider's answer arrives, before any window waits for a choice
// ("holds"). Why: until the GM accepted it the picture existed only in the page's memory, so a reload, a crash or a
// disconnect (and once a bug right after the paid call) lost a paid picture.
//
// A hold is a batch record like a partia waiting for a pick (status "awaiting-pick", files in
// ai-image-gen/_candidates/<id>/), marked `nowHold`, so Pracownia "Do wyboru" and the pick windows work with it as they are.
// Its items say what accepting does: `target` (a document's image), `meta.apply` (a module handler: scene, sketch, cutout,
// character sheet, else "apply by hand") or `meta.tile` (an AI Tile).
// While the window / flow that made it is running, `heldBy` names that page and the entry is not listed; a reload frees it.
// The same page accepts or discards it (settle: the record goes; the temporary file is emptied unless the GM keeps raw
// model files), or closes without deciding (release: it is listed).
import { MODULE_ID, DATA_ROOT, NOW_APPLY_ID } from "../constants.mjs";
import { putBatch, patchBatch, removeBatch, getBatch } from "./record.mjs";
import { setHeldCheck } from "./outcome.mjs";
import { newBatchId } from "./util.mjs";
import { saveImageBlobEx, tombstoneFile, keepRawFiles, typeDirFor, slug } from "../save-image.mjs";
import { candidateDir } from "./apply.mjs";
import { page } from "../sync/lib.mjs";

/** A disk write slower than this no longer holds the window back (the picture stays in memory, the GM is warned). */
export const holdTuning = { uploadMs: 60_000 };

/** Holds whose window or flow runs on this page now. */
const open = new Set();

/** Is the record's window / flow still running somewhere (so it must not be listed or picked elsewhere)? */
export function isHeld(rec) {
  const h = rec?.heldBy;
  if (!h) return false;
  try {
    if (h.user === game.user.id) return h.page === page.id ? open.has(rec.id) : page.liveSibling(h.page);
    return !!game.users?.get?.(h.user)?.active;   // another user's page cannot be asked
  } catch { return false; }
}
setHeldCheck(isHeld);

const canHold = () => {
  try { return !!(game.user?.isGM && game.settings?.set && foundry.applications.apps.FilePicker.implementation); }
  catch { return false; }
};

const warn = (e, folder, key = "AIIMG.Hold.SaveFailed") => {
  console.warn(`${MODULE_ID} | paid picture: ${key} (${folder})`, e);
  try {
    ui.notifications.warn(game.i18n.format(key, { folder, error: String(e?.message ?? e).slice(0, 200) }), { permanent: true });
  } catch { /* no UI */ }
};

const within = (promise, ms) => {
  let t;
  const late = new Promise((_, reject) => { t = setTimeout(() => reject(new Error("The upload did not answer.")), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(t));
};

/** Empty the temporary files of pictures that were accepted or discarded (the "Keep the raw model file" rule). */
async function cleanup(paths, used = []) {
  if (keepRawFiles()) return;
  for (const p of paths) {
    if (!p || used.includes(p)) continue;   // a file something shows now is never emptied
    try { await tombstoneFile(p); }
    catch (e) { console.warn(`${MODULE_ID} | hold: ${p} not emptied`, e); }
  }
}

class Hold {
  #items = [];
  #cands = [];
  #n = 0;
  #placed = false;
  #released = false;
  #chain = Promise.resolve();

  constructor({ provider, model, meta, resume }) {
    this.id = newBatchId();
    this.base = { provider, model, createdAt: Date.now(), ...(resume.pipeline ? { pipeline: resume.pipeline } : {}) };
    const by = resume.target || resume.apply || resume.tile ? resume
      : { ...resume, apply: NOW_APPLY_ID };
    this.target = by.target ?? {};
    this.name = String(meta.name || "picture");
    this.meta = {
      ...meta,
      ...(by.apply ? {
        apply: by.apply, saveTo: by.saveTo ?? { dir: typeDirFor(meta.typeKey, MODULE_ID), name: slug(this.name) },
        ...(by.payload ? { payload: by.payload } : {}), ...(by.secret ? { secret: by.secret } : {})
      } : {}),
      ...(by.tile ? { tile: by.tile } : {})
    };
  }

  /** One paid picture: to disk now. Never throws. -> the reference the candidate carries, or null (not written). */
  async add({ blob, cost = 0, transparent = false }) {
    const id = `h${++this.#n}`;
    const dir = candidateDir(this.id);
    try {
      const { path } = await within(saveImageBlobEx(blob, { dir, name: this.name, passthrough: true }), holdTuning.uploadMs);
      this.#items.push({ id, target: this.target, meta: { ...this.meta, ...(transparent ? { transparent: true } : {}) } });
      this.#cands.push({ id, path, cost: Number(cost) || 0 });
      open.add(this.id);
      this.#write();
      return { hold: this, id };
    } catch (e) { warn(e, dir); return null; }
  }

  /** Item meta learnt after the picture was written (the call log row). */
  note(id, meta) {
    const item = this.#items.find((i) => i.id === id);
    if (!item) return;
    item.meta = { ...item.meta, ...meta };
    this.#write();
  }

  /** The picture to apply is another one than the provider's (an AI Tile cut to its shape). Never throws. */
  async replace(id, source, optimize, meta = {}) {
    const cand = this.#cands.find((c) => c.id === id);
    if (!cand) return;
    try {
      const { path } = await within(saveImageBlobEx(source, { dir: candidateDir(this.id), name: this.name, optimize }), holdTuning.uploadMs);
      const old = cand.path;
      cand.path = path;
      this.note(id, meta);
      await this.done();
      await cleanup([old]);
    } catch (e) { warn(e, candidateDir(this.id)); }
  }

  /** Accepted or deliberately discarded. `used` = paths something shows now. */
  drop(ids, { used = [] } = {}) {
    const gone = this.#cands.filter((c) => ids.includes(c.id)).map((c) => c.path);
    if (!gone.length) return this.done();
    this.#cands = this.#cands.filter((c) => !ids.includes(c.id));
    this.#items = this.#items.filter((i) => !ids.includes(i.id));
    this.#write();
    this.#chain = this.#chain.then(() => cleanup(gone, used));
    return this.done();
  }

  /** The window went away without a decision: the pictures are listed in Pracownia. */
  release() {
    if (this.#released || !this.#cands.length) return this.done();
    this.#released = true;
    open.delete(this.id);
    this.#write();
    return this.done();
  }

  /** Resolves when the record is up to date. */
  done() { return this.#chain; }

  #write() {
    // the file is on disk; only its entry in Pracownia is missing
    this.#chain = this.#chain.then(() => this.#sync()).catch((e) => warn(e, candidateDir(this.id), "AIIMG.Hold.NotListed"));
  }

  async #sync() {
    if (!this.#cands.length) {
      open.delete(this.id);
      if (this.#placed) { this.#placed = false; await removeBatch(this.id); }
      return;
    }
    const cost = this.#cands.reduce((a, c) => a + c.cost, 0);
    const data = {
      items: this.#items.map((i) => ({ ...i })), candidates: this.#cands.map((c) => ({ ...c })), cost,
      heldBy: this.#released ? undefined : { user: game.user.id, page: page.id }
    };
    if (this.#placed) return void (await patchBatch(this.id, data, { onlyStatus: "awaiting-pick" }));
    const rec = { id: this.id, status: "awaiting-pick", pick: true, nowHold: true, completedAt: Date.now(), failed: [], ...this.base, ...data };
    if (!rec.heldBy) delete rec.heldBy;
    await putBatch(rec);
    this.#placed = true;
  }
}

/**
 * The hold of one paid run (generate-flow.mjs, runware-client.mjs). `resume` = what accepting does later:
 * {target} | {apply, payload, secret, saveTo} | {tile}, plus {pipeline}; nothing = "apply by hand" (saveTo: where its
 * file goes); false = no hold (the caller writes each picture to disk at once itself).
 */
export function startHold({ provider, model, meta = {}, resume = {} } = {}) {
  if (resume === false || !canHold()) return null;
  return new Hold({ provider, model, meta, resume: resume ?? {} });
}

const byHold = (cands) => {
  const map = new Map();
  for (const c of cands ?? []) {
    if (!c?.held) continue;
    const ids = map.get(c.held.hold) ?? [];
    ids.push(c.held.id);
    map.set(c.held.hold, ids);
  }
  return [...map];
};

/** These candidates were accepted or deliberately discarded (candidates without a hold are skipped). Never throws. */
export const settleHeld = (cands, o) => Promise.all(byHold(cands).map(([h, ids]) => h.drop(ids, o))).catch((e) => console.warn(`${MODULE_ID} | hold`, e));
/** Their window closed without a decision: list them. */
export const releaseHeld = (cands) => Promise.all(byHold(cands).map(([h]) => h.release())).catch((e) => console.warn(`${MODULE_ID} | hold`, e));

/**
 * Finish a pick made from a record (pick window, AI Tile review): a hold leaves the list at once (the call log already
 * has its run), a partia is closed with `patch`.
 */
export async function finishPickRecord(id, patch) {
  const rec = getBatch(id);
  if (!rec?.nowHold) return patchBatch(id, patch, { onlyStatus: "awaiting-pick" });
  if (rec.status !== "awaiting-pick") return rec;
  await removeBatch(id);
  await cleanup((rec.candidates ?? []).map((c) => c.path).filter((p) => String(p).startsWith(`${DATA_ROOT}/_candidates/`)), [patch.picked]);
  return null;
}
