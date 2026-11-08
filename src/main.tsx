import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./styles.css";
import { recordFailure } from "./lib/diagnostics";
window.addEventListener("error", () => recordFailure("unhandled-error"));
window.addEventListener("unhandledrejection", () =>
  recordFailure("unhandled-promise"),
);

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
