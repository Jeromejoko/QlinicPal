import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import App from "./App";
import { startErrorReporting } from "./lib/error-sink";
import { initialLocale, loadLocale } from "./lib/i18n";
import { I18nProvider } from "./lib/i18n/I18nProvider";
import "./index.css";

startErrorReporting();

// Start fetching the language at once, alongside the rest of the start-up (10.07).
void loadLocale(initialLocale()).catch(() => undefined);

const root = document.getElementById("root");
if (!root) throw new Error("Root element not found");

createRoot(root).render(
  <StrictMode>
    <I18nProvider>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </I18nProvider>
  </StrictMode>,
);
