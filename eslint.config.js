const js = require("@eslint/js");
const globals = require("globals");
const tsParser = require("@typescript-eslint/parser");
const tsPlugin = require("@typescript-eslint/eslint-plugin");

// Import-boundary rule: a module may import only its own layer or layers
// BELOW it:
//   foundation < text < sources < store < publish < api
// `src/index.ts` (plugin entry) sits above all of them, so no layer imports
// it. Patterns for directories that do not exist yet are inert until they
// are created.
const LAYERS = ["foundation", "text", "sources", "store", "publish", "api"];
// `..` from a layer directory, or a path ending in `index`, is the plugin entry.
const ENTRY = {
  regex: "^(\\.\\./)*\\.\\.$|(^|/)index(\\.[jt]s)?$",
  message: "src/index.ts is the plugin entry; no layer imports it"
};

const layerBoundaries = LAYERS.map((layer, i) => ({
  files: [`src/${layer}/**/*.ts`],
  rules: {
    "no-restricted-imports": [
      "error",
      {
        patterns: [
          ...(i + 1 < LAYERS.length
            ? [{ group: LAYERS.slice(i + 1).map((above) => `**/${above}/**`) }]
            : []),
          ENTRY
        ]
      }
    ]
  }
}));

module.exports = [
  {
    ignores: ["public/vendor/**", "coverage/**", "lib/**", "fixtures/**", ".claude/worktrees/**"]
  },
  js.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      globals: {
        ...globals.es2021,
        ...globals.node,
        ...globals.jest
      }
    },
    rules: {
      // Error prevention
      "no-unused-vars": ["warn", { argsIgnorePattern: "^_" }],
      "no-console": ["warn", { allow: ["warn", "error"] }],
      "no-prototype-builtins": "error",
      eqeqeq: ["error", "always"],
      "no-var": "error",
      "prefer-const": "error",

      // Security
      "no-eval": "error",
      "no-implied-eval": "error",

      // Best practices
      curly: ["error", "all"],
      "no-throw-literal": "error",
      "require-await": "warn"
    }
  },
  {
    files: ["__tests__/**/*.{js,ts}", "**/*.test.{js,ts}", "**/*.spec.{js,ts}"],
    rules: {
      "no-console": "off",
      "require-await": "off"
    }
  },
  {
    files: ["__tests__/benchmarks/**/*.{js,ts}", "scripts/**/*.js"],
    rules: {
      "no-console": "off"
    }
  },
  // ── Extension pages ─────────────────────────────────────────────────────
  // The pages are ES modules in the browser.
  {
    files: ["public/**/*.js"],
    languageOptions: {
      globals: { ...globals.browser }
    }
  },
  // ── TypeScript sources ──────────────────────────────────────────────────
  // Type-aware concerns (unused vars, undefined names) are owned by
  // `tsc --noEmit` (check:ts), so the corresponding lint rules are off to
  // avoid double-reporting / false positives on TS syntax. Formatting is
  // owned by Prettier.
  {
    files: ["**/*.ts"],
    languageOptions: {
      parser: tsParser
    },
    plugins: {
      "@typescript-eslint": tsPlugin
    },
    rules: {
      "no-unused-vars": "off",
      "no-undef": "off",
      "no-redeclare": "off"
    }
  },
  // ── Module guardrails ───────────────────────────────────────────────────
  // Small, single-purpose modules. The text parsers and the merge must stay
  // readable enough to review for safety.
  {
    files: ["src/**/*.ts"],
    rules: {
      "max-lines": ["warn", { max: 400, skipBlankLines: true, skipComments: true }],
      "max-lines-per-function": ["warn", { max: 80, skipBlankLines: true, skipComments: true }],
      "max-statements": ["warn", 30],
      complexity: ["warn", 15],
      // Date.UTC reads a year from 0 to 99 as 1900 to 1999, so a date written in
      // those years is moved by 1900 years. Build dates with setUTCFullYear or parseIso.
      "no-restricted-properties": [
        "error",
        {
          object: "Date",
          property: "UTC",
          message: "Date.UTC moves years 0 to 99 to 1900 to 1999: use setUTCFullYear or parseIso."
        }
      ],
      // Fetched text decides how long these arrays are. Spread into a call,
      // past about 100 000 elements, they throw RangeError and the whole read
      // is lost; append in a loop and fold with reduce instead.
      "no-restricted-syntax": [
        "error",
        {
          selector: "CallExpression > SpreadElement",
          message: "Do not spread an array into a call's arguments: append in a loop or use reduce."
        },
        {
          selector: "NewExpression > SpreadElement",
          message: "Do not spread an array into a call's arguments: append in a loop or use reduce."
        }
      ]
    }
  },
  ...layerBoundaries
];
