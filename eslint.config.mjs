import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";

export default defineConfig([
  ...nextVitals,
  globalIgnores([
    ".next/**",
    "build/**",
    "dist-electron/**",
    "dist-server/**",
    "distribute/**",
    "temp-server-build/**",
    ".node-portable/**",
    "public/vendor/**",
    "next-env.d.ts",
  ]),
]);
