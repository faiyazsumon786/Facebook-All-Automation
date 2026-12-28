const zlib = require('zlib');
const { classifyCreatorReport } = require('./sheet-sync');

// Precomputed IEEE 802.3 CRC-32 table for ZIP generation
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const rawBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data), 'utf8');
    const compBuf = zlib.deflateRawSync(rawBuf);
    const crc = crc32(rawBuf);

    // Local file header (30 bytes + filename)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed: 2.0
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(8, 8); // compression: deflate
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0x5421, 12); // mod date
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compBuf.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compBuf);

    // Central directory header (46 bytes + filename)
    const cdHeader = Buffer.alloc(46);
    cdHeader.writeUInt32LE(0x02014b50, 0);
    cdHeader.writeUInt16LE(20, 4);
    cdHeader.writeUInt16LE(20, 6);
    cdHeader.writeUInt16LE(0x0800, 8);
    cdHeader.writeUInt16LE(8, 10);
    cdHeader.writeUInt16LE(0, 12);
    cdHeader.writeUInt16LE(0x5421, 14);
    cdHeader.writeUInt32LE(crc, 16);
    cdHeader.writeUInt32LE(compBuf.length, 20);
    cdHeader.writeUInt32LE(rawBuf.length, 24);
    cdHeader.writeUInt16LE(nameBuf.length, 28);
    cdHeader.writeUInt16LE(0, 30);
    cdHeader.writeUInt16LE(0, 32);
    cdHeader.writeUInt16LE(0, 34);
    cdHeader.writeUInt16LE(0, 36);
    cdHeader.writeUInt32LE(0, 38);
    cdHeader.writeUInt32LE(offset, 42);

    centralParts.push(cdHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compBuf.length;
  }

  const cdBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function escapeXml(val) {
  return String(val ?? '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function inlineCell(ref, styleIdx, value) {
  return `<c r="${ref}" t="inlineStr" s="${styleIdx}"><is><t>${escapeXml(value)}</t></is></c>`;
}

function colLetter(zeroIdx) {
  let n = zeroIdx + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out || 'A';
}

function sanitizeSheetName(name, fallback = 'Sheet') {
  return String(name || fallback).replace(/[\\/?*[\]:]/g, '_').slice(0, 31) || fallback;
}

/**
 * Generates a native styled multi-sheet .xlsx Excel workbook buffer.
 * Each sheet: { name, headerStyle?, columns: [{ header, width, style }], rows: [string[]] }
 */
function buildMultiSheetXlsxBuffer(sheets = []) {
  const safeSheets = (Array.isArray(sheets) && sheets.length)
    ? sheets
    : [{ name: 'Sheet1', columns: [{ header: 'Empty', width: 20 }], rows: [] }];

  const contentTypesOverrides = safeSheets
    .map((_, idx) => `  <Override PartName="/xl/worksheets/sheet${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
    .join('\n');

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
${contentTypesOverrides}
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const sheetRels = safeSheets
    .map((_, idx) => `  <Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${idx + 1}.xml"/>`)
    .join('\n');
  const stylesRelId = `rId${safeSheets.length + 1}`;

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${sheetRels}
  <Relationship Id="${stylesRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const usedNames = new Set();
  const sheetTags = safeSheets.map((s, idx) => {
    let base = sanitizeSheetName(s.name, `Sheet${idx + 1}`);
    if (usedNames.has(base.toLowerCase())) {
      const suffix = `_${idx + 1}`;
      base = base.slice(0, 31 - suffix.length) + suffix;
    }
    usedNames.add(base.toLowerCase());
    return `    <sheet name="${escapeXml(base)}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`;
  }).join('\n');

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
${sheetTags}
  </sheets>
</workbook>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="4">
    <font><sz val="10.5"/><color rgb="FF0F172A"/><name val="Segoe UI"/></font>
    <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Segoe UI"/></font>
    <font><b/><sz val="10.5"/><color rgb="FF1D4ED8"/><name val="Segoe UI"/></font>
    <font><b/><sz val="10"/><color rgb="FF0F766E"/><name val="Consolas"/></font>
  </fonts>
  <fills count="7">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF1E293B"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF1F5F9"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFC2410C"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFB45309"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF991B1B"/></patternFill></fill>
  </fills>
  <borders count="3">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFCBD5E1"/></left>
      <right style="thin"><color rgb="FFCBD5E1"/></right>
      <top style="thin"><color rgb="FFCBD5E1"/></top>
      <bottom style="thin"><color rgb="FFCBD5E1"/></bottom>
      <diagonal/>
    </border>
    <border>
      <left style="thin"><color rgb="FF334155"/></left>
      <right style="thin"><color rgb="FF334155"/></right>
      <top style="thin"><color rgb="FF334155"/></top>
      <bottom style="medium"><color rgb="FF3B82F6"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
  </cellStyleXfs>
  <cellXfs count="13">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="49" fontId="1" fillId="2" borderId="2" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
    <xf numFmtId="49" fontId="2" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="0"/></xf>
    <xf numFmtId="49" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="0"/></xf>
    <xf numFmtId="49" fontId="3" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="0"/></xf>
    <xf numFmtId="49" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="0"/></xf>
    <xf numFmtId="49" fontId="2" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="0"/></xf>
    <xf numFmtId="49" fontId="0" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="0"/></xf>
    <xf numFmtId="49" fontId="3" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="0"/></xf>
    <xf numFmtId="49" fontId="0" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="0"/></xf>
    <xf numFmtId="49" fontId="1" fillId="4" borderId="2" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
    <xf numFmtId="49" fontId="1" fillId="5" borderId="2" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
    <xf numFmtId="49" fontId="1" fillId="6" borderId="2" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
  </cellXfs>
  <cellStyles count="1">
    <cellStyle name="Normal" xfId="0" builtinId="0"/>
  </cellStyles>
</styleSheet>`;

  const zipEntries = [
    { name: '[Content_Types].xml', data: contentTypesXml },
    { name: '_rels/.rels', data: rootRelsXml },
    { name: 'xl/_rels/workbook.xml.rels', data: workbookRelsXml },
    { name: 'xl/workbook.xml', data: workbookXml },
    { name: 'xl/styles.xml', data: stylesXml }
  ];

  safeSheets.forEach((sheet, idx) => {
    const cols = Array.isArray(sheet.columns) && sheet.columns.length ? sheet.columns : [{ header: 'Value', width: 22 }];
    const rows = Array.isArray(sheet.rows) ? sheet.rows : [];
    const headerStyle = Number.isInteger(sheet.headerStyle) ? sheet.headerStyle : 1;

    const headerCells = cols.map((c, cIdx) => inlineCell(`${colLetter(cIdx)}1`, headerStyle, c.header || '')).join('');
    const rowXmlParts = [`<row r="1" ht="28" customHeight="1">${headerCells}</row>`];

    for (let rIdx = 0; rIdx < rows.length; rIdx++) {
      const vals = rows[rIdx] || [];
      const rowNum = rIdx + 2;
      const zebraOffset = (rIdx % 2 === 1) ? 4 : 0;
      const cells = cols.map((c, cIdx) => {
        const baseCellStyle = Number.isInteger(c.style) ? c.style : 3;
        return inlineCell(`${colLetter(cIdx)}${rowNum}`, baseCellStyle + zebraOffset, vals[cIdx] ?? '');
      }).join('');
      rowXmlParts.push(`<row r="${rowNum}" ht="22" customHeight="1">${cells}</row>`);
    }

    const lastCol = colLetter(cols.length - 1);
    const lastRow = Math.max(1, rows.length + 1);
    const colsXml = cols
      .map((c, cIdx) => `<col min="${cIdx + 1}" max="${cIdx + 1}" width="${c.width || 20}" customWidth="1"/>`)
      .join('\n    ');

    const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <dimension ref="A1:${lastCol}${lastRow}"/>
  <sheetViews>
    <sheetView${idx === 0 ? ' tabSelected="1"' : ''} workbookViewId="0">
      <pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>
    </sheetView>
  </sheetViews>
  <sheetFormatPr defaultRowHeight="22"/>
  <cols>
    ${colsXml}
  </cols>
  <sheetData>
    ${rowXmlParts.join('\n    ')}
  </sheetData>
  <autoFilter ref="A1:${lastCol}${lastRow}"/>
</worksheet>`;

    zipEntries.push({ name: `xl/worksheets/sheet${idx + 1}.xml`, data: sheetXml });
  });

  return buildZipBuffer(zipEntries);
}

/**
 * Generates a native styled .xlsx Excel workbook buffer matching Creator / Google Sheet format:
 * Number | UID | Pass | (2FA if present) | Cookies | Page | Profile | Created At
 */
function buildAccountsXlsxBuffer(rows = [], sheetLabel = 'Accounts') {
  const list = Array.isArray(rows) ? rows : [];
  const include2fa = list.some(r => {
    const val = String(r?.twoFactor || '').trim();
    return val && val.toUpperCase() !== 'N/A';
  });
  const columns = include2fa
    ? [
        { header: 'Number', width: 18, style: 2 },
        { header: 'UID', width: 22, style: 2 },
        { header: 'Pass', width: 18, style: 3 },
        { header: '2FA', width: 26, style: 4 },
        { header: 'Cookies', width: 64, style: 5 },
        { header: 'Page', width: 22, style: 3 },
        { header: 'Profile', width: 20, style: 3 },
        { header: 'Created At', width: 22, style: 3 }
      ]
    : [
        { header: 'Number', width: 18, style: 2 },
        { header: 'UID', width: 22, style: 2 },
        { header: 'Pass', width: 18, style: 3 },
        { header: 'Cookies', width: 64, style: 5 },
        { header: 'Page', width: 22, style: 3 },
        { header: 'Profile', width: 20, style: 3 },
        { header: 'Created At', width: 22, style: 3 }
      ];
  return buildMultiSheetXlsxBuffer([
    {
      name: sheetLabel || 'Accounts',
      headerStyle: 1,
      columns,
      rows: list.map(r => include2fa
        ? [r.number || '', r.uid || '', r.pass || '', r.twoFactor || '', r.cookies || '', r.page || 'No Create', r.profileName || '', r.createdAt || '']
        : [r.number || '', r.uid || '', r.pass || '', r.cookies || '', r.page || 'No Create', r.profileName || '', r.createdAt || '']
      )
    }
  ]);
}

/**
 * Generates a 4-tab Excel workbook matching active Google Sheet tabs:
 * Create ID | Without 2FA | Checkpoint Id | Failed Number
 */
function buildCreatorReportsXlsxBuffer({ accounts = [], reports = [] } = {}) {
  const createIds = [];
  const without2fa = [];
  for (const a of (accounts || [])) {
    const twoFa = String(a.twoFactor || '').trim();
    if (!twoFa || twoFa.toUpperCase() === 'N/A' || a.mode === 'no_2fa') {
      without2fa.push(a);
    } else {
      createIds.push(a);
    }
  }

  const checkpoints = [];
  const failedNumbers = [];
  const validNumbers = [];

  for (const r of (reports || [])) {
    const cat = classifyCreatorReport(r);
    if (cat === 'checkpoint') checkpoints.push(r);
    else if (cat === 'valid_number') validNumbers.push(r);
    else if (cat !== 'success') failedNumbers.push(r);
  }

  const formatPair = (r) => {
    const num = String(r.number || '').trim();
    const otp = String(r.otp || '').trim();
    return otp ? `${num}|${otp}` : num;
  };

  const accountColumns = [
    { header: 'Number', width: 18, style: 2 },
    { header: 'UID', width: 22, style: 2 },
    { header: 'Pass', width: 18, style: 3 },
    { header: '2FA', width: 26, style: 4 },
    { header: 'Cookies', width: 64, style: 5 },
    { header: 'Page', width: 22, style: 3 },
    { header: 'Profile', width: 20, style: 3 },
    { header: 'Created At', width: 22, style: 3 }
  ];
  const without2faColumns = [
    { header: 'Number', width: 18, style: 2 },
    { header: 'UID', width: 22, style: 2 },
    { header: 'Pass', width: 18, style: 3 },
    { header: 'Cookies', width: 64, style: 5 },
    { header: 'Page', width: 22, style: 3 },
    { header: 'Profile', width: 20, style: 3 },
    { header: 'Created At', width: 22, style: 3 }
  ];
  const mapAccountRow = (a) => [
    a.number || '',
    a.uid || '',
    a.pass || '',
    a.twoFactor || '',
    a.cookies || '',
    a.page || a.pageStatus || 'No Create',
    a.profileName || '',
    a.createdAt || ''
  ];
  const mapWithout2faRow = (a) => [
    a.number || '',
    a.uid || '',
    a.pass || '',
    a.cookies || '',
    a.page || a.pageStatus || 'No Create',
    a.profileName || '',
    a.createdAt || ''
  ];

  const checkpointColumns = [
    { header: 'Number', width: 18, style: 2 },
    { header: 'OTP', width: 10, style: 4 },
    { header: 'Number|OTP', width: 26, style: 4 },
    { header: 'Name', width: 20, style: 3 },
    { header: 'UID', width: 22, style: 2 },
    { header: 'Pass', width: 18, style: 3 },
    { header: 'Cookies', width: 46, style: 4 },
    { header: 'Stage', width: 18, style: 3 },
    { header: 'Reason', width: 48, style: 3 },
    { header: 'Profile', width: 20, style: 3 },
    { header: 'Time', width: 20, style: 3 }
  ];
  const mapCheckpointRow = (r) => [
    r.number || '',
    r.otp || '',
    formatPair(r),
    r.femaleName || '',
    r.uid || '',
    r.pass || '',
    r.cookies || '',
    r.stage || 'Checkpoint',
    r.reason || '',
    r.profileName || '',
    r.timestamp || ''
  ];

  const reportColumns = [
    { header: 'Number', width: 18, style: 2 },
    { header: 'OTP', width: 10, style: 4 },
    { header: 'Number|OTP', width: 26, style: 4 },
    { header: 'Name', width: 20, style: 3 },
    { header: 'UID', width: 22, style: 2 },
    { header: 'Stage', width: 18, style: 3 },
    { header: 'Reason', width: 48, style: 3 },
    { header: 'Profile', width: 20, style: 3 },
    { header: 'Time', width: 20, style: 3 }
  ];
  const mapReportRow = (r, defaultStage) => [
    r.number || '',
    r.otp || '',
    formatPair(r),
    r.femaleName || '',
    r.uid || '',
    r.stage || defaultStage,
    r.reason || '',
    r.profileName || '',
    r.timestamp || ''
  ];

  return buildMultiSheetXlsxBuffer([
    {
      name: 'Create ID',
      headerStyle: 1,
      columns: accountColumns,
      rows: createIds.map(mapAccountRow)
    },
    {
      name: 'Without 2FA',
      headerStyle: 1,
      columns: without2faColumns,
      rows: without2fa.map(mapWithout2faRow)
    },
    {
      name: 'Checkpoint Id',
      headerStyle: 10,
      columns: checkpointColumns,
      rows: checkpoints.map(mapCheckpointRow)
    },
    {
      name: 'Failed Number',
      headerStyle: 11,
      columns: reportColumns,
      rows: failedNumbers.map(r => mapReportRow(r, 'Failed Number'))
    },
    {
      name: 'Valid Number',
      headerStyle: 1,
      columns: reportColumns,
      rows: validNumbers.map(r => mapReportRow(r, 'Valid Number'))
    }
  ]);
}

module.exports = {
  buildMultiSheetXlsxBuffer,
  buildAccountsXlsxBuffer,
  buildCreatorReportsXlsxBuffer
};
