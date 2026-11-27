import { describe, it, expect } from "vitest";
import { mergeOwnRates, parseRates, ratesForPrompt } from "../../api/_lib/rates.js";

const sheet = parseRates([
  { gold: "24KT 995", estimated: 13000 }, { gold: "22 KT", estimated: 12000 },
  { gold: "x", estimated: "", "": "USD" }, { gold: "", estimated: "", "": 93.4 },
]);
const own = {
  spot: { gold24kt: 12678.6, gold22kt: 11664.3, gold18kt: 9635.7, gold14kt: null, gold9kt: 5071.4, silverPerGram: 158.5, silverSpotWholesalePerGram: 153 },
  goldCoins: [{ weight_g: 1, sunSea995: 12950, mmtc9999: 14600 }], silverCoins: [], ginni916: [], giftingCoins: [], usdInr: null, fetchedAt: "2026-11-27T12:00:00Z",
};

describe("own rates from JewelBOS", () => {
  it("replace every per-gram rate and coin price, but keep the sheet's USD rate", () => {
    const m = mergeOwnRates(own, sheet);
    expect(m.spot.gold24kt).toBe(12678.6);
    expect(m.spot.silverPerGram).toBe(158.5);
    expect(m.goldCoins).toEqual(own.goldCoins);
    expect(m.usdInr).toBe(93.4);
  });
  it("a value the company has not set stays as the sheet had it", () => {
    expect(mergeOwnRates(own, sheet).spot.gold14kt).toBe(sheet.spot.gold14kt);
  });
  it("the coin lists come from JewelBOS only, so no coin price is left priced off the sheet's old gold number", () => {
    const withSheetCoins = { ...sheet, ginni916: [{ weight_g: 4, price: 49000 }], giftingCoins: [{ name: "x", weight_g: 1, price: 1 }] };
    const m = mergeOwnRates({ ...own, mmtcGold: [{ name: "Laxmi Gold Coin", weight_g: 5, price: 70000, inStock: true }] }, withSheetCoins);
    expect(m.ginni916).toEqual([]);
    expect(m.giftingCoins).toEqual([]);
    expect(m.mmtcGold[0].name).toBe("Laxmi Gold Coin");
  });
  it("the bot sees each MMTC design with its name and live price", () => {
    const m = mergeOwnRates({ ...own, mmtcGold: [{ name: "Laxmi Gold Coin", weight_g: 5, price: 70000, inStock: true }, { name: "Sold bar", weight_g: 10, price: 1, inStock: false }] }, sheet);
    const text = ratesForPrompt(m);
    expect(text).toMatch(/Laxmi Gold Coin — 5g — ₹70,000/);
    expect(text).toMatch(/Sold bar — 10g — ₹1 \(out of stock\)/);
    expect(text).not.toMatch(/Sun Sea 995/);
  });
  it("falls back to the sheet when JewelBOS has nothing usable", () => {
    expect(mergeOwnRates(null, sheet)).toBe(sheet);
    expect(mergeOwnRates({ spot: { gold24kt: null } }, sheet)).toBe(sheet);
  });
  it("works when the sheet is down", () => {
    const m = mergeOwnRates(own, null);
    expect(m.spot.gold24kt).toBe(12678.6);
    expect(m.usdInr).toBeNull();
  });
});
