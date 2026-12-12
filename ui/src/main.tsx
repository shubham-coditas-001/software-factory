import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { SunsetProvider, Toaster } from "@coditas-ai/sunset-ui"
import "@coditas-ai/sunset-ui/styles.css"
import "@coditas-ai/sunset-ui/base.css"
import "./app.css"
import { App } from "./App"

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <SunsetProvider theme="light">
      <App />
      <Toaster />
    </SunsetProvider>
  </StrictMode>,
)
