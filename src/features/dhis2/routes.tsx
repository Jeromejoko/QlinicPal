import { Route, Routes } from "react-router";
import { AreaTexts } from "@/components/AreaTexts";
import { FormEditorPage } from "./FormEditorPage";
import { GovReportingSettingsPage } from "./GovReportingSettingsPage";
import { GovReportPage } from "./GovReportPage";
import { GovReportsPage } from "./GovReportsPage";

/** 11.12: the government reporting screens, under /settings/government/* and /reports/government/* (one screen file, TD-201). */
export function GovRoutes({ part }: { part: "settings" | "reports" }) {
  return (
    <AreaTexts areas={["ops", "dhis2"]}>
      {part === "settings" ? (
        <Routes>
          <Route index element={<GovReportingSettingsPage />} />
          <Route path="forms/:formId" element={<FormEditorPage />} />
        </Routes>
      ) : (
        <Routes>
          <Route index element={<GovReportsPage />} />
          <Route path=":reportId" element={<GovReportPage />} />
        </Routes>
      )}
    </AreaTexts>
  );
}
