import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const queryMessage = "Move Supabase reads to lib/queries and writes to app/actions.";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    files: ["next.config.ts", "proxy.ts", "app/**/{layout,page,route}.{ts,tsx}"],
    languageOptions: { parserOptions: { projectService: true } },
    rules: { "@typescript-eslint/no-deprecated": "error" },
  },
  {
    files: ["{app,components,lib}/**/*.{js,jsx,ts,tsx}"],
    ignores: ["lib/supabase/**", "**/*.test.*"],
    rules: {
      "@typescript-eslint/no-restricted-imports": ["error", {
        paths: ["@supabase/ssr", "@supabase/supabase-js"].map(name => ({
          name,
          importNames: ["createBrowserClient", "createServerClient", "createClient", "SupabaseClient"],
          allowTypeImports: true,
          message: "Use the appropriate client from @/lib/supabase.",
        })),
      }],
    },
  },
  {
    files: ["{app,components}/**/*.{js,jsx,ts,tsx}"],
    ignores: ["app/actions/**/*.{js,ts}", "app/**/route.{js,ts}", "**/*.test.*"],
    rules: {
      "no-restricted-syntax": ["error", {
        selector: "CallExpression[callee.property.name=rpc]",
        message: queryMessage,
      }, {
        selector: "CallExpression[callee.property.name=from]" +
          "[callee.object.property.name!=storage]" +
          ":not([callee.object.name=/^(Array|Buffer|Uint8Array)$/])",
        message: queryMessage,
      }, {
        // esquery needs an escaped slash inside a selector regex.
        selector: String.raw`:matches(ImportDeclaration, ImportExpression)[source.value=/supabase\u002Fadmin(\.ts)?$/]`,
        message: "Keep the service-role client out of pages and components.",
      }],
    },
  },
  {
    files: ["lib/queries/**/*.{js,ts}", "lib/*-queries.{js,ts}"],
    ignores: ["**/*.test.*"],
    rules: {
      "no-restricted-syntax": ["error", {
        selector: "CallExpression[callee.object.callee.property.name=from]" +
          "[callee.property.name=/^(insert|upsert|update|delete)$/]",
        message: "Move Supabase writes to app/actions.",
      }],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
