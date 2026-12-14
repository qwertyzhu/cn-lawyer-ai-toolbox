/**
 * 100% Browser-local document text extractor (.docx, .txt, .md, .csv, .json)
 * Parses .docx ZIP archive directly in memory using Web Streams DecompressionStream('deflate-raw')
 * — zero server upload, zero heavy third-party zip libraries.
 *
 * Security hardening (aligned with legal-writing-deai v0.3.4):
 * - Enforces file-size (30 MB), inflated XML (20 MB), XML depth (256), and ZIP entry-count (2,000) budgets.
 * - Enforces fail-closed ZIP & ZIP64 EOCD/Locator/extra-field consistency checks under strict bounds.
 * - Validates OPC member name syntax and rejects duplicate or OPC ASCII-case-colliding names.
 * - Validates central directory, local header, and data slice bounds before reading or inflating.
 */

export class XmlDepthLimitError extends Error {
  constructor(maxDepth: number) {
    super(`word/document.xml 嵌套层级超过安全上限（${maxDepth} 层），已中止读取`);
    this.name = 'XmlDepthLimitError';
  }
}

export interface DocxImportLimits {
  maxFileBytes?: number;
  maxXmlBytes?: number;
  maxEntries?: number;
}

const MAX_IMPORT_FILE_BYTES = 30 * 1024 * 1024;
const MAX_DOCX_XML_BYTES = 20 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 2000;
const MAX_XML_DEPTH = 256;

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  let crc = index;
  for (let bit = 0; bit < 8; bit++) {
    crc = (crc & 1) !== 0 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  return crc;
});

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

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

function validateOpcMemberName(fname: string): void {
  if (!fname || fname.startsWith('/') || fname.endsWith('/') || fname.includes('\\')) {
    throw new Error(`DOCX 包含无效 OPC 部件名：${fname}`);
  }
  for (let i = 0; i < fname.length; i++) {
    const code = fname.charCodeAt(i);
    if (code > 0x7f || code < 0x20) {
      throw new Error(`DOCX OPC 部件名包含非 ASCII 或控制字符：${fname}`);
    }
  }
  if (opcAsciiLower(fname) === '[content_types].xml') return;
  for (const seg of fname.split('/')) {
    if (!/^[A-Za-z0-9._~!$&'()*+,;=:@%\-]+$/.test(seg) || seg.endsWith('.')) {
      throw new Error(`DOCX 包含非法 OPC 路径段：${fname}`);
    }
  }
  let pos = 0;
  while ((pos = fname.indexOf('%', pos)) >= 0) {
    if (pos + 2 >= fname.length) {
      throw new Error(`DOCX OPC 部件名包含截断的百分号转义：${fname}`);
    }
    const hex = fname.slice(pos + 1, pos + 3);
    if (!/^[0-9A-Fa-f]{2}$/.test(hex)) {
      throw new Error(`DOCX OPC 部件名包含无效百分号转义：${fname}`);
    }
    const b = parseInt(hex, 16);
    if (b === 0x2f || b === 0x5c) {
      throw new Error(`DOCX OPC 部件名包含百分号编码的路径分隔符：${fname}`);
    }
    if (
      (b >= 0x41 && b <= 0x5a) ||
      (b >= 0x61 && b <= 0x7a) ||
      (b >= 0x30 && b <= 0x39) ||
      b === 0x2d ||
      b === 0x2e ||
      b === 0x5f ||
      b === 0x7e
    ) {
      throw new Error(`DOCX OPC 部件名包含非规范未保留字符百分号编码：${fname}`);
    }
    pos += 3;
  }
}

function assertXmlTagDepthWithinLimit(xml: string, maxDepth: number): void {
  const n = xml.length;
  let openCount = 0;
  let i = 0;
  while (i < n) {
    const lt = xml.indexOf('<', i);
    if (lt < 0 || lt + 1 >= n) break;
    const next = xml.charCodeAt(lt + 1);
    if (next === 0x21) {
      // Comment <!-- ... -->, CDATA <![CDATA[ ... ]]>, or declaration <! ... >
      if (xml.startsWith('<!--', lt)) {
        const end = xml.indexOf('-->', lt + 4);
        if (end < 0) break;
        i = end + 3;
        continue;
      }
      if (xml.startsWith('<![CDATA[', lt)) {
        const end = xml.indexOf(']]>', lt + 9);
        if (end < 0) break;
        i = end + 3;
        continue;
      }
      let j = lt + 2;
      let bracketDepth = 0;
      let quote = 0;
      while (j < n) {
        const ch = xml.charCodeAt(j);
        if (quote) {
          if (ch === quote) quote = 0;
        } else if (ch === 0x22 || ch === 0x27) {
          quote = ch;
        } else if (ch === 0x5b) {
          bracketDepth += 1;
        } else if (ch === 0x5d && bracketDepth > 0) {
          bracketDepth -= 1;
        } else if (ch === 0x3e && bracketDepth === 0) {
          break;
        }
        j += 1;
      }
      i = j + 1;
      continue;
    }
    if (next === 0x3f) {
      // Processing instruction <? ... ?>
      const end = xml.indexOf('?>', lt + 2);
      if (end < 0) break;
      i = end + 2;
      continue;
    }
    if (next === 0x2f) {
      // Closing tag </...>
      const gt = xml.indexOf('>', lt + 2);
      if (gt < 0) break;
      if (openCount > 0) openCount -= 1;
      i = gt + 1;
      continue;
    }
    const isNameStart =
      (next >= 0x41 && next <= 0x5a) ||
      (next >= 0x61 && next <= 0x7a) ||
      next === 0x5f ||
      next === 0x3a ||
      next >= 0x80;
    if (!isNameStart) {
      i = lt + 1;
      continue;
    }
    // Opening or self-closing tag <name ...>
    let j = lt + 2;
    let quote = 0;
    let lastNonSpace = 0;
    while (j < n) {
      const ch = xml.charCodeAt(j);
      if (quote) {
        if (ch === quote) quote = 0;
      } else if (ch === 0x22 || ch === 0x27) {
        quote = ch;
        lastNonSpace = ch;
      } else if (ch === 0x3e) {
        break;
      } else if (ch !== 0x20 && ch !== 0x09 && ch !== 0x0a && ch !== 0x0d) {
        lastNonSpace = ch;
      }
      j += 1;
    }
    if (j >= n) break;
    if (openCount > maxDepth) {
      throw new XmlDepthLimitError(maxDepth);
    }
    if (lastNonSpace !== 0x2f) {
      openCount += 1;
    }
    i = j + 1;
  }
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
  assertXmlTagDepthWithinLimit(xml, MAX_XML_DEPTH);

  if (typeof DOMParser !== 'undefined') {
    try {
      const doc = new DOMParser().parseFromString(xml, 'text/xml');
      const parserErrors = doc.getElementsByTagName('parsererror');
      const parserErrorsNs = doc.getElementsByTagNameNS('*', 'parsererror');
      const hasParserError = parserErrors.length > 0 || parserErrorsNs.length > 0;

      if (hasParserError) {
        const errNode = parserErrors[0] || parserErrorsNs[0];
        const errText = (errNode && errNode.textContent) || doc.documentElement?.textContent || '';
        if (/excessive depth|max(?:imum)?.*depth|nesting depth/i.test(errText)) {
          throw new XmlDepthLimitError(MAX_XML_DEPTH);
        }
      }

      if (!hasParserError && doc.documentElement) {
        const parts: string[] = [];
        const walk = (node: Node, depth: number) => {
          if (node.nodeType !== 1) return; // Element nodes only
          if (depth > MAX_XML_DEPTH) {
            throw new XmlDepthLimitError(MAX_XML_DEPTH);
          }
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
    } catch (err) {
      if (err instanceof XmlDepthLimitError) {
        throw err;
      }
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

  // Locate End of Central Directory (EOCD) signature 0x06054b50 from end of file (exact EOF comment match)
  let eocdOffset = -1;
  const minPos = Math.max(0, bytes.length - 65558);
  for (let i = bytes.length - 22; i >= minPos; i--) {
    if (readUint32LE(view, i) === 0x06054b50) {
      const commentLen = readUint16LE(view, i + 20);
      if (i + 22 + commentLen === bytes.length) {
        eocdOffset = i;
        break;
      }
    }
  }

  if (eocdOffset === -1) {
    throw new Error('无法识别该 .docx 压缩结构，请检查文件是否损坏');
  }

  const diskNum = readUint16LE(view, eocdOffset + 4);
  const cdStartDisk = readUint16LE(view, eocdOffset + 6);
  const entriesOnDisk = readUint16LE(view, eocdOffset + 8);
  let cdEntries = readUint16LE(view, eocdOffset + 10);
  let cdSize = readUint32LE(view, eocdOffset + 12);
  let cdOffset = readUint32LE(view, eocdOffset + 16);
  let cdLimit = eocdOffset;

  const hasZ64Sentinel =
    diskNum === 0xffff ||
    cdStartDisk === 0xffff ||
    entriesOnDisk === 0xffff ||
    cdEntries === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff;
  const hasZ64LocSig = eocdOffset >= 20 && readUint32LE(view, eocdOffset - 20) === 0x07064b50;

  // Fail-closed ZIP64 EOCD Locator (0x07064b50) + ZIP64 EOCD (0x06064b50) consistency validation
  if (hasZ64Sentinel || hasZ64LocSig) {
    const locPos = eocdOffset - 20;
    if (locPos < 0 || readUint32LE(view, locPos) !== 0x07064b50) {
      throw new Error('无效的 ZIP64 EOCD Locator（文件已损坏）');
    }
    const locZ64Disk = readUint32LE(view, locPos + 4);
    const z64Off = readUint64LEChecked(view, locPos + 8);
    const locTotalDisks = readUint32LE(view, locPos + 16);
    if (locZ64Disk !== 0 || locTotalDisks !== 1) {
      throw new Error('不支持多分卷 ZIP64 归档或 Locator 盘号不一致');
    }
    if (z64Off < 0 || z64Off + 56 > locPos || readUint32LE(view, z64Off) !== 0x06064b50) {
      throw new Error('无效的 ZIP64 EOCD 记录（文件已损坏）');
    }
    const z64RecSize = readUint64LEChecked(view, z64Off + 4);
    if (z64RecSize < 44 || z64Off + 12 + z64RecSize !== locPos) {
      throw new Error('ZIP64 EOCD 记录长度与 Locator 位置不一致（文件已损坏）');
    }
    const z64DiskNum = readUint32LE(view, z64Off + 16);
    const z64CdDisk = readUint32LE(view, z64Off + 20);
    const z64EntriesOnDisk = readUint64LEChecked(view, z64Off + 24);
    const z64TotalEntries = readUint64LEChecked(view, z64Off + 32);
    const z64CdSize = readUint64LEChecked(view, z64Off + 40);
    const z64CdOff = readUint64LEChecked(view, z64Off + 48);
    if (z64DiskNum !== 0 || z64CdDisk !== 0 || z64EntriesOnDisk !== z64TotalEntries) {
      throw new Error('ZIP64 EOCD 分卷或条目数字段不一致（文件已损坏）');
    }
    if (
      (diskNum !== 0xffff && diskNum !== z64DiskNum) ||
      (cdStartDisk !== 0xffff && cdStartDisk !== z64CdDisk) ||
      (entriesOnDisk !== 0xffff && entriesOnDisk !== z64EntriesOnDisk) ||
      (cdEntries !== 0xffff && cdEntries !== z64TotalEntries) ||
      (cdSize !== 0xffffffff && cdSize !== z64CdSize) ||
      (cdOffset !== 0xffffffff && cdOffset !== z64CdOff)
    ) {
      throw new Error('ZIP 与 ZIP64 EOCD 元数据矛盾（文件已损坏）');
    }
    cdEntries = z64TotalEntries;
    cdSize = z64CdSize;
    cdOffset = z64CdOff;
    cdLimit = z64Off;
  } else if (diskNum !== 0 || cdStartDisk !== 0 || entriesOnDisk !== cdEntries) {
    throw new Error('不支持多分卷 ZIP 或中央目录条目数不一致');
  }

  if (cdEntries > maxEntries) {
    throw new Error(`ZIP 条目数（${cdEntries}）超过安全上限（${maxEntries}）`);
  }
  const cdEnd = cdOffset + cdSize;
  if (cdOffset > cdLimit || cdEnd > cdLimit) {
    throw new Error('ZIP 中央目录偏移越界（文件已损坏）');
  }

  const nameDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
  const seenLower = new Set<string>();
  let docEntry: {
    nameBytes: Uint8Array;
    flags: number;
    compressionMethod: number;
    crc: number;
    compressedSize: number;
    uncompressedSize: number;
    localHeaderOffset: number;
  } | null = null;

  let ptr = cdOffset;
  for (let i = 0; i < cdEntries; i++) {
    if (ptr + 46 > cdEnd) {
      throw new Error('ZIP 中央目录截断（文件已损坏）');
    }
    if (readUint32LE(view, ptr) !== 0x02014b50) {
      throw new Error('ZIP 中央目录签名无效（文件已损坏）');
    }
    const flags = readUint16LE(view, ptr + 8);
    const compressionMethod = readUint16LE(view, ptr + 10);
    const crc = readUint32LE(view, ptr + 16);
    let compressedSize = readUint32LE(view, ptr + 20);
    let uncompressedSize = readUint32LE(view, ptr + 24);
    const fileNameLen = readUint16LE(view, ptr + 28);
    const extraLen = readUint16LE(view, ptr + 30);
    const commentLen = readUint16LE(view, ptr + 32);
    let diskStart = readUint16LE(view, ptr + 34);
    let localHeaderOffset = readUint32LE(view, ptr + 42);

    if (ptr + 46 + fileNameLen + extraLen + commentLen > cdEnd) {
      throw new Error('ZIP 中央目录条目越界（文件已损坏）');
    }

    const nameBytes = bytes.subarray(ptr + 46, ptr + 46 + fileNameLen);
    const fileName = nameDecoder.decode(nameBytes);
    validateOpcMemberName(fileName);
    const extraStart = ptr + 46 + fileNameLen;
    const needUncomp = uncompressedSize === 0xffffffff;
    const needComp = compressedSize === 0xffffffff;
    const needOff = localHeaderOffset === 0xffffffff;
    const needDisk = diskStart === 0xffff;
    if (needUncomp || needComp || needOff || needDisk) {
      let ep = extraStart;
      const extraEnd = extraStart + extraLen;
      let foundZ64Extra = false;
      while (ep + 4 <= extraEnd) {
        const hid = readUint16LE(view, ep);
        const hsz = readUint16LE(view, ep + 2);
        ep += 4;
        if (ep + hsz > extraEnd) {
          throw new Error('ZIP 扩展字段截断（文件已损坏）');
        }
        if (hid === 0x0001) {
          foundZ64Extra = true;
          let p64 = ep;
          const fieldEnd = ep + hsz;
          if (needUncomp) {
            if (p64 + 8 > fieldEnd) throw new Error('ZIP64 扩展字段缺少未压缩体积（文件已损坏）');
            uncompressedSize = readUint64LEChecked(view, p64);
            p64 += 8;
          }
          if (needComp) {
            if (p64 + 8 > fieldEnd) throw new Error('ZIP64 扩展字段缺少压缩体积（文件已损坏）');
            compressedSize = readUint64LEChecked(view, p64);
            p64 += 8;
          }
          if (needOff) {
            if (p64 + 8 > fieldEnd) throw new Error('ZIP64 扩展字段缺少本地头偏移（文件已损坏）');
            localHeaderOffset = readUint64LEChecked(view, p64);
            p64 += 8;
          }
          if (needDisk) {
            if (p64 + 4 > fieldEnd) throw new Error('ZIP64 扩展字段缺少起始盘号（文件已损坏）');
            diskStart = readUint32LE(view, p64);
            p64 += 4;
          }
          break;
        }
        ep += hsz;
      }
      if (!foundZ64Extra) {
        throw new Error('ZIP64 条目缺少必需的 0x0001 扩展字段（文件已损坏）');
      }
    }
    if (diskStart !== 0) {
      throw new Error('不支持多分卷 ZIP 条目');
    }
    ptr += 46 + fileNameLen + extraLen + commentLen;

    const lowName = opcAsciiLower(fileName);
    if (seenLower.has(lowName)) {
      throw new Error(`DOCX 包含重名或 OPC 冲突的 ZIP 条目：${fileName}`);
    }
    seenLower.add(lowName);

    if (lowName === 'word/document.xml') {
      docEntry = { nameBytes, flags, compressionMethod, crc, compressedSize, uncompressedSize, localHeaderOffset };
    }
  }
  if (ptr !== cdEnd) {
    throw new Error('ZIP 中央目录声明大小与条目实际长度不匹配（文件已损坏）');
  }

  if (!docEntry) {
    throw new Error('未在 .docx 中找到正文节点 word/document.xml');
  }
  if (docEntry.uncompressedSize > maxXml) {
    throw new Error(`word/document.xml 声明解压体积超过安全上限（${maxXml} 字节），已中止读取`);
  }
  if (
    docEntry.localHeaderOffset + 30 > cdOffset ||
    readUint32LE(view, docEntry.localHeaderOffset) !== 0x04034b50
  ) {
    throw new Error('ZIP 本地文件头无效或越界（文件已损坏）');
  }

  const localOffset = docEntry.localHeaderOffset;
  const localNameLen = readUint16LE(view, localOffset + 26);
  const localExtraLen = readUint16LE(view, localOffset + 28);
  const localNameStart = localOffset + 30;
  const localExtraStart = localNameStart + localNameLen;
  const dataStart = localExtraStart + localExtraLen;
  if (dataStart > cdOffset || dataStart + docEntry.compressedSize > cdOffset) {
    throw new Error('ZIP 条目数据越界（文件已损坏）');
  }
  if (
    localNameLen !== docEntry.nameBytes.length ||
    docEntry.nameBytes.some((byte, index) => bytes[localNameStart + index] !== byte) ||
    readUint16LE(view, localOffset + 6) !== docEntry.flags ||
    readUint16LE(view, localOffset + 8) !== docEntry.compressionMethod
  ) {
    throw new Error('ZIP 本地文件头的名称、标志或压缩算法与中央目录不一致（文件已损坏）');
  }
  if (!(docEntry.flags & 0x0008)) {
    let localCompressed = readUint32LE(view, localOffset + 18);
    let localUncompressed = readUint32LE(view, localOffset + 22);
    if (localCompressed === 0xffffffff || localUncompressed === 0xffffffff) {
      let extra = localExtraStart;
      while (extra + 4 <= dataStart) {
        const id = readUint16LE(view, extra);
        const size = readUint16LE(view, extra + 2);
        extra += 4;
        if (extra + size > dataStart) {
          throw new Error('ZIP 本地扩展字段截断（文件已损坏）');
        }
        if (id === 0x0001) {
          if (size < 16) {
            throw new Error('ZIP64 本地扩展字段缺少尺寸（文件已损坏）');
          }
          const uncompressed64 = readUint64LEChecked(view, extra);
          const compressed64 = readUint64LEChecked(view, extra + 8);
          if (localUncompressed === 0xffffffff) localUncompressed = uncompressed64;
          if (localCompressed === 0xffffffff) localCompressed = compressed64;
          break;
        }
        extra += size;
      }
    }
    if (
      localCompressed !== docEntry.compressedSize ||
      localUncompressed !== docEntry.uncompressedSize ||
      readUint32LE(view, localOffset + 14) !== docEntry.crc
    ) {
      throw new Error('ZIP 本地文件头的尺寸或 CRC-32 与中央目录不一致（文件已损坏）');
    }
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

  if (xmlBytes.byteLength !== docEntry.uncompressedSize || crc32(xmlBytes) !== docEntry.crc) {
    throw new Error('ZIP 解压结果的尺寸或 CRC-32 与中央目录不一致（文件已损坏）');
  }
  const xmlText = new TextDecoder('utf-8').decode(xmlBytes);
  return extractXmlTextFromWordDocument(xmlText);
}
