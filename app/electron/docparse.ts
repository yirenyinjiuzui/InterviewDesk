/**
 * Deterministic document→text extraction for session material (resume / JD).
 * NO LLM / function calling — parsing is a pure I/O task and the main answer
 * path is latency-first (HANDOFF §5 P0-2). Scanned/image-only PDFs have no
 * text layer and yield '' — the renderer surfaces that as a warning.
 */
import { readFileSync } from 'fs';
import { basename, extname } from 'path';

/** extensions offered in the pick dialog (parse support below must match) */
export const DOC_EXTENSIONS = ['md', 'markdown', 'txt', 'docx', 'pdf'];

/** collapse parser artifacts: CRLF, trailing spaces, 3+ consecutive newlines */
export function normalizeDocText(t: string): string {
  return t
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export async function extractDocText(filePath: string): Promise<string> {
  const ext = extname(filePath).toLowerCase();
  if (ext === '.docx') {
    const mod: any = await import('mammoth');
    const mammoth = mod.default ?? mod;
    const r = await mammoth.extractRawText({ path: filePath });
    return normalizeDocText(r.value ?? '');
  }
  if (ext === '.pdf') {
    // Report a missing or unreadable selection before loading the native parser.
    const data = new Uint8Array(readFileSync(filePath));
    const mod: any = await import('pdf-parse');
    const PDFParse = mod.PDFParse ?? mod.default?.PDFParse;
    const parser = new PDFParse({ data });
    try {
      const r = await parser.getText({ pageJoiner: '' });
      return normalizeDocText(r.text ?? '');
    } finally {
      await parser.destroy();
    }
  }
  // Windows PowerShell and Notepad can save text as BOM-marked UTF-16.
  // Decode the declared byte order before normalization; ordinary UTF-8 stays unchanged.
  const bytes = readFileSync(filePath);
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
    : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  try {
    const decoded = new TextDecoder(encoding, { fatal: true }).decode(bytes);
    // NUL is valid UTF-8, so fatal decoding alone accepts many BOM-less
    // UTF-16 or binary files as garbled material. Do not guess the encoding
    // or silently discard bytes; ask the user to re-save as declared text.
    if (decoded.includes('\u0000')) throw new Error('NUL in decoded text');
    return normalizeDocText(decoded);
  } catch {
    throw new TextEncodingError('无法识别文本编码，请另存为 UTF-8 或带 BOM 的 UTF-16 后重试。 / Unsupported or damaged text encoding. Save as UTF-8 or BOM-marked UTF-16 and retry.');
  }
}

class TextEncodingError extends Error {}

/** File chooser cancellation is handled by the caller. A selected file that
 * fails to parse must reject so the materials panel can display the error. */
export async function readPickedDocument(filePath: string): Promise<{ name: string; text: string; chars: number }> {
  try {
    const text = await extractDocText(filePath);
    return { name: basename(filePath), text, chars: text.length };
  } catch (error) {
    if (error instanceof TextEncodingError) throw error;
    // Do not surface parser internals or local absolute paths in the UI.
    throw new Error('无法读取文件，请检查文件是否完好并换用支持的格式。 / Cannot read file. Check that it is intact and use a supported format.');
  }
}
