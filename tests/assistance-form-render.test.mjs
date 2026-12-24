// Run using: node --test tests/assistance-form-render.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const require = createRequire(import.meta.url);
const source = readFileSync(new URL('../components/AssistanceRegistrationForm.tsx', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
});
const module = { exports: {} };
// Render the real component, substituting only the external Turnstile script loader.
new Function('require', 'module', 'exports', outputText)(
  specifier => specifier === 'next/script' ? () => null : require(specifier), module, module.exports,
);
const Form = module.exports.default;
test('the initial assistance form renders no required child controls', () => {
  const html = renderToStaticMarkup(React.createElement(Form));
  assert.match(html, /إذا لم يكن لديك أبناء، يمكنك ترك هذا القسم فارغًا/);
  assert.match(html, /إضافة ابن\/ابنة/);
  assert.doesNotMatch(html, /الابن\/الابنة 1/);
  assert.doesNotMatch(html, /<input(?=[^>]*\brequired="")[^>]*\bvalue=""[^>]*>/);
  assert.match(html, /name="fullName"/);
  assert.match(html, /name="consent"/);
  assert.match(html, /class="cf-turnstile"/);
});

test('form only reports success for explicit confirmed persistence and avoids website autofill trap', () => {
  const html = renderToStaticMarkup(React.createElement(Form));
  assert.match(html, /name="submissionCheck"/);
  assert.doesNotMatch(html, /name="website"/);
  assert.match(source, /!response.ok \|\| result.confirmed !== true/);
});
