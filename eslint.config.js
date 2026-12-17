import js from '@eslint/js';
import ts from 'typescript-eslint';
import hooks from 'eslint-plugin-react-hooks';

// Coding rules checked on every push. Aim: catch real mistakes, not argue about style.
export default ts.config(
  { ignores: ['**/dist/**', '**/node_modules/**', 'web/**', 'tests/mock_supabase.js'] },
  js.configs.recommended,
  ...ts.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    plugins: { 'react-hooks': hooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      '@typescript-eslint/no-explicit-any': 'off', // database rows are loosely typed until types are generated from Supabase
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-console': ['error', { allow: ['error'] }],
    },
  },
  { files: ['api/src/index.ts', 'api/src/lib/log.ts', 'api/test/**'], rules: { 'no-console': 'off' } },
);
