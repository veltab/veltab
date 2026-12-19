import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@veltab/ui/globals.css";
import "@veltab/console/console.css";
import App from "./App";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
