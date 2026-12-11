import { describe, expect, it } from "vitest";
import { en } from "@/lib/i18n/en";
import { fr } from "@/lib/i18n/fr";
import { messagesEn } from "@/lib/i18n/messages.en";
import { messagesFr } from "@/lib/i18n/messages.fr";

describe("translations", () => {
  it("has a non-empty French string for every English key", () => {
    for (const key of Object.keys(en) as (keyof typeof en)[]) {
      expect(fr[key], key).toBeTruthy();
    }
  });

  it("area files (TD-201) have French for every key and do not repeat a main key", () => {
    for (const key of Object.keys(messagesEn) as (keyof typeof messagesEn)[]) {
      expect(messagesFr[key], key).toBeTruthy();
      expect(Object.hasOwn(en, key), key).toBe(false);
    }
  });
});
