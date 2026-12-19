// Прямой вызов Google Gemini API из браузера.
// Так распознавание не зависит от разрешения Apps Script script.external_request:
// фото уходит из браузера в Gemini, а разобранный ответ возвращается в облачный
// API только для сверки с каталогом и сохранения результата.

export const GEMINI_DEFAULT_MODEL = 'gemini-flash-latest';
export const GEMINI_FALLBACK_MODEL = 'gemini-flash-lite-latest';

/** Основная модель, затем резервные: при 503/429 пробуем следующую. */
export function geminiModelCandidates(primary) {
  const models = [];
  const add = (value) => {
    const model = String(value || '').trim();
    if (model && !models.includes(model)) models.push(model);
  };
  add(primary || GEMINI_DEFAULT_MODEL);
  add(GEMINI_DEFAULT_MODEL);
  add(GEMINI_FALLBACK_MODEL);
  return models;
}

export function isTransientGeminiStatus(status) {
  return [429, 500, 502, 503, 504].includes(Number(status));
}

export const PHOTO_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    items: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          product: { type: 'STRING' },
          quantity: { type: 'NUMBER' },
          unit: { type: 'STRING' },
          raw: { type: 'STRING' },
          confidence: { type: 'STRING', enum: ['HIGH', 'MEDIUM', 'LOW'] },
        },
        required: ['product', 'quantity', 'unit', 'raw', 'confidence'],
      },
    },
    notes: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['items', 'notes'],
};

export function buildPhotoPrompt(kind, metroNames, vegetableHints) {
  const lines = [
    'Ты помогаешь ресторану перенести рукописный заказ с бумажного бланка в приложение.',
    'На фото — заполненный от руки печатный бланк. Прочитай ТОЛЬКО строки, где в колонке «ЗАКАЗ» вписано количество (число, возможно с единицей измерения).',
    'Прочерки, галочки, пустые клетки и зачёркнутый текст игнорируй. Если число исправлено, бери итоговое незачёркнутое значение.',
    'Не придумывай количества: если строка пустая или стоит только прочерк или галочка, не включай её.',
    'Верни строго JSON по схеме. items — массив найденных позиций; notes — короткие замечания о том, что не удалось разобрать (или пустой массив).',
    'product — название товара из печатного бланка. Если товар дописан от руки и его нет в печатном списке, верни название от руки.',
    'quantity — числовое количество (десятичная точка, например 0.5). unit — единица как в бланке: кг, г, л, шт, п, уп и т. п.; если единицы нет — пустая строка.',
    'raw — краткая рукописная запись как на фото (например "7 кг"). confidence — HIGH (чётко читается), MEDIUM (есть сомнение), LOW (неразборчиво).',
    'Если в одной строке несколько количеств или сложная запись, выбери итоговое значение и опиши сомнение в notes. Одну позицию не дублируй.',
  ];
  if (kind === 'metro') {
    lines.push(
      'Это бланк «МЕТРО». Ниже полный печатный список товаров бланка — для строк из списка используй ТОЧНО эти названия в product:',
      (metroNames || []).map((name, index) => `${index + 1}. ${name}`).join('\n'),
    );
  } else {
    lines.push(
      'Это бланк «ОВОЩИ». Ниже возможные печатные названия (объединённый список двух версий бланка; ориентируйся на текст на фото — часть строк может отсутствовать):',
      (vegetableHints || []).join('; '),
    );
  }
  return lines.join('\n');
}

export function extractGeminiText(data) {
  const candidate = data && Array.isArray(data.candidates) ? data.candidates[0] : null;
  if (!candidate) {
    const reason =
      data && data.promptFeedback && data.promptFeedback.blockReason
        ? String(data.promptFeedback.blockReason)
        : 'ответ без кандидатов';
    throw new Error(`Gemini не вернул результат распознавания (${reason}).`);
  }
  const parts = (candidate.content && candidate.content.parts) || [];
  const text = parts.map((part) => part.text || '').join('').trim();
  if (!text) {
    throw new Error('Gemini вернул пустой ответ. Попробуйте сфотографировать бланк ещё раз.');
  }
  return text;
}

export function parseGeminiAnswer(text) {
  const unfenced = String(text || '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(unfenced);
  } catch {
    throw new Error('Не удалось разобрать ответ Gemini. Попробуйте ещё раз.');
  }
}

export function geminiErrorMessage(status, message, model) {
  if (status === 400 && /api key/i.test(message || '')) {
    return 'Ключ Gemini API не принят. Проверьте ключ в разделе «Распознавание фото».';
  }
  if (status === 403) {
    return 'Gemini API не дал доступ к распознаванию. Проверьте ключ и ограничения API-ключа.';
  }
  if (status === 429) {
    return 'Превышен лимит Gemini API. Подождите минуту и повторите распознавание.';
  }
  if (status === 404) {
    return `Модель «${model}» недоступна для этого ключа. Измените модель в настройках распознавания.`;
  }
  if (status === 503) {
    return 'Gemini API временно перегружен (503). Обычно это ненадолго — попробуйте ещё раз через 20–30 секунд.';
  }
  if ([500, 502, 504].includes(Number(status))) {
    return `Gemini API временно недоступен (${status}). Попробуйте ещё раз через 20–30 секунд.`;
  }
  return `Gemini API ответил ошибкой ${status}${message ? `: ${message}` : ''}`;
}
