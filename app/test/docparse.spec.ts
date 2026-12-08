import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { DOC_EXTENSIONS, extractDocText, normalizeDocText, readPickedDocument } from '../electron/docparse';

const FIX = join(__dirname, 'fixtures');

describe('extractDocText (deterministic resume/JD parsing)', () => {
  // mammoth/pdf-parse cold-load can exceed vitest default; observed 43 s+ on slow GitHub Windows runners
  it('reads a .docx via mammoth (zh + en)', { timeout: 120_000 }, async () => {
    const text = await extractDocText(join(FIX, 'sample.docx'));
    expect(text).toContain('Docx fixture resume');
    expect(text).toContain('项目经历：实时转录 whisper DirectML');
  });

  it('reads a .pdf via pdf-parse without page-number artifacts', { timeout: 120_000 }, async () => {
    const text = await extractDocText(join(FIX, 'sample.pdf'));
    expect(text).toContain('Resume PDF fixture: Python and SQL');
    expect(text).not.toContain('-- 1 of 1 --');
  });

  it('reads plain .md/.txt as utf8', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mc-doc-'));
    const p = join(dir, 'kb.md');
    writeFileSync(p, '# 简历\n\n项目：MeetingCopilot', 'utf8');
    expect(await extractDocText(p)).toBe('# 简历\n\n项目：MeetingCopilot');
  });

  it('reads Windows Unicode text files with UTF-16 LE/BE BOMs and preserves bilingual content', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mc-doc-encoding-'));
    try {
      const expected = '# 简历 / Resume\n项目：Python 研究 🚀';
      const text = expected.replace('\n', '\r\n') + '  \r\n';
      const little = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
      const big = Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(text, 'utf16le').swap16()]);
      const utf8 = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')]);
      for (const [name, bytes] of [['resume.txt', little], ['role.txt', big], ['notes.md', utf8]] as const) {
        const file = join(dir, name);
        writeFileSync(file, bytes);
        expect(await extractDocText(file)).toBe(expected);
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('rejects invalid text encoding instead of silently importing replacement characters', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mc-doc-invalid-'));
    try {
      const original = join(dir, 'valid.txt');
      writeFileSync(original, 'Synthetic text with literal \uFFFD and 中文', 'utf8');
      expect(await extractDocText(original)).toBe('Synthetic text with literal \uFFFD and 中文');
      for (const [name, bytes] of [
        ['legacy.txt', [0xd6, 0xd0, 0xce, 0xc4]],
        ['truncated-le.md', [0xff, 0xfe, 0x61]],
        ['truncated-be.txt', [0xfe, 0xff, 0x61]],
      ] as const) {
        const file = join(dir, name);
        writeFileSync(file, Buffer.from(bytes));
        await expect(extractDocText(file)).rejects.toThrow(/UTF-8/);
        await expect(readPickedDocument(file)).rejects.toThrow(/UTF-8/);
      }
      expect(await readPickedDocument(original)).toEqual({ name: 'valid.txt', text: 'Synthetic text with literal \uFFFD and 中文', chars: 'Synthetic text with literal \uFFFD and 中文'.length });
      const missing = join(dir, 'missing.pdf');
      await expect(readPickedDocument(missing)).rejects.toThrow(/无法读取文件/);
      await expect(readPickedDocument(missing)).rejects.not.toThrow(dir);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('rejects NUL-containing text rather than importing garbled BOM-less UTF-16 or binary content', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mc-doc-nul-'));
    try {
      const plain = 'Synthetic resume / Python';
      for (const [name, bytes] of [
        ['no-bom-le.txt', Buffer.from(plain, 'utf16le')],
        ['no-bom-be.md', Buffer.from(plain, 'utf16le').swap16()],
        ['binary.txt', Buffer.from([0x61, 0, 0x62, 0])],
        ['utf32le.txt', Buffer.from([0xff, 0xfe, 0, 0, 0x41, 0, 0, 0])],
      ] as const) {
        const file = join(dir, name);
        writeFileSync(file, bytes);
        await expect(readPickedDocument(file)).rejects.toThrow(/UTF-8/);
      }
      const valid = join(dir, 'valid.txt');
      writeFileSync(valid, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(plain, 'utf16le')]));
      expect((await readPickedDocument(valid)).text).toBe(plain);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('advertised extensions match parse support', () => {
    expect(DOC_EXTENSIONS).toEqual(['md', 'markdown', 'txt', 'docx', 'pdf']);
  });
});

describe('normalizeDocText', () => {
  it('collapses CRLF, trailing spaces and 3+ newlines', () => {
    expect(normalizeDocText('a  \r\n\r\n\r\n\r\nb\t\n')).toBe('a\n\nb');
  });
  it('empty input (scanned pdf) stays empty', () => {
    expect(normalizeDocText('  \n \n')).toBe('');
  });
});
