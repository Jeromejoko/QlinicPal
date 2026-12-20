/**
 * The signed-in clinic's country (organizations.country_code), set when the clinic loads (TD-241). Kept apart from
 * `phone.ts` so the first screen does not download the phone rules.
 */
let clinicCountry = "CM";
export const setClinicCountry = (countryCode: string | null | undefined) => {
  clinicCountry = countryCode || "CM";
};
export const getClinicCountry = () => clinicCountry;
