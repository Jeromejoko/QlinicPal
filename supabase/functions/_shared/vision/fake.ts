// The fake page reader: sends nothing anywhere and returns the same synthetic rows for every page, for development,
// tests and demos. One row is read with low confidence and an illegible phone, so the review screen has something to flag.
import type { PageImage, PageReader, ReadResult } from "./provider.ts";

export function fakeReader(): PageReader {
  return {
    name: "fake",
    model: "fake",
    read(page: PageImage): Promise<ReadResult> {
      if (!page.data) return Promise.resolve({ ok: false, errorCode: "UNREADABLE" });
      return Promise.resolve({
        ok: true, model: "fake", inputTokens: 0, outputTokens: 0,
        rows: [
          {
            record: { family_name: "Exemple", given_names: "Synthétique Un", sex: "female", estimated_age_years: 34,
              legacy_register_number: "F-001", first_visit_on: "2016-03-01", first_visit_approximate: true },
            confidence: { family_name: 0.96, given_names: 0.93, sex: 0.99, estimated_age_years: 0.9,
              legacy_register_number: 0.95, first_visit_on: 0.7, first_visit_approximate: 0.7 },
            illegible: [],
          },
          {
            record: { family_name: "Exemple", given_names: "Synthétique Deux", sex: "male", estimated_age_years: 51,
              legacy_register_number: "F-002", key_diagnoses: ["hypertension"], other_conditions: ["Goitre"] },
            confidence: { family_name: 0.62, given_names: 0.41, sex: 0.97, estimated_age_years: 0.55,
              legacy_register_number: 0.88, key_diagnoses: 0.6, other_conditions: 0.6 },
            illegible: ["phone"],
          },
        ],
      });
    },
  };
}
