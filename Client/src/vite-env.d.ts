/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_BASE_URL: string;
  readonly VITE_WS_BASE_URL: string;
  /** "1" routes /editor-spike in a production build (e2e perf harness only). */
  readonly VITE_EDITOR_SPIKE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
