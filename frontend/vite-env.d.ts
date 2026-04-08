/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_REALTIMEKIT_AUTH_TOKEN?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
