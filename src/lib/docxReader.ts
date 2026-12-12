/**
 * 100% Browser-local document text extractor (.docx, .txt, .md, .csv, .json)
 * Parses .docx ZIP archive directly in memory using Web Streams DecompressionStream('deflate-raw')
 * — zero server upload, zero heavy third-party zip libraries.
 *
 * Security hardening (aligned with legal-writing-deai v0.3.2):
 * - Enforces file-size (30 MB), inflated XML (20 MB), and ZIP entry-count (2,000) budgets.
 * - Supports ZIP64 EOCD Locator / ZIP64 EOCD / ZIP64 extra fields under the same budgets.
 * - Scans all central directory entries and rejects duplicate or OPC ASCII-case-colliding names.
 * - Validates central directory, local header, and data slice bounds before reading or inflating.
 */

export interface DocxImportLimits {
  maxFileBytes?: number;
  maxXmlBytes?: number;
  maxEntries?: number;
}

const MAX_IMPORT_FILE_BYTES = 30 * 1024 * 1024;
const MAX_DOCX_XML_BYTES = 20 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 2000;
const MAX_XML_DEPTH = 256;

function readUint16LE(view: DataView, offset: number): number {
  return view.getUint16(offset, true);
}

function readUint32LE(view: DataView, offset: number): number {
  return view.getUint32(offset, true);
}

function readUint64LEChecked(view: DataView, offset: number): number {
  const lo = view.getUint32(offset, true);
  const hi = view.getUint32(offset + 4, true);
  if (hi > 0x1fffff) {
    throw new Error('ZIP64 字段超出安全整数上限（文件可能已损坏）');
  }
  return hi * 4294967296 + lo;
}

function opcAsciiLower(name: string): string {
  return name.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
}

async function inflateRawBytesBounded(compressed: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('当前浏览器版本较低，暂不支持本地解析 .docx，请直接复制粘贴文本');
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const writePromise = (async () => {
    try {
      await writer.write(compressed as BufferSource);
      await writer.close();
    } catch (err) {
      try {
        await writer.abort(err);
      } catch {
        // Ignore secondary abort errors when reader already cancelled
      }
      throw err;
    }
  })();
  // Avoid unhandled rejection if reader aborts early due to size cap
  writePromise.catch(() => {});

  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let abortedForLimit = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength) {
        total += value.byteLength;
        if (total > maxBytes) {
          abortedForLimit = true;
          await reader.cancel();
          throw new Error(`word/document.xml 解压体积超过安全上限（${maxBytes} 字节），已中止读取`);
        }
        chunks.push(value);
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
  if (!abortedForLimit) {
    await writePromise;
  }

  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  return out;
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    })
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function normalizeExtractedWhitespace(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function extractXmlTextFromWordDocument(xml: string): string {
  if (typeof DOMParser !== 'undefined') {
    try {
      const doc = new DOMParser().parseFromString(xml, 'text/xml');
      const hasParserError =
        doc.getElementsByTagName('parsererror').length > 0 ||
        doc.getElementsByTagNameNS('*', 'parsererror').length > 0;

      if (!hasParserError && doc.documentElement) {
        const parts: string[] = [];
        const walk = (node: Node, depth: number) => {
          if (depth > MAX_XML_DEPTH || node.nodeType !== 1) return; // Element nodes only, depth-bounded
          const el = node as Element;
          const local = (el.localName || el.nodeName.replace(/^[^:]+:/, '')).toLowerCase();

          // Skip Word tracked-changes deletions, field codes, and style/property metadata
          if (
            local === 'del' ||
            local === 'deltext' ||
            local === 'instrtext' ||
            local === 'fldchar' ||
            local === 'ppr' ||
            local === 'rpr' ||
            local === 'tblpr' ||
            local === 'tcpr' ||
            local === 'sectpr'
          ) {
            return;
          }

          if (local === 't') {
            parts.push(el.textContent || '');
            return;
          }
          if (local === 'tab') {
            parts.push('\t');
            return;
          }
          if (local === 'br' || local === 'cr') {
            parts.push('\n');
            return;
          }

          for (let child = el.firstChild; child; child = child.nextSibling) {
            walk(child, depth + 1);
          }

          if (local === 'tc') {
            // Separate adjacent table cells cleanly on the same row
            if (parts.length > 0 && parts[parts.length - 1] === '\n') {
              parts.pop();
            }
            parts.push('\t');
          } else if (local === 'p' || local === 'tr') {
            parts.push('\n');
          }
        };

        walk(doc.documentElement, 0);
        const extracted = normalizeExtractedWhitespace(parts.join(''));
        if (extracted) {
          return extracted;
        }
      }
    } catch {
      // Fall through cleanly to resilient tag-based extractor below
    }
  }

  // Resilient fallback for Node.js or malformed third-party Word XML
  const cleaned = xml
    .replace(/<w:del\b[\s\S]*?<\/w:del>/g, '')
    .replace(/<w:instrText\b[\s\S]*?<\/w:instrText>/g, '')
    .replace(/<w:tab[^>]*\/>/g, '\t')
    .replace(/<w:(?:br|cr)[^>]*\/>/g, '\n')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<\/w:tc>/g, '\t')
    .replace(/<\/w:tr>/g, '\n')
    .replace(/<[^>]+>/g, '');

  return normalizeExtractedWhitespace(decodeXmlEntities(cleaned));
}

export async function extractLocalDocumentText(file: File, limits?: DocxImportLimits): Promise<string> {
  const maxFile = limits?.maxFileBytes ?? MAX_IMPORT_FILE_BYTES;
  const maxXml = limits?.maxXmlBytes ?? MAX_DOCX_XML_BYTES;
  const maxEntries = limits?.maxEntries ?? MAX_ZIP_ENTRIES;

  if (typeof file.size === 'number' && file.size > maxFile) {
    throw new Error(`文件体积超过安全上限（${maxFile} 字节），请拆分或精简后再导入`);
  }

  const lower = file.name.toLowerCase();
  if (
    lower.endsWith('.txt') ||
    lower.endsWith('.md') ||
    lower.endsWith('.csv') ||
    lower.endsWith('.json')
  ) {
    const rawText = await file.text();
    if (new TextEncoder().encode(rawText).byteLength > maxFile) {
      throw new Error(`文件体积超过安全上限（${maxFile} 字节），请拆分或精简后再导入`);
    }
    return rawText.trim();
  }

  if (lower.endsWith('.doc') && !lower.endsWith('.docx')) {
    throw new Error('旧版二进制 .doc 格式暂不支持纯本地解析，请另存为 .docx 或直接粘贴文本');
  }

  if (!lower.endsWith('.docx')) {
    throw new Error('目前支持本地读取 .docx、.txt、.md、.csv 文件');
  }

  const buf = await file.arrayBuffer();
  if (!buf || buf.byteLength < 22) {
    throw new Error('无法识别该 .docx 压缩结构，请检查文件是否损坏');
  }
  if (buf.byteLength > maxFile) {
    throw new Error(`文件体积超过安全上限（${maxFile} 字节），请拆分或精简后再导入`);
  }

  const bytes = new Uint8Array(buf);
  const view = new DataView(buf);

  // Locate End of Central Directory (EOCD) signature 0x06054b50 from end of file
  let eocdOffset = -1;
  const minPos = Math.max(0, bytes.length - 65558);
  for (let i = bytes.length - 22; i >= minPos; i--) {
    if (readUint32LE(view, i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }

  if (eocdOffset === -1) {
    throw new Error('无法识别该 .docx 压缩结构，请检查文件是否损坏');
  }

  let cdEntries = readUint16LE(view, eocdOffset + 10);
  let cdSize = readUint32LE(view, eocdOffset + 12);
  let cdOffset = readUint32LE(view, eocdOffset + 16);
  let cdLimit = eocdOffset;

  // Support ZIP64 EOCD Locator (0x07064b50) + ZIP64 EOCD (0x06064b50) under identical budgets
  if (cdEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const locPos = eocdOffset - 20;
    if (locPos < 0 || readUint32LE(view, locPos) !== 0x07064b50) {
      throw new Error('无效的 ZIP64 EOCD Locator（文件已损坏）');
    }
    const z64Off = readUint64LEChecked(view, locPos + 8);
    if (z64Off < 0 || z64Off + 56 > locPos || readUint32LE(view, z64Off) !== 0x06064b50) {
      throw new Error('无效的 ZIP64 EOCD 记录（文件已损坏）');
    }
    cdEntries = readUint64LEChecked(view, z64Off + 32);
    cdSize = readUint64LEChecked(view, z64Off + 40);
    cdOffset = readUint64LEChecked(view, z64Off + 48);
    cdLimit = z64Off;
  }

  if (cdEntries > maxEntries) {
    throw new Error(`ZIP 条目数（${cdEntries}）超过安全上限（${maxEntries}）`);
  }
  if (cdOffset > cdLimit || cdOffset + cdSize > cdLimit) {
    throw new Error('ZIP 中央目录偏移越界（文件已损坏）');
  }

  const decoder = new TextDecoder('utf-8');
  const seenLower = new Set<string>();
  let docEntry: {
    compressionMethod: number;
    compressedSize: number;
    uncompressedSize: number;
    localHeaderOffset: number;
  } | null = null;

  let ptr = cdOffset;
  for (let i = 0; i < cdEntries; i++) {
    if (ptr + 46 > cdLimit) {
      throw new Error('ZIP 中央目录截断（文件已损坏）');
    }
    if (readUint32LE(view, ptr) !== 0x02014b50) {
      throw new Error('ZIP 中央目录签名无效（文件已损坏）');
    }
    const compressionMethod = readUint16LE(view, ptr + 10);
    let compressedSize = readUint32LE(view, ptr + 20);
    let uncompressedSize = readUint32LE(view, ptr + 24);
    const fileNameLen = readUint16LE(view, ptr + 28);
    const extraLen = readUint16LE(view, ptr + 30);
    const commentLen = readUint16LE(view, ptr + 32);
    let localHeaderOffset = readUint32LE(view, ptr + 42);

    if (ptr + 46 + fileNameLen + extraLen + commentLen > cdLimit) {
      throw new Error('ZIP 中央目录条目越界（文件已损坏）');
    }

    const fileName = decoder.decode(bytes.subarray(ptr + 46, ptr + 46 + fileNameLen));
    const extraStart = ptr + 46 + fileNameLen;
    if (uncompressedSize === 0xffffffff || compressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
      let ep = extraStart;
      const extraEnd = extraStart + extraLen;
      while (ep + 4 <= extraEnd) {
        const hid = readUint16LE(view, ep);
        const hsz = readUint16LE(view, ep + 2);
        ep += 4;
        if (ep + hsz > extraEnd) break;
        if (hid === 0x0001) {
          let p64 = ep;
          if (uncompressedSize === 0xffffffff && p64 + 8 <= ep + hsz) {
            uncompressedSize = readUint64LEChecked(view, p64);
            p64 += 8;
          }
          if (compressedSize === 0xffffffff && p64 + 8 <= ep + hsz) {
            compressedSize = readUint64LEChecked(view, p64);
            p64 += 8;
          }
          if (localHeaderOffset === 0xffffffff && p64 + 8 <= ep + hsz) {
            localHeaderOffset = readUint64LEChecked(view, p64);
            p64 += 8;
          }
          break;
        }
        ep += hsz;
      }
    }
    ptr += 46 + fileNameLen + extraLen + commentLen;

    const lowName = opcAsciiLower(fileName);
    if (seenLower.has(lowName)) {
      throw new Error(`DOCX 包含重名或 OPC 冲突的 ZIP 条目：${fileName}`);
    }
    seenLower.add(lowName);

    if (lowName === 'word/document.xml') {
      docEntry = { compressionMethod, compressedSize, uncompressedSize, localHeaderOffset };
    }
  }

  if (!docEntry) {
    throw new Error('未在 .docx 中找到正文节点 word/document.xml');
  }
  if (docEntry.uncompressedSize > maxXml) {
    throw new Error(`word/document.xml 声明解压体积超过安全上限（${maxXml} 字节），已中止读取`);
  }
  if (
    docEntry.localHeaderOffset + 30 > bytes.length ||
    readUint32LE(view, docEntry.localHeaderOffset) !== 0x04034b50
  ) {
    throw new Error('ZIP 本地文件头无效（文件已损坏）');
  }

  const localNameLen = readUint16LE(view, docEntry.localHeaderOffset + 26);
  const localExtraLen = readUint16LE(view, docEntry.localHeaderOffset + 28);
  const dataStart = docEntry.localHeaderOffset + 30 + localNameLen + localExtraLen;
  if (dataStart > bytes.length || dataStart + docEntry.compressedSize > bytes.length) {
    throw new Error('ZIP 条目数据越界（文件已损坏）');
  }

  const slice = bytes.subarray(dataStart, dataStart + docEntry.compressedSize);
  let xmlBytes: Uint8Array;
  if (docEntry.compressionMethod === 0) {
    if (slice.byteLength > maxXml) {
      throw new Error(`word/document.xml 体积超过安全上限（${maxXml} 字节），已中止读取`);
    }
    xmlBytes = slice;
  } else if (docEntry.compressionMethod === 8) {
    xmlBytes = await inflateRawBytesBounded(slice, maxXml);
  } else {
    throw new Error(`不支持的 DOCX 压缩算法 (${docEntry.compressionMethod})`);
  }

  const xmlText = decoder.decode(xmlBytes);
  return extractXmlTextFromWordDocument(xmlText);
}
