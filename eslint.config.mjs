import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';

// Flat config for touched-file linting (issue #60 item 2).
// Deliberately narrow: rules that catch real defects without forcing a
// repository-wide rewrite. Formatting is Prettier's job; see .prettierrc.json.
const generatedAndVendored = [
  'node_modules/**',
  'dist/**',
  'coverage/**',
  'releases/**',
  'queue/**',
  'narration/**',
  'android/**',
  'client/vendor/**',
  '**/*.min.js',
  '**/*.bundle.js',
  'scripts/canvas-studio/**',
];

export default tseslint.config(
  { ignores: generatedAndVendored },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,js,mjs,cjs}'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: { ...globals.node, ...globals.browser },
    },
    rules: {
      'no-unused-vars': 'off',
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' },
      ],
      '@typescript-eslint/no-explicit-any': 'warn',
      'no-empty': ['warn', { allowEmptyCatch: true }],
      'no-console': 'off',
      eqeqeq: ['warn', 'smart'],
      'prefer-const': 'warn',
    },
  },
  {
    files: ['tests/**/*.{ts,js}'],
    rules: {
      // Test fixtures legitimately build malformed inputs on purpose.
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },
);
