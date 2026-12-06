const globals = require('globals');
const google = require('eslint-config-google');
const {builtinRules} = require('eslint/use-at-your-own-risk');

// eslint-config-google still lists rules that ESLint 10 removed
// (e.g. valid-jsdoc, require-jsdoc); keep only rules ESLint knows about.
const rules = Object.fromEntries(
    Object.entries(google.rules).filter(([name]) => builtinRules.has(name)),
);

module.exports = [
  {ignores: ['node_modules/**', 'examples/**', '.superpowers/**']},
  {
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: {...globals.node},
    },
    rules,
  },
  {
    files: ['test/**/*.js'],
    languageOptions: {globals: {...globals.mocha}},
  },
];
