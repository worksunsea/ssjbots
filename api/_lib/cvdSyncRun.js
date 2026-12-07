// Orchestrates one CVD sync run. All I/O is injected so the guard rules are
// unit-testable: { listFiles, download, usdInr, store }.
//   store.loadExisting(kind, prefix) -> [{sku,status,price_inr}]  (kind null = any)
//   store.loadReportNos(prefix)       -> Set of report numbers already held under that SKU prefix (optional)
//   store.upsert(rows)        -> persists stones (insert or update by sku)
//   store.delist(skus)        -> marks stones delisted
// Each main file kind (white / fancy) is reconciled independently, so one bad
// file never wipes or blocks the other. The second supplier, Vibgyor (SKU VIB-),
// is one group of its own (its fancy file also holds some white stones, so
// both files are reconciled together); it is optional and a problem in it never
// touches the main stock. A certificate that the main stock already lists wins.
import { pickLatestNarolaFile, narolaWorkbookToTable, buildNaturalStones, NAT_PREFIX, DEFAULT_MARKUP_DISC } from "./cvdNatural.js";
import { pickLatestFiles, pickLatestVibFiles, workbookToTable, buildStones, planReconcile, VIB_PREFIX, MAIN_PREFIX } from "./cvdStock.js";

const KINDS = ["white", "fancy"];

// Every stone supplier the sync knows. Staff switch each one on/off in the CRM
// (bullion_dropdowns field SUPPLIERS_OFF_SETTING = JSON array of keys). A supplier
// that is off is not read from Drive and all its live stones are delisted; turning
// it back on re-lists them from its newest files on the next run.
// A new supplier = add it here (key, SKU prefix, label) + its file parsing below.
export const SUPPLIERS = [
  { key: "main", prefix: MAIN_PREFIX, label: "Main CVD supplier (CERTI STOCK FILE)" },
  { key: "vibgyor", prefix: VIB_PREFIX, label: "Vibgyor (lab-grown)" },
  { key: "narola", prefix: NAT_PREFIX, label: "Narola (natural)" },
];
export const SUPPLIERS_OFF_SETTING = "cvd_suppliers_off";

// Setting value -> Set of known supplier keys that are switched off. Bad JSON = all on.
export function parseSuppliersOff(value) {
  let arr = [];
  try { arr = JSON.parse(value || "[]"); } catch { arr = []; }
  const known = new Set(SUPPLIERS.map((s) => s.key));
  return new Set((Array.isArray(arr) ? arr : []).filter((k) => known.has(k)));
}

async function delistSupplier(supplier, deps, dry) {
  const existing = await deps.store.loadExisting(null, supplier.prefix);
  const live = existing.filter((s) => s.status !== "delisted").map((s) => s.sku);
  if (!dry && live.length) await deps.store.delist(live);
  return { kind: supplier.key, status: "ok", switched_off: true, delisted: live.length };
}

async function syncKind(kind, file, deps, dry) {
  const note = { kind, name: file.name, drive_id: file.id, modified: file.modifiedTime };
  let table;
  try { table = workbookToTable(await deps.download(file)); } catch (e) { return { ...note, status: "error", error: `download/parse failed: ${e.message}` }; }
  if (table.error) return { ...note, status: "error", error: table.error };

  const { stones, skipped, countMismatch } = buildStones(table, kind, deps.usdInr);
  note.rows = table.rows.length; note.stones = stones.length; note.skipped = skipped;
  // The sheet's own totals row must match the data rows, else the file is half-written.
  if (countMismatch) return { ...note, status: "error", error: `row count ${table.rows.length} != totals row ${table.totalsCount}` };

  stones.forEach((s) => deps.reportNos?.add(s.report_no));
  const existing = await deps.store.loadExisting(kind, MAIN_PREFIX);
  const plan = planReconcile(existing, stones);
  // Shrunk-file guard: refuse to delist on a suspiciously small file; still safe to add/update.
  const delistOk = !plan.shrunk;
  note.added = plan.added.length; note.returned = plan.returned.length;
  note.price_changed = plan.priceChanged.length; note.delisted = delistOk ? plan.gone.length : 0;
  if (!delistOk) note.error = `file has ${stones.length} stones vs ${plan.liveStored} stored — delisting skipped`;

  if (!dry) {
    await deps.store.upsert(stones);
    if (delistOk && plan.gone.length) await deps.store.delist(plan.gone.map((s) => s.sku));
  }
  return { ...note, status: delistOk ? "ok" : "partial", sampleAdded: plan.added.slice(0, 3).map((s) => s.sku), sampleGone: plan.gone.slice(0, 3).map((s) => s.sku) };
}

// Vibgyor: parse every Vibgyor file found, merge, reconcile VIB- stones only.
async function syncVib(vibFiles, deps, dry) {
  const kinds = Object.keys(vibFiles);
  const note = { kind: "vib", name: kinds.map((k) => vibFiles[k].name).join(" + "), files: kinds.map((k) => ({ kind: k, name: vibFiles[k].name, drive_id: vibFiles[k].id, modified: vibFiles[k].modifiedTime })) };
  const merged = new Map();
  let rows = 0, skipped = 0;
  for (const kind of kinds) {
    let table;
    try { table = workbookToTable(await deps.download(vibFiles[kind])); } catch (e) { return { ...note, status: "error", error: `${vibFiles[kind].name}: download/parse failed: ${e.message}` }; }
    if (table.error) return { ...note, status: "error", error: `${vibFiles[kind].name}: ${table.error}` };
    const built = buildStones(table, kind, deps.usdInr, { supplier: "vib" });
    rows += table.rows.length; skipped += built.skipped;
    for (const s of built.stones) { if (merged.has(s.sku)) skipped++; else merged.set(s.sku, s); }
  }
  // Certificates the main stock already carries (this run or stored) stay under their CVD- SKU.
  const mainReports = new Set([...(deps.reportNos || []), ...(deps.store.loadReportNos ? await deps.store.loadReportNos(MAIN_PREFIX) : [])]);
  const stones = [...merged.values()].filter((s) => !mainReports.has(s.report_no));
  note.rows = rows; note.stones = stones.length; note.skipped = skipped; note.overlap_with_main = merged.size - stones.length;

  const existing = await deps.store.loadExisting(null, VIB_PREFIX);
  const plan = planReconcile(existing, stones);
  const delistOk = !plan.shrunk;
  note.added = plan.added.length; note.returned = plan.returned.length;
  note.price_changed = plan.priceChanged.length; note.delisted = delistOk ? plan.gone.length : 0;
  if (!delistOk) note.error = `files have ${stones.length} stones vs ${plan.liveStored} stored — delisting skipped`;
  if (!dry) {
    await deps.store.upsert(stones);
    if (delistOk && plan.gone.length) await deps.store.delist(plan.gone.map((s) => s.sku));
  }
  return { ...note, status: delistOk ? "ok" : "partial", sampleAdded: plan.added.slice(0, 3).map((s) => s.sku), sampleGone: plan.gone.slice(0, 3).map((s) => s.sku) };
}

// Natural solitaires (Narola sheet, SKU NAR-): priced off the Rapaport table + supplier discount minus the website markup.
async function syncNatural(file, deps, dry) {
  const note = { kind: "natural", name: file.name, drive_id: file.id, modified: file.modifiedTime };
  let table;
  try { table = narolaWorkbookToTable(await deps.download(file)); } catch (e) { return { ...note, status: "error", error: `download/parse failed: ${e.message}` }; }
  if (table.error) return { ...note, status: "error", error: table.error };
  const markupDisc = deps.naturalMarkup ?? DEFAULT_MARKUP_DISC;
  const { stones, skipped, rapFallbacks } = buildNaturalStones(table, { usdInr: deps.usdInr, rapData: deps.rapData, markupDisc });
  note.rows = table.rows.length; note.stones = stones.length; note.skipped = skipped; note.markup_disc = markupDisc;
  if (rapFallbacks) note.rap_from_sheet = rapFallbacks;
  if (!stones.length) return { ...note, status: "error", error: "no priceable stones in file" };

  const existing = await deps.store.loadExisting(null, NAT_PREFIX);
  const plan = planReconcile(existing, stones);
  const delistOk = !plan.shrunk;
  note.added = plan.added.length; note.returned = plan.returned.length;
  note.price_changed = plan.priceChanged.length; note.delisted = delistOk ? plan.gone.length : 0;
  if (!delistOk) note.error = `file has ${stones.length} stones vs ${plan.liveStored} stored - delisting skipped`;
  if (!dry) {
    await deps.store.upsert(stones);
    if (delistOk && plan.gone.length) await deps.store.delist(plan.gone.map((s) => s.sku));
  }
  return { ...note, status: delistOk ? "ok" : "partial", sampleAdded: plan.added.slice(0, 3).map((s) => s.sku), sampleGone: plan.gone.slice(0, 3).map((s) => s.sku) };
}

export async function runCvdSync({ listFiles, download, usdInr, store, dry = false, rapData = null, naturalMarkup = null, suppliersOff = new Set() }) {
  if (!usdInr || usdInr < 50 || usdInr > 200) return { status: "error", error: `USD/INR rate unavailable or out of range (${usdInr})`, files: [] };
  const listing = await listFiles();
  const latest = pickLatestFiles(listing);
  const files = [];
  const reportNos = new Set();
  const off = (key) => suppliersOff.has(key);
  const supplier = (key) => SUPPLIERS.find((s) => s.key === key);

  if (off("main")) files.push(await delistSupplier(supplier("main"), { store }, dry));
  else {
    for (const kind of KINDS) {
      if (!latest[kind]) { files.push({ kind, status: "error", error: "no stock file found in folder" }); continue; }
      files.push(await syncKind(kind, latest[kind], { download, usdInr, store, reportNos }, dry));
    }
  }
  const vibFiles = pickLatestVibFiles(listing);
  if (off("vibgyor")) files.push(await delistSupplier(supplier("vibgyor"), { store }, dry));
  else if (Object.keys(vibFiles).length) {
    // With the main supplier off, its certificates no longer take precedence over Vibgyor's.
    const vibStore = off("main") ? { ...store, loadReportNos: undefined } : store;
    try { files.push(await syncVib(vibFiles, { download, usdInr, store: vibStore, reportNos }, dry)); }
    catch (e) { files.push({ kind: "vib", status: "error", error: `vibgyor sync failed: ${e.message}` }); }
  }
  const narola = pickLatestNarolaFile(listing);
  if (off("narola")) files.push(await delistSupplier(supplier("narola"), { store }, dry));
  else if (narola) {
    try { files.push(await syncNatural(narola, { download, usdInr, store, rapData, naturalMarkup }, dry)); }
    catch (e) { files.push({ kind: "natural", status: "error", error: `natural sync failed: ${e.message}` }); }
  }
  const sum = (k) => files.reduce((a, f) => a + (f[k] || 0), 0);
  const failed = files.filter((f) => f.status === "error").length;
  const status = failed === files.length ? "error" : failed || files.some((f) => f.status === "partial") ? "partial" : "ok";
  return { status, usd_inr: usdInr, files, added: sum("added") + sum("returned"), delisted: sum("delisted"), price_changed: sum("price_changed"), dry };
}

export function summaryLine(r) {
  const head = r.status === "ok" ? "CVD stock sync OK" : r.status === "partial" ? "CVD stock sync PARTIAL" : "CVD stock sync FAILED";
  const problems = r.files.filter((f) => f.error).map((f) => `${f.kind}: ${f.error}`).join("; ");
  return `${head} — +${r.added || 0} added, ${r.delisted || 0} removed, ${r.price_changed || 0} price changes.${problems ? ` Issues: ${problems}` : ""}`;
}
