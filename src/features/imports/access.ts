/** 02.12 phase 2: who sees Settings → Import patients (the server checks again in every command). */
export const canImportBulk = (permissions: Set<string> | undefined) =>
  !!permissions && ["patient.import_bulk", "patient.create", "patient.read"].every((p) => permissions.has(p));
