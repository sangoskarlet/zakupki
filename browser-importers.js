// Разбор Excel-файлов прямо в браузере (Chrome/Edge).
// Используется облачной версией: файлы читаются из локальной папки пользователя
// и не загружаются в исходном виде — на сервер уходит только разобранный результат.
import { unzipSync } from './vendor/fflate.js';

const XLSX = globalThis.XLSX;

function cleanText(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/\u00a0/g, ' ')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normName(value) {
  return cleanText(value)
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function normUnit(value) {
  const raw = cleanText(value).toLowerCase().replace(/\s+/g, '').replace(/\.+$/g, '');
  if (!raw) return '';
  if (/^(кг|килограмм\w*)$/.test(raw)) return 'кг';
  if (/^(г|гр|грамм\w*)$/.test(raw)) return 'г';
  if (/^(л|литр\w*)$/.test(raw)) return 'л';
  if (/^(мл|миллилитр\w*)$/.test(raw)) return 'мл';
  if (/^(шт|штук\w*)$/.test(raw)) return 'шт';
  if (/^(уп|упак\w*|упаковка)$/.test(raw)) return 'уп';
  if (/^(кор|коробка|короб)$/.test(raw)) return 'кор';
  if (/^(пучок|пуч)$/.test(raw)) return 'пучок';
  return raw.replace(/[.,;]+$/g, '');
}

function parsePrice(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 && value < 100_000_000 ? value : null;
  }
  if (typeof value !== 'string') return null;
  const normalized = value
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, '')
    .replace(',', '.')
    .replace(/[₽р]/g, '');
  if (!/^\d+(?:\.\d+)?$/.test(normalized)) return null;
  const result = Number(normalized);
  return Number.isFinite(result) && result > 0 && result < 100_000_000 ? result : null;
}

function cleanArticle(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '';
    return Number.isInteger(value) ? String(value) : String(value).replace('.', ',');
  }
  return cleanText(value).replace(/\s*\/\s*$/, '');
}

function bytesToHex(bytes) {
  return [...bytes].map((value) => (value & 0xff).toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(buffer) {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return bytesToHex(new Uint8Array(digest));
}

const PRICE_HEADER_FINDERS = {
  fruitmaster: (row) => normName(row[0]) === 'номенклатура',
  felisa: (row) =>
    normName(row[0]) === 'артикул' && normName(row[2]).startsWith('наименование'),
  horeka: (row) => normName(row[0]).startsWith('наименование товаров'),
};

function ruDate(day, month, year) {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function dateToken(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return `${String(value.getUTCDate()).padStart(2, '0')}.${String(
      value.getUTCMonth() + 1,
    ).padStart(2, '0')}.${value.getUTCFullYear()}`;
  }
  if (typeof value === 'string') {
    const match = value.match(/\b\d{1,2}\.\d{1,2}\.\d{4}\b/);
    return match ? match[0] : null;
  }
  return null;
}

function isoFromRu(token) {
  if (!token) return null;
  const [day, month, year] = token.split('.').map(Number);
  if (!day || !month || !year) return null;
  return ruDate(day, month, year);
}

function extractValidity(rows) {
  const texts = [];
  for (const row of rows) {
    for (const value of row) {
      if (value instanceof Date) texts.push(dateToken(value));
      else if (typeof value === 'string') texts.push(cleanText(value));
    }
  }
  const joined = texts.join(' ');
  const tokens = [...new Set(joined.match(/\b\d{1,2}\.\d{1,2}\.\d{4}\b/g) || [])];
  if (!tokens.length) return { validFrom: null, validTo: null, dateText: '' };
  let validFrom;
  let validTo = null;
  if (tokens.length >= 2 && /\sпо\s/i.test(joined)) {
    validFrom = isoFromRu(tokens[0]);
    validTo = isoFromRu(tokens[1]);
  } else {
    validFrom = isoFromRu(tokens[0]);
  }
  const dateText = validTo ? `${tokens[0]} — ${tokens[1]}` : tokens[0];
  return { validFrom, validTo, dateText };
}

function productName(value) {
  return cleanText(value).replace(/^[*•·]\s*/, '').trim();
}

function makeOffer(row, rowIndex, name, unitRaw, priceRaw, articleRaw) {
  const cleanName = productName(name);
  const normalized = normName(cleanName);
  const unit = normUnit(unitRaw);
  const price = parsePrice(priceRaw);
  if (!cleanName || !normalized || price === null) return null;
  return {
    key: `${unit}|${normalized}`,
    name: cleanName,
    normName: normalized,
    unit,
    unitRaw: cleanText(unitRaw),
    price,
    article: cleanArticle(articleRaw),
    row: rowIndex + 1,
  };
}

function parseSupplierSheet(sheetName, rows, supplierId) {
  const headerIndex = rows.findIndex((row) => PRICE_HEADER_FINDERS[supplierId]?.(row));
  if (headerIndex < 0) return null;
  const headerRow = rows[headerIndex] || [];
  // У Хореки бывает то одна колонка цены, то две («без НДС» и «с НДС»).
  // Берём последнюю колонку, начинающуюся с «Цена»: это цена с НДС.
  const horekaPriceColumn = headerRow.reduce(
    (found, cell, column) => (normName(cell).startsWith('цена') ? column : found),
    -1,
  );
  const offers = [];
  for (let index = headerIndex + 1; index < rows.length; index += 1) {
    const row = rows[index] || [];
    let offer;
    if (supplierId === 'fruitmaster') {
      offer = makeOffer(row, index, row[0], row[5], row[8], null);
    } else if (supplierId === 'felisa') {
      offer = makeOffer(row, index, row[2], row[7], row[8], row[0]);
    } else {
      // Формат Хореки меняется: 2.12 — цена в колонке 6, 16.12 — цены в 7 и 8,
      // 23.12 — только цена с НДС в колонке 7. Ориентируемся на заголовок.
      const priceRaw = horekaPriceColumn >= 0
        ? row[horekaPriceColumn]
        : (parsePrice(row[8]) !== null ? row[8] : row[6]);
      offer = makeOffer(row, index, row[0], row[3], priceRaw, null);
    }
    if (offer) offers.push(offer);
  }
  const validity = extractValidity(rows.slice(0, headerIndex));
  return { supplierId, sheetName, headerRow: headerIndex + 1, offers, ...validity };
}

function detectSupplier(sheetName, rows, fileName) {
  const label = `${sheetName} ${fileName}`.toLowerCase();
  if (label.includes('фрукт')) return 'fruitmaster';
  if (label.includes('фелис')) return 'felisa';
  if (label.includes('хорек')) return 'horeka';
  const head = rows
    .slice(0, 35)
    .flat()
    .map((value) => (typeof value === 'string' ? value.toLowerCase() : ''))
    .join(' ');
  if (head.includes('фруктмастер') || head.includes('фрукт мастер')) return 'fruitmaster';
  if (head.includes('фелиса')) return 'felisa';
  if (head.includes('хорекаэкспресс') || head.includes('хорека')) return 'horeka';
  for (const supplierId of Object.keys(PRICE_HEADER_FINDERS)) {
    if (rows.some((row) => PRICE_HEADER_FINDERS[supplierId](row))) return supplierId;
  }
  return null;
}

function parseOrderSheet(rows) {
  const headerIndex = rows.findIndex(
    (row) => normName(row[1]) === 'наименование' || normName(row[0]) === 'наименование',
  );
  if (headerIndex < 0) return [];
  const nameColumn = normName(rows[headerIndex][1]) === 'наименование' ? 1 : 0;
  const names = [];
  const seen = new Set();
  for (let index = headerIndex + 1; index < rows.length; index += 1) {
    const row = rows[index] || [];
    if (typeof row[nameColumn] !== 'string') continue;
    const name = productName(row[nameColumn]);
    if (!name) continue;
    const key = normName(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    names.push(name);
  }
  return names;
}

export async function parsePriceWorkbookBuffer(buffer, fileName) {
  const fileHash = await sha256Hex(buffer);
  const workbook = XLSX.read(buffer, { type: 'array', cellDates: true, raw: true });
  const snapshots = [];
  const ignoredSheets = [];
  let orderNames = [];
  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    const rows = XLSX.utils.sheet_to_json(sheet, {
      header: 1,
      raw: true,
      defval: null,
      blankrows: true,
    });
    if (normName(sheetName) === 'заказ') {
      const parsed = parseOrderSheet(rows);
      if (parsed.length) orderNames = parsed;
      continue;
    }
    const supplierId = detectSupplier(sheetName, rows, fileName);
    if (!supplierId) {
      if (rows.some((row) => row.some((cell) => cell !== null && cell !== ''))) {
        ignoredSheets.push(sheetName);
      }
      continue;
    }
    const parsed = parseSupplierSheet(sheetName, rows, supplierId);
    if (!parsed || !parsed.offers.length) {
      ignoredSheets.push(sheetName);
      continue;
    }
    snapshots.push({
      id: `${supplierId}-${fileHash.slice(0, 12)}`,
      supplierId,
      fileName,
      fileHash,
      sheetName,
      importedAt: new Date().toISOString(),
      ...parsed,
    });
  }
  return { fileName, fileHash, snapshots, ignoredSheets, orderNames };
}

function snapshotDateRank(snapshot) {
  const from = String(snapshot.validFrom || '');
  const to = String(snapshot.validTo || '');
  return to > from ? to : from;
}

/**
 * Какой снимок поставщика выбрать, если в папке/архиве несколько его прайсов.
 * Сначала — более свежий период действия, если даты распознаны у обоих файлов.
 * Если дату не удалось прочитать, её отсутствие не мешает выбрать новый файл:
 * более новый файл (по времени изменения) может заменить старый, если в нём
 * не меньше 75% строк; тендерная выжимка (104 из 2336) так не проходит.
 * Старый полный прайс может победить более свежую выжимку, только если он
 * существенно полнее (в 2+ раза). Без времени изменения — прежний выбор по полноте.
 */
export function preferPriceSnapshot(candidate, previous, candidateModifiedAt = 0, previousModifiedAt = 0) {
  if (!previous) return true;
  const candidateDate = snapshotDateRank(candidate);
  const previousDate = snapshotDateRank(previous);
  if (candidateDate && previousDate && candidateDate !== previousDate) return candidateDate > previousDate;
  const candidateCount = candidate.offers?.length || 0;
  const previousCount = previous.offers?.length || 0;
  const candidateModified = Number(candidateModifiedAt) || 0;
  const previousModified = Number(previousModifiedAt) || 0;
  if (candidateModified > previousModified) {
    return candidateCount >= previousCount * 0.75;
  }
  if (previousModified > candidateModified) {
    return candidateCount >= previousCount * 2;
  }
  return candidateCount > previousCount;
}

/**
 * Разбирает ZIP с прайсами. Внутри может быть несколько книг разных поставщиков.
 * Для одного поставщика оставляем более свежий снимок, а при равных датах —
 * самый полный: «Эссе Тендер» (104 позиции) не затирает полный прайс (2336 позиций).
 */
export async function parsePriceArchiveBuffer(buffer, fileName) {
  const entries = unzipSync(new Uint8Array(buffer));
  const members = Object.keys(entries)
    .filter((name) => {
      if (name.startsWith('__MACOSX')) return false;
      if (name.split('/').pop().startsWith('~$')) return false;
      return /\.(xls|xlsx)$/i.test(name);
    })
    .sort();
  if (!members.length) throw new Error('В ZIP-архиве нет файлов .xls или .xlsx');
  const snapshotsBySupplier = new Map();
  const ignoredSheets = [];
  const orderNames = [];
  const orderSeen = new Set();
  for (const member of members) {
    const innerName = member.split('/').pop();
    const entry = entries[member];
    const arrayBuffer = entry.buffer.slice(entry.byteOffset, entry.byteOffset + entry.byteLength);
    try {
      const parsed = await parsePriceWorkbookBuffer(arrayBuffer, innerName);
      for (const snapshot of parsed.snapshots) {
        const previous = snapshotsBySupplier.get(snapshot.supplierId);
        if (preferPriceSnapshot(snapshot, previous)) {
          snapshotsBySupplier.set(snapshot.supplierId, snapshot);
        }
      }
      for (const ignored of parsed.ignoredSheets) ignoredSheets.push(`${innerName}: ${ignored}`);
      for (const name of parsed.orderNames) {
        const key = normName(name);
        if (!orderSeen.has(key)) {
          orderSeen.add(key);
          orderNames.push(name);
        }
      }
    } catch (error) {
      ignoredSheets.push(`${innerName}: ${error.message}`);
    }
  }
  return {
    fileName,
    isArchive: true,
    memberCount: members.length,
    snapshots: [...snapshotsBySupplier.values()],
    ignoredSheets,
    orderNames,
  };
}

export async function parsePriceSourceBuffer(buffer, fileName) {
  if (/\.zip$/i.test(fileName)) return parsePriceArchiveBuffer(buffer, fileName);
  return parsePriceWorkbookBuffer(buffer, fileName);
}

// ==== Алкоголь: остатки «Бонвин» ====
function articleKey(value) {
  return cleanArticle(value).replace(/^0+/, '') || '0';
}

function stockDateFromName(fileName) {
  const iso = String(fileName).match(/(20\d{2})[-_.](\d{2})[-_.](\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const ru = String(fileName).match(/(\d{1,2})[._-](\d{1,2})[._-](\d{2,4})/);
  if (ru) {
    const year = Number(ru[3]) < 100 ? 2000 + Number(ru[3]) : Number(ru[3]);
    return `${year}-${ru[2].padStart(2, '0')}-${ru[1].padStart(2, '0')}`;
  }
  return null;
}

function localDate(ms) {
  const date = new Date(ms || Date.now());
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate(),
  ).padStart(2, '0')}`;
}

function alcoholStockNumber(value) {
  if (typeof value === 'string') {
    return Number(value.replace(/\u00a0/g, '').replace(/\s+/g, '').replace(',', '.'));
  }
  return value;
}

function parseAlcoholWorkbook(buffer) {
  const workbook = XLSX.read(buffer, { type: 'array', cellDates: false, raw: true });
  for (const sheetName of workbook.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], {
      header: 1,
      raw: true,
      defval: null,
      blankrows: true,
    });
    const headerIndex = rows.findIndex(
      (row) =>
        /артикул/i.test(cleanText(row[0])) &&
        /номенклатура|наименование/i.test(cleanText(row[1])) &&
        /свободно/i.test(cleanText(row[2])),
    );
    if (headerIndex >= 0) {
      const items = [];
      const seen = new Set();
      let skipped = 0;
      for (let index = headerIndex + 1; index < rows.length; index += 1) {
        const row = rows[index] || [];
        const article = cleanArticle(row[0]);
        const name = cleanText(row[1]);
        const stock = alcoholStockNumber(row[2]);
        if (!article || !name || !Number.isFinite(stock) || stock < 0) {
          skipped += 1;
          continue;
        }
        const key = articleKey(article);
        if (seen.has(key)) {
          skipped += 1;
          continue;
        }
        seen.add(key);
        items.push({ article, articleKey: key, name, stock });
      }
      if (items.length) {
        return { sheetName, headerRow: headerIndex + 1, items, skipped, stockKind: 'alcohol' };
      }
    }

    // Второй формат «Остатки товаров на складах …» (с сериями):
    // «Номенклатура», «Артикул», «Ед. изм.», «Итого». Первая строка
    // артикула — итог по нему, следующие строки — серии; их не прибавляем.
    let detailHeaderIndex = -1;
    let columns = null;
    for (let index = 0; index < rows.length; index += 1) {
      const cells = (rows[index] || []).map(cleanText);
      const nameCol = cells.findIndex((cell) => /^номенклатура$/i.test(cell));
      const articleCol = cells.findIndex((cell) => /^артикул$/i.test(cell));
      const unitCol = cells.findIndex((cell) => /^ед\.?\s*изм\.?$/i.test(cell));
      if (nameCol < 0 || articleCol <= nameCol || unitCol <= articleCol) continue;
      const qtyCol = cells.findIndex((cell, cellIndex) => cellIndex > unitCol && /^итого$/i.test(cell));
      if (qtyCol >= 0) {
        detailHeaderIndex = index;
        columns = { nameCol, articleCol, unitCol, qtyCol };
        break;
      }
    }
    if (detailHeaderIndex >= 0) {
      let stockDate = null;
      for (let index = 0; index <= detailHeaderIndex && !stockDate; index += 1) {
        for (const cell of rows[index] || []) {
          const match = String(cell ?? '').match(/Период:\s*(\d{1,2})\.(\d{1,2})\.(\d{4})/);
          if (match) {
            stockDate = `${match[3]}-${match[2].padStart(2, '0')}-${match[1].padStart(2, '0')}`;
            break;
          }
        }
      }
      const items = [];
      const seen = new Set();
      let skipped = 0;
      for (let index = detailHeaderIndex + 1; index < rows.length; index += 1) {
        const row = rows[index] || [];
        const article = cleanArticle(row[columns.articleCol]);
        const name = cleanText(row[columns.nameCol]);
        const unit = cleanText(row[columns.unitCol]);
        if (!article || !name || !unit) {
          skipped += 1;
          continue;
        }
        const key = articleKey(article);
        if (seen.has(key)) {
          skipped += 1;
          continue;
        }
        seen.add(key);
        const rawStock = alcoholStockNumber(row[columns.qtyCol]);
        const stock = Number.isFinite(rawStock) ? rawStock : 0;
        if (stock < 0) {
          skipped += 1;
          continue;
        }
        items.push({ article, articleKey: key, name, stock, unit });
      }
      if (items.length) {
        return {
          sheetName,
          headerRow: detailHeaderIndex + 1,
          items,
          skipped,
          stockKind: 'nonalcohol',
          stockDate,
        };
      }
    }
  }
  throw new Error(
    'В файле не найдена таблица остатков: ожидались столбцы «Номенклатура.Артикул / Номенклатура / Свободно» или «Номенклатура / Артикул / Ед. изм. / Итого».',
  );
}

export async function parseAlcoholSourceBuffer(buffer, fileName, lastModified) {
  const fileHash = await sha256Hex(buffer);
  let innerFileName = fileName;
  let workbookBuffer = new Uint8Array(buffer);
  if (fileName.toLowerCase().endsWith('.zip')) {
    const entries = unzipSync(new Uint8Array(buffer));
    const names = Object.keys(entries)
      .filter((name) => {
        if (name.startsWith('__MACOSX')) return false;
        if (name.split('/').pop().startsWith('~$')) return false;
        return /\.(xls|xlsx)$/i.test(name);
      })
      .sort();
    if (!names.length) throw new Error('В ZIP-архиве нет файла .xls или .xlsx');
    innerFileName = names[0].split('/').pop();
    workbookBuffer = entries[names[0]];
  }
  const parsed = parseAlcoholWorkbook(workbookBuffer);
  return {
    ...parsed,
    fileHash,
    sourceFileName: fileName,
    innerFileName,
    stockDate: stockDateFromName(fileName) || parsed.stockDate || localDate(lastModified),
  };
}
