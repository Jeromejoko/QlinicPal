import { describe, expect, it } from "vitest";
import { en } from "@/lib/i18n/en";
import { fr } from "@/lib/i18n/fr";
import { messagesEn } from "@/lib/i18n/messages.en";
import { messagesFr } from "@/lib/i18n/messages.fr";
import { billingEn } from "@/lib/i18n/billing.en";
import { billingFr } from "@/lib/i18n/billing.fr";
import { opsEn } from "@/lib/i18n/ops.en";
import { opsFr } from "@/lib/i18n/ops.fr";
import { queueEn } from "@/lib/i18n/queue.en";
import { queueFr } from "@/lib/i18n/queue.fr";
import { stockEn } from "@/lib/i18n/stock.en";
import { stockFr } from "@/lib/i18n/stock.fr";
import { importsEn } from "@/lib/i18n/imports.en";
import { importsFr } from "@/lib/i18n/imports.fr";
import { fhirEn } from "@/lib/i18n/fhir.en";
import { fhirFr } from "@/lib/i18n/fhir.fr";
import { dhis2En } from "@/lib/i18n/dhis2.en";
import { dhis2Fr } from "@/lib/i18n/dhis2.fr";
import { financeEn } from "@/lib/i18n/finance.en";
import { financeFr } from "@/lib/i18n/finance.fr";
import { homeEn } from "@/lib/i18n/home.en";
import { homeFr } from "@/lib/i18n/home.fr";
import { errorsEn } from "@/lib/i18n/errors.en";
import { errorsFr } from "@/lib/i18n/errors.fr";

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
    for (const key of Object.keys(billingEn) as (keyof typeof billingEn)[]) {
      expect(billingFr[key], key).toBeTruthy();
      expect(Object.hasOwn(en, key) || Object.hasOwn(messagesEn, key), key).toBe(false);
    }
    for (const key of Object.keys(opsEn) as (keyof typeof opsEn)[]) {
      expect(opsFr[key], key).toBeTruthy();
      expect(Object.hasOwn(en, key) || Object.hasOwn(messagesEn, key) || Object.hasOwn(billingEn, key), key).toBe(false);
    }
    for (const key of Object.keys(queueEn) as (keyof typeof queueEn)[]) {
      expect(queueFr[key], key).toBeTruthy();
      expect([en, messagesEn, billingEn, opsEn].some((file) => Object.hasOwn(file, key)), key).toBe(false);
    }
    expect(Object.keys(queueFr).sort()).toEqual(Object.keys(queueEn).sort());
    for (const key of Object.keys(stockEn) as (keyof typeof stockEn)[]) {
      expect(stockFr[key], key).toBeTruthy();
      expect([en, messagesEn, billingEn, opsEn, queueEn].some((file) => Object.hasOwn(file, key)), key).toBe(false);
    }
    expect(Object.keys(stockFr).sort()).toEqual(Object.keys(stockEn).sort());
    for (const key of Object.keys(importsEn) as (keyof typeof importsEn)[]) {
      expect(importsFr[key], key).toBeTruthy();
      expect([en, messagesEn, billingEn, opsEn, queueEn, stockEn].some((file) => Object.hasOwn(file, key)), key).toBe(false);
    }
    expect(Object.keys(importsFr).sort()).toEqual(Object.keys(importsEn).sort());
    for (const key of Object.keys(fhirEn) as (keyof typeof fhirEn)[]) {
      expect(fhirFr[key], key).toBeTruthy();
      expect([en, messagesEn, billingEn, opsEn, queueEn, stockEn, importsEn].some((file) => Object.hasOwn(file, key)), key).toBe(false);
    }
    expect(Object.keys(fhirFr).sort()).toEqual(Object.keys(fhirEn).sort());
    for (const key of Object.keys(dhis2En) as (keyof typeof dhis2En)[]) {
      expect(dhis2Fr[key], key).toBeTruthy();
      expect([en, messagesEn, billingEn, opsEn, queueEn, stockEn, importsEn, fhirEn].some((file) => Object.hasOwn(file, key)), key).toBe(false);
    }
    expect(Object.keys(dhis2Fr).sort()).toEqual(Object.keys(dhis2En).sort());
    for (const key of Object.keys(financeEn) as (keyof typeof financeEn)[]) {
      expect(financeFr[key], key).toBeTruthy();
      expect([en, messagesEn, billingEn, opsEn, queueEn, stockEn, importsEn, fhirEn, dhis2En].some((file) => Object.hasOwn(file, key)), key).toBe(false);
    }
    expect(Object.keys(financeFr).sort()).toEqual(Object.keys(financeEn).sort());
    for (const key of Object.keys(homeEn) as (keyof typeof homeEn)[]) {
      expect(homeFr[key], key).toBeTruthy();
      expect([en, messagesEn, billingEn, opsEn, queueEn, stockEn, importsEn, fhirEn, dhis2En, financeEn, errorsEn].some((file) => Object.hasOwn(file, key)), key).toBe(false);
    }
    expect(Object.keys(homeFr).sort()).toEqual(Object.keys(homeEn).sort());
    for (const key of Object.keys(errorsEn) as (keyof typeof errorsEn)[]) {
      expect(errorsFr[key], key).toBeTruthy();
      expect([en, messagesEn, billingEn, opsEn, queueEn, stockEn, importsEn, fhirEn, dhis2En, financeEn].some((file) => Object.hasOwn(file, key)), key).toBe(false);
    }
    expect(Object.keys(errorsFr).sort()).toEqual(Object.keys(errorsEn).sort());
  });
});
