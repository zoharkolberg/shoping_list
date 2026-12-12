export const units = {
  piece: 'יח׳', kg: 'ק״ג', gram: 'גרם', liter: 'ליטר', ml: 'מ״ל',
  package: 'חבילה', bottle: 'בקבוק', can: 'קופסה', bag: 'שקית',
  pack: 'מארז', bunch: 'צרור',
};

export const categories = {
  produce: 'ירקות ופירות', bakery: 'לחמים ומאפים', dairy: 'חלב ותחליפים',
  eggs: 'ביצים', meat: 'בשר ועוף', fish: 'דגים', frozen: 'קפואים',
  canned: 'שימורים', pantry: 'אורז, פסטה וקטניות', baking: 'תבלינים ואפייה',
  sauces: 'שמנים ורטבים', snacks: 'חטיפים וממתקים', drinks: 'משקאות',
  household: 'ניקיון ומשק בית', personal: 'טיפוח והיגיינה', baby: 'תינוקות',
  pets: 'חיות מחמד', other: 'אחר',
};

export function normalizeName(name) {
  const normalized = name.normalize('NFKC').toLocaleLowerCase('he')
    .replace(/[\p{P}\s]+/gu, ' ').trim();
  return normalized === 'עגבניות' ? 'עגבנייה' : normalized;
}

export function itemFields(input) {
  const name = input.name.trim();
  const quantity = Number(input.quantity);
  const notes = input.notes.trim();
  if (!normalizeName(name) || name.length > 100 || !Number.isFinite(quantity) ||
      quantity <= 0 || notes.length > 500 || !Object.hasOwn(units, input.unit_id) ||
      typeof input.category_id !== 'string' || !input.category_id) {
    throw new Error('בדקו את שם הפריט, הכמות, היחידה, המחלקה וההערות.');
  }
  return { name, quantity, unit_id: input.unit_id, category_id: input.category_id, notes };
}
