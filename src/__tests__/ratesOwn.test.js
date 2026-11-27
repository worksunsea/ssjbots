import { describe, it, expect } from "vitest";
import { mergeOwnRates, parseRates } from "../../api/_lib/rates.js";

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
  it("an empty coin list from JewelBOS keeps the sheet's list instead of blanking it", () => {
    const withSheetCoins = { ...sheet, silverCoins: [{ weight_g: 10, sunSea: 1, mmtc: 2 }] };
    expect(mergeOwnRates(own, withSheetCoins).silverCoins).toEqual(withSheetCoins.silverCoins);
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
