import { describe, it, expect } from "vitest";
import {
  CARRY_TTL_MS,
  clearSignupPassword,
  rememberSignupPassword,
  takeSignupPassword,
  type KeyValueStorage,
} from "@/lib/signup-password";

// The sign-up → verify hand-off of the typed password (src/lib/signup-password.ts).

function memStorage(): KeyValueStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
}
const T0 = 1_800_000_000_000;

describe("signup password hand-off", () => {
  it("hands the password to the verify step once, then forgets it", () => {
    const s = memStorage();
    rememberSignupPassword("Someone@Example.com ", "pw-123456", s, T0);
    expect(takeSignupPassword("someone@example.com", s, T0 + 1000)).toBe("pw-123456");
    expect(s.map.size).toBe(0);
    expect(takeSignupPassword("someone@example.com", s, T0 + 2000)).toBeNull();
  });

  it("ignores (and drops) a password held for another address", () => {
    const s = memStorage();
    rememberSignupPassword("a@example.com", "pw-123456", s, T0);
    expect(takeSignupPassword("b@example.com", s, T0)).toBeNull();
    expect(s.map.size).toBe(0);
  });

  it("ignores a stale one", () => {
    const s = memStorage();
    rememberSignupPassword("a@example.com", "pw-123456", s, T0);
    expect(takeSignupPassword("a@example.com", s, T0 + CARRY_TTL_MS + 1)).toBeNull();
    expect(s.map.size).toBe(0);
  });

  it("ignores junk in storage", () => {
    const s = memStorage();
    s.setItem("shiptrack.verify.pw", "{not json");
    expect(takeSignupPassword("a@example.com", s, T0)).toBeNull();
    s.setItem("shiptrack.verify.pw", JSON.stringify({ email: "a@example.com", password: 5, at: T0 }));
    expect(takeSignupPassword("a@example.com", s, T0)).toBeNull();
  });

  it("degrades to 'nothing carried' when storage is missing or throws", () => {
    const throwing: KeyValueStorage = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    expect(() => rememberSignupPassword("a@example.com", "pw-123456", throwing, T0)).not.toThrow();
    expect(takeSignupPassword("a@example.com", throwing, T0)).toBeNull();
    expect(() => clearSignupPassword("a@example.com", throwing)).not.toThrow();
    expect(takeSignupPassword("a@example.com", null, T0)).toBeNull();
    // In Node there is no window, so the default storage is "none".
    expect(() => rememberSignupPassword("a@example.com", "pw-123456")).not.toThrow();
    expect(takeSignupPassword("a@example.com")).toBeNull();
  });

  it("drops an earlier hand-off when storing the new one fails", () => {
    const s = memStorage();
    rememberSignupPassword("a@example.com", "old-password-1", s, T0);
    const full: KeyValueStorage = {
      getItem: s.getItem,
      removeItem: s.removeItem,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    rememberSignupPassword("a@example.com", "new-password-2", full, T0 + 1000);
    expect(takeSignupPassword("a@example.com", s, T0 + 2000)).toBeNull();
  });

  it("clear drops the hand-off for that address only", () => {
    const s = memStorage();
    rememberSignupPassword("a@example.com", "pw-123456", s, T0);
    clearSignupPassword("b@example.com", s);
    expect(s.map.size).toBe(1);
    clearSignupPassword("A@Example.com", s);
    expect(s.map.size).toBe(0);
    s.setItem("shiptrack.verify.pw", "{junk");
    clearSignupPassword("a@example.com", s);
    expect(s.map.size).toBe(0);
  });
});
