import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { detectDefaultUiLocale, I18nProvider } from "./i18n";
import "./index.css";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary>
      <I18nProvider initialLocale={detectDefaultUiLocale()}>
        <App />
      </I18nProvider>
    </ErrorBoundary>
  </React.StrictMode>
);
