import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Playground } from "./Playground.tsx";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Playground />
  </StrictMode>,
);
