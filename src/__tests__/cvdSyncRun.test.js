import { describe, it, expect } from "vitest";
import * as XLSX from "xlsx";
import { runCvdSync, summaryLine, parseSuppliersOff } from "../../api/_lib/cvdSyncRun.js";

const HEADER = ["STOCK", "AVAILABILITY", "Shape", "Weight", "Color", "Clarity", "Report #", "Final Price", "CertFile"];
const stoneRow = (n, avail = "YES") => [`S-${n}`, avail, "Round", "1.00", "D", "VS1", `R${n}`, "100", "u"];

function xlsxBuffer(count, { totals = count, start = 1 } = {}) {
  const aoa = [[totals], HEADER];
  for (let i = start; i < start + count; i++) aoa.push(stoneRow(i, i % 10 === 0 ? "HOLD" : "YES"));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), "Sheet1");
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
}

function fakeStore(initial = {}) {
  const data = { white: [...(initial.white || [])], fancy: [...(initial.fancy || [])] };
  const log = { upserts: [], delisted: [] };
  return {
    log,
    loadExisting: async (kind) => data[kind],
    upsert: async (rows) => { log.upserts.push(...rows); },
    delist: async (skus) => { log.delisted.push(...skus); },
  };
}

const files = [
  { id: "w", name: "CERTI STOCK FILE 29-10-26", modifiedTime: "2026-10-29T10:00:00Z" },
  { id: "f", name: "CERTI FANCY COLOR STOCK FILE 29-10-26.xlsx", modifiedTime: "2026-10-29T10:00:00Z" },
  { id: "n", name: "NON CERTI STOCK FILE 29-10-26.xlsx", modifiedTime: "2026-10-29T10:00:00Z" },
];
const stored = (n, kind) => Array.from({ length: n }, (_, i) => ({ sku: `CVD-R${i + 1}`, status: "listed", price_inr: 0, source_file_kind: kind }));

describe("runCvdSync", () => {
  it("adds new stones and ignores the non-certified file", async () => {
    const store = fakeStore();
    const r = await runCvdSync({ listFiles: async () => files, download: async (f) => xlsxBuffer(f.id === "w" ? 20 : 10), usdInr: 88, store });
    expect(r.status).toBe("ok");
    expect(r.added).toBe(30);
    expect(store.log.upserts).toHaveLength(30);
    expect(store.log.upserts[0].status).toBeTruthy();
  });

  it("delists stones missing from the latest sheet", async () => {
    const store = fakeStore({ white: stored(20, "white"), fancy: [] });
    const r = await runCvdSync({ listFiles: async () => files, download: async (f) => xlsxBuffer(f.id === "w" ? 18 : 5), usdInr: 88, store });
    expect(r.delisted).toBe(2);
    expect(store.log.delisted.sort()).toEqual(["CVD-R19", "CVD-R20"]);
  });

  it("refuses to delist when the file shrank below 70% but still upserts", async () => {
    const store = fakeStore({ white: stored(100, "white"), fancy: [] });
    const r = await runCvdSync({ listFiles: async () => files, download: async (f) => xlsxBuffer(f.id === "w" ? 10 : 5), usdInr: 88, store });
    expect(r.status).toBe("partial");
    expect(store.log.delisted).toHaveLength(0);
    expect(r.files[0].error).toMatch(/delisting skipped/);
  });

  it("a half-written file (count != totals row) writes nothing for that kind, other kind still syncs", async () => {
    const store = fakeStore();
    const dl = async (f) => (f.id === "w" ? xlsxBuffer(10, { totals: 50 }) : xlsxBuffer(7));
    const r = await runCvdSync({ listFiles: async () => files, download: dl, usdInr: 88, store });
    expect(r.status).toBe("partial");
    expect(r.files.find((f) => f.kind === "white").status).toBe("error");
    expect(store.log.upserts).toHaveLength(7);
  });

  it("dry run writes nothing", async () => {
    const store = fakeStore({ white: stored(5, "white") });
    const r = await runCvdSync({ listFiles: async () => files, download: async () => xlsxBuffer(8), usdInr: 88, store, dry: true });
    expect(r.dry).toBe(true);
    expect(store.log.upserts).toHaveLength(0);
    expect(r.added).toBeGreaterThan(0);
  });

  it("fails cleanly with no rate or no files", async () => {
    expect((await runCvdSync({ listFiles: async () => files, download: async () => xlsxBuffer(1), usdInr: null, store: fakeStore() })).status).toBe("error");
    const r = await runCvdSync({ listFiles: async () => [], download: async () => xlsxBuffer(1), usdInr: 88, store: fakeStore() });
    expect(r.status).toBe("error");
  });
});

describe("summaryLine", () => {
  it("includes issues", () => {
    const line = summaryLine({ status: "partial", added: 3, delisted: 1, price_changed: 2, files: [{ kind: "white", error: "boom" }] });
    expect(line).toContain("PARTIAL");
    expect(line).toContain("white: boom");
  });
});

describe("supplier on/off switch", () => {
  const vibFiles = [
    ...files,
    { id: "v", name: "VIBGYOR DIAMOND D TO H COLOR 07-12-2026.xlsx", modifiedTime: "2026-12-07T13:29:00Z" },
  ];
  function prefixStore(rows) {
    const log = { upserts: [], delisted: [] };
    return {
      log,
      loadExisting: async (kind, prefix = "CVD") => rows.filter((r) => r.sku.startsWith(`${prefix}-`) && (!kind || r.source_file_kind === kind)),
      loadReportNos: async (prefix = "CVD") => new Set(rows.filter((r) => r.sku.startsWith(`${prefix}-`)).map((r) => r.sku.slice(prefix.length + 1))),
      upsert: async (r) => { log.upserts.push(...r); },
      delist: async (skus) => { log.delisted.push(...skus); },
    };
  }

  it("parseSuppliersOff keeps only known keys and survives bad JSON", () => {
    expect([...parseSuppliersOff('["main","nope"]')]).toEqual(["main"]);
    expect(parseSuppliersOff("not json").size).toBe(0);
    expect(parseSuppliersOff(null).size).toBe(0);
  });

  it("a switched-off supplier is not read and every live stone of it is delisted", async () => {
    const rows = [...stored(5, "white"), { sku: "CVD-X", status: "delisted", price_inr: 0, source_file_kind: "white" }];
    const store = prefixStore(rows);
    const downloaded = [];
    const r = await runCvdSync({ listFiles: async () => vibFiles, download: async (f) => { downloaded.push(f.id); return xlsxBuffer(5); }, usdInr: 88, store, suppliersOff: new Set(["main"]) });
    expect(downloaded).not.toContain("w");
    expect(downloaded).not.toContain("f");
    expect(downloaded).toContain("v");
    expect(store.log.delisted.sort()).toEqual(["CVD-R1", "CVD-R2", "CVD-R3", "CVD-R4", "CVD-R5"]);
    expect(r.files.find((f) => f.kind === "main")).toMatchObject({ switched_off: true, delisted: 5 });
  });

  it("with main off, Vibgyor stones sharing a main certificate are listed under VIB-", async () => {
    const store = prefixStore(stored(5, "white"));
    await runCvdSync({ listFiles: async () => vibFiles, download: async () => xlsxBuffer(5), usdInr: 88, store, suppliersOff: new Set(["main"]) });
    const vib = store.log.upserts.filter((s) => s.sku.startsWith("VIB-"));
    expect(vib.length).toBe(5);
  });

  it("with all suppliers on, main certificates still win over Vibgyor", async () => {
    const store = prefixStore([]);
    await runCvdSync({ listFiles: async () => vibFiles, download: async () => xlsxBuffer(5), usdInr: 88, store });
    expect(store.log.upserts.filter((s) => s.sku.startsWith("VIB-"))).toHaveLength(0);
  });
});
