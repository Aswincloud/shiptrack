import { describe, it, expect } from "vitest";
import { getCarrier, listCarriers } from "@/carriers/registry";
import { detectCarriers, detectRounds, likelyCarriers } from "@/carriers/detect";
import { CARRIER_IDS, CARRIER_NAMES, carrierName, isCarrierId } from "@/carriers/names";
import { FORMAT_CARRIERS } from "@/carriers/validate";

describe("registry", () => {
  it("resolves every known carrier id, case-insensitively", () => {
    for (const { id } of listCarriers()) {
      expect(getCarrier(id)).toBeDefined();
      expect(getCarrier(id.toUpperCase())).toBeDefined();
    }
  });

  it("returns undefined for an unknown carrier", () => {
    expect(getCarrier("fedex")).toBeUndefined();
  });

  it("never resolves inherited Object properties", () => {
    for (const name of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
      expect(getCarrier(name)).toBeUndefined();
    }
  });
});

// names.ts is what the home page picker, the dashboard and the emails read.
// DTDC shipped in the registry without a line in the (then hand-copied) picker
// list, so it could be tracked by URL but never chosen; these keep the lists
// from drifting again.
describe("carrier names", () => {
  it("names every registered carrier exactly as the registry does", () => {
    const registered = listCarriers();
    expect([...CARRIER_IDS].sort()).toEqual(registered.map((c) => c.id).sort());
    for (const c of registered) expect(carrierName(c.id)).toBe(c.name);
  });

  it("has a tracking-number format for every registered carrier", () => {
    expect([...FORMAT_CARRIERS].sort()).toEqual(listCarriers().map((c) => c.id).sort());
  });

  it("is case-insensitive and falls back to the id for an unknown carrier", () => {
    expect(carrierName("STCOURIER")).toBe(CARRIER_NAMES.stcourier);
    expect(carrierName("fedex")).toBe("fedex");
  });

  it("never resolves inherited Object properties", () => {
    for (const name of ["constructor", "__proto__", "toString"]) {
      expect(isCarrierId(name)).toBe(false);
      expect(carrierName(name)).toBe(name);
    }
  });
});

describe("detectCarriers", () => {
  it("offers Ekart first for a four-letter + ten-digit id", () => {
    expect(detectCarriers("FMPP4307095480")[0]).toBe("ekart");
  });

  it("offers TPC for a short-prefix consignment", () => {
    expect(detectCarriers("PON7003911")).toContain("tpc");
  });

  it("offers India Post first for an S10 article ending IN", () => {
    expect(detectCarriers("SH501530581IN")[0]).toBe("indiapost");
    expect(detectCarriers("RR123456789CN")).not.toContain("indiapost");
  });

  it("offers DTDC for letter-bearing AWBs but never for digit-only numbers", () => {
    expect(detectCarriers("7X102384333")).toContain("dtdc");
    expect(detectCarriers("C5000946201")).toContain("dtdc");
    expect(detectCarriers("12345678901")).not.toContain("dtdc");
  });

  it("offers digit-only carriers, Delhivery included, for a numeric id", () => {
    const got = detectCarriers("12345678901234");
    expect(got).toContain("amazon");
    expect(got).toContain("delhivery");
  });

  it("every detected id resolves in the registry", () => {
    for (const id of detectCarriers("12345678")) {
      expect(getCarrier(id)).toBeDefined();
    }
  });

  it("asks every carrier whose format accepts the number, not just Shiprocket", () => {
    // Mixed letters and digits matched only Shiprocket's pattern before, so
    // auto-detect asked Shiprocket alone and reported its "not found".
    const got = detectCarriers("ST6IRVW3VPE6");
    expect(got).toEqual(expect.arrayContaining(["tpc", "franchexpress", "shiprocket"]));
    expect(got.length).toBeGreaterThan(1);
  });

  it("keeps Shiprocket last and never repeats a carrier", () => {
    for (const n of ["ST6IRVW3VPE6", "26090201261096", "22638510764", "A3983104", "FMPP4307095480"]) {
      const got = detectCarriers(n);
      expect(got[got.length - 1]).toBe("shiprocket");
      expect(new Set(got).size).toBe(got.length);
      for (const id of got) expect(getCarrier(id)).toBeDefined();
    }
  });

  it("returns nothing for an empty string", () => {
    expect(detectCarriers("  ")).toEqual([]);
  });
});

describe("trackOptionsFromEnv", () => {
  it("maps env names to carrier options and tolerates a missing env", async () => {
    const { trackOptionsFromEnv } = await import("@/carriers/types");
    expect(trackOptionsFromEnv({ DELHIVERY_API_TOKEN: "d", TPC_RELAY_URL: "u", TPC_RELAY_SECRET: "s" })).toEqual({
      delhiveryToken: "d",
      relayUrl: "u",
      relaySecret: "s",
      tpcRelayUrl: "u",
      tpcRelaySecret: "s",
    });
    expect(
      trackOptionsFromEnv({ TRACK_RELAY_URL: "g", TRACK_RELAY_SECRET: "h", TPC_RELAY_URL: "u", TPC_RELAY_SECRET: "s" }),
    ).toEqual({ delhiveryToken: undefined, relayUrl: "g", relaySecret: "h", tpcRelayUrl: "u", tpcRelaySecret: "s" });
    expect(trackOptionsFromEnv(null)).toEqual({
      delhiveryToken: undefined,
      relayUrl: undefined,
      relaySecret: undefined,
      tpcRelayUrl: undefined,
      tpcRelaySecret: undefined,
    });
  });
});

describe("detectRounds", () => {
  it("doesn't spend a captcha solve on another courier's number", () => {
    for (const [n, owner] of [["PON8334106", "tpc"], ["A3983104", "akr"], ["FMPP4307095480", "ekart"]] as const) {
      const [first] = detectRounds(n);
      expect(first, n).toContain(owner);
      expect(first, n).not.toContain("dtdc");
      expect(first, n).not.toContain("indiapost");
    }
    // Still asked if everyone else misses.
    expect(detectRounds("PON8334106")[1]).toEqual(["dtdc"]);
    expect(detectRounds("ST6IRVW3VPE6").at(-1)).toEqual(["dtdc"]);
  });

  it("asks a costly carrier straight away when the number is typical of it", () => {
    expect(detectRounds("7X102384333")[0]).toContain("dtdc");
    expect(detectRounds("C5000946201")[0]).toContain("dtdc");
    expect(detectRounds("EE123456789IN")[0]).toContain("indiapost");
  });

  it("covers exactly the carriers detectCarriers() does, with no empty round", () => {
    for (const n of ["PON8334106", "A3983104", "7X102384333", "C5000946201", "EE123456789IN", "26090201261096", "77350805803", "ST6IRVW3VPE6"]) {
      const rounds = detectRounds(n);
      expect(rounds.flat().sort(), n).toEqual(detectCarriers(n).sort());
      expect(rounds.every((r) => r.length > 0)).toBe(true);
    }
    expect(detectRounds("  ")).toEqual([]);
  });
});

it("likelyCarriers names only couriers a number is typical of", () => {
  expect(likelyCarriers("PON8334106")).toEqual(["tpc"]);
  expect(likelyCarriers("EE123456789IN")).toEqual(["indiapost"]);
  expect(likelyCarriers("26090201261096")).toContain("shreemaruti");
  for (const n of ["", "P", "ST6IRVW3VPE6"]) expect(likelyCarriers(n), n).toEqual([]);
});
