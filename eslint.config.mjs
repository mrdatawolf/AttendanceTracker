import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";

export default defineConfig([
  ...nextVitals,
  {
    // Pre-existing violations surfaced when lint was restored after the Next 16
    // upgrade. Kept visible as warnings until the code is cleaned up.
    rules: {
      "react-hooks/set-state-in-effect": "warn",
      "react-hooks/immutability": "warn",
      "react-hooks/preserve-manual-memoization": "warn",
      "react/no-unescaped-entities": "warn",
    },
  },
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
