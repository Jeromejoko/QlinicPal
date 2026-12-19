/** 11.12: government reports (forms, monthly reports, files) are for the owner and clinic admins. */
export const canManageGovReports = (p: Set<string> | undefined) => p?.has("report.government.manage") ?? false;
