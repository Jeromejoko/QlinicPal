# 0001 — Report exports are made in the browser, without a library

- **Status:** accepted (pending owner review in the 09.14 pull request)
- **Context:** 09.14 asks for PDF and Excel exports of the reports. docs/02 keeps dependencies few and reviewed, the
  app must work on low bandwidth, and the reports are already computed by the server for the screen. A PDF library
  (e.g. jsPDF, pdfmake) or an Excel library (e.g. SheetJS, ExcelJS) would add 300-900 kB and a dependency to review.
- **Decision:**
  - **PDF:** the browser's print window, with a print layout (header with clinic, report, period, site and date;
    menu, buttons and filters hidden). Every current browser offers "Save as PDF" there. Receipts, prescriptions and lab
    reports already print this way.
  - **Excel:** a small .xlsx writer in `src/features/reports/xlsx.ts` (Office Open XML, stored zip, inline strings),
    about 150 lines, unit tested.
  - The server records each export in the audit log (`record_report_export`) before the file is made. The figures
    themselves come from the report commands, which already check who may read them.
- **Consequences:** no new dependency and nothing extra to download. The PDF look depends a little on the browser
  (margins, page breaks), and the person must choose "Save as PDF" in the print window. The Excel files have no
  formatting beyond a bold header row. If richer files are needed later (charts, styles, server-made PDFs sent by
  e-mail), this decision can be replaced by a server-side export.
