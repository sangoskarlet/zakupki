// Единицы, которые поставщик видит в тексте заказа.
// Для «Романо» и «Салата Айсберг» количество и цены в заявке остаются в кг,
// но в текст заказа по договорённости пишется «шт».
const ORDER_TEXT_PIECE_IDS = new Set(['p_96f8d76a', 'p_9ebd0820']);
const ORDER_TEXT_PIECE_NAMES = new Set(['романо', 'салат романо', 'айсберг', 'салат айсберг']);

export function orderTextUnit(row) {
  const name = String(row?.name || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^a-zа-я0-9]+/g, ' ')
    .trim();
  if (ORDER_TEXT_PIECE_IDS.has(row?.productId) || ORDER_TEXT_PIECE_NAMES.has(name)) return 'шт';
  return row?.unit || '';
}
