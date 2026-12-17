import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { readPickedDocument } from '../electron/docparse';

const { loadPdf } = vi.hoisted(() => ({ loadPdf: vi.fn() }));
vi.mock('pdf-parse', () => {
  loadPdf();
  return { PDFParse: class {} };
});

it('reports a selected PDF that disappeared without initializing the native PDF parser', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-missing-pdf-'));
  try {
    const unavailable = join(dir, '虚构岗位.pdf');
    const error = await readPickedDocument(unavailable).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('无法读取文件');
    expect((error as Error).message).not.toContain(dir);
    expect(loadPdf).not.toHaveBeenCalled();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
