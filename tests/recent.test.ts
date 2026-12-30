import { describe, expect, it } from "vitest";
import { parseRecent, withoutRecent, withRecent, type RecentParcel } from "@/lib/recent";

const p = (tracking: string, over: Partial<RecentParcel> = {}): RecentParcel => ({ carrier: "tpc", tracking, answer: "Delivered", at: 1, ...over });

describe("recent lookups kept in the browser", () => {
  it("puts the newest first, each parcel once, eight at most", () => {
    let list: RecentParcel[] = [];
    for (let i = 0; i < 12; i++) list = withRecent(list, p(`PON${1000 + i}`));
    expect(list).toHaveLength(8);
    expect(list[0].tracking).toBe("PON1011");
    list = withRecent(list, p("PON1008", { answer: "Out for delivery", at: 2 }));
    expect(list).toHaveLength(8);
    expect(list[0]).toMatchObject({ tracking: "PON1008", answer: "Out for delivery" });
    expect(withoutRecent(list, p("PON1008")).map((x) => x.tracking)).not.toContain("PON1008");
  });
  it("tells the same number at two couriers apart", () => {
    expect(withRecent([p("77612345678")], p("77612345678", { carrier: "bluedart" }))).toHaveLength(2);
  });
  it("drops anything it didn't write itself", () => {
    expect(parseRecent(null)).toEqual([]);
    expect(parseRecent("{oops")).toEqual([]);
    expect(parseRecent('{"a":1}')).toEqual([]);
    const good = p("PON8334106");
    expect(parseRecent(JSON.stringify([null, 7, good, p("PON1", { carrier: "constructor" }), p("../../x"), { ...good, at: "x" }, { ...good, at: 1e99 }, { ...good, answer: {} }]))).toEqual([good]);
  });
});
