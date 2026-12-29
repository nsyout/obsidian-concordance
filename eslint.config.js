import { defineConfig, globalIgnores } from "eslint/config";
import eslintConfigPrettier from "eslint-config-prettier";
import obsidianmd from "eslint-plugin-obsidianmd";

// The recommended config already relaxes the in-Obsidian rules for tests
// (src/**/*.test.ts, test/), tool configs (eslint.config.*, vitest.config.*,
// esbuild.*, version-bump.*) and scripts/, the same paths the community
// directory's scanner skips. So it is used as published, not re-targeted at
// src/: re-targeting moved its test-file overrides, which switch type-checked
// rules off, onto all of src/.
export default defineConfig([
  // test-vault is fixture data, including any plugin build installed into it
  globalIgnores(["main.js", "node_modules/**", "test-vault/**"]),
  ...obsidianmd.configs.recommended,
  eslintConfigPrettier,
  {
    // No `files`: typed linting has to reach every TypeScript and JavaScript
    // file the recommended config checks. The files below are in no
    // tsconfig.json, so they are linted with default compiler options.
    languageOptions: {
      parserOptions: {
        projectService: {
          allowDefaultProject: [
            "eslint.config.js",
            "esbuild.config.mjs",
            "version-bump.mjs",
            "vitest.config.ts",
            "scripts/*.mjs",
          ],
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    files: ["src/**/*.ts"],
    rules: {
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/no-floating-promises": "error",
      // "Concordance" is the plugin's name, so it stays capitalised wherever it
      // appears in UI prose. Without this the rule reads it as a stray capital.
      // ignoreRegex skips multi-line strings: the only ones we have are
      // newline-delimited example lists in textarea placeholders, which are
      // sample folder and search terms rather than sentences. The rule is off
      // in the recommended config from 0.5.0, so this turns it on.
      "obsidianmd/ui/sentence-case": ["warn", { brands: ["Concordance"], ignoreRegex: ["\\n"] }],
    },
  },
]);
