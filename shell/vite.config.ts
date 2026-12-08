import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
import {
  assertLocalShellEnvironment,
  readDevelopmentRegistry,
} from "../worker/src/deploymentEnvironment";

const root = resolve(import.meta.dirname, "..");
export default defineConfig(({ command, mode }) => {
  const env = { ...loadEnv(mode, root, ""), ...process.env };
  const environment =
    env.SOFTBOX_RELEASE_ENVIRONMENT ?? env.SOFTBOX_ENVIRONMENT ?? mode;
  const favicon = environment === "staging" ? "staging" : "production";
  if (command === "serve") {
    assertLocalShellEnvironment(
      env,
      readDevelopmentRegistry(root),
    );
  }
  return {
    root: resolve(import.meta.dirname),
    envDir: root,
    plugins: [
      react(),
      {
        name: "softbox-favicon",
        transformIndexHtml() {
          return [{
            tag: "link",
            attrs: {
              rel: "icon",
              type: "image/png",
              href: `/favicons/softbox-favicon-${favicon}.png`,
            },
            injectTo: "head",
          }];
        },
      },
    ],
    publicDir: resolve(root, "public"),
    server: {
      port: 4173,
      host: "127.0.0.1",
      strictPort: true,
      ...(process.env.SOFTBOX_LOCAL_DEV === "1" ? {
        proxy: Object.fromEntries(["/artifacts", "/__softbox", "/healthz"].map(path => [path, {
          target: "http://127.0.0.1:4174",
        }])),
      } : {}),
      watch: { ignored: ["**/apps/**", "**/.tmp/**"] },
    },
    build: { outDir: resolve(root, "dist-shell"), emptyOutDir: true },
    resolve: {
      alias: {
        "@shell": resolve(import.meta.dirname, "src"),
        "@shared": resolve(root, "worker/src/shared"),
      },
    },
  };
});
