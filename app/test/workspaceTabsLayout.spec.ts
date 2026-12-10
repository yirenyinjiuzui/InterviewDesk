import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('keeps the workspace navigation wrap-capable as review actions are added', () => {
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  const rule = css.match(/\.workspace-tabs\s*\{([^}]+)\}/)?.[1] ?? '';
  expect(rule).toMatch(/display\s*:\s*flex\s*;/);
  expect(rule).toMatch(/flex-wrap\s*:\s*wrap\s*;/);
  expect(rule).toMatch(/min-width\s*:\s*0\s*;/);
  expect(rule).not.toMatch(/overflow-x\s*:\s*(?:hidden|scroll|auto)/);
});
