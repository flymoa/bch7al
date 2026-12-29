import { productKey } from './format';
import { productIcon, type GuessIcon } from './icons';

const specificCategories = {
  potato: /(?:^| )(?:pommes? de terre|potatoes|potato|batata|بطاطا|بطاطس)(?: |$)/,
  onion: /(?:^| )(?:oignons?|onions?|bsla|بصل|بصله)(?: |$)/,
  butter: /(?:^| )(?:beurre|butter|zebda|smen|زبدة|زبده)(?: |$)/,
  chocolate: /(?:^| )(?:chocolat|chocolate|choco|شوكولاته|شكلاط)(?: |$)/,
  cola: /(?:^| )(?:coca|cola|pepsi|كوكا|بيبسي)(?: |$)/,
  toothpaste: /(?:^| )(?:dentifrice|toothpaste|معجون الاسنان)(?: |$)/,
  water: /(?:^(?:eau|water|ماء)(?: |$)|(?:^| )(?:sidi ali|ain saiss|oulmes)(?: |$))/,
  milk: /(?:^| )(?:حليب|لبن|ياغورت)(?: |$)/,
  egg: /(?:^| )(?:بيض)(?: |$)/,
  bread: /(?:^| )(?:خبز)(?: |$)/,
  oil: /(?:^| )(?:زيت)(?: |$)/,
} as const;

const illustrationsByCategory = {
  dairy: 'milk', egg: 'egg', bread: 'bread', grains: 'grains', bottle: 'oil',
  coffee: 'tea', meat: 'meat', fish: 'fish', shrimp: 'fish', veg: 'veg',
  pepper: 'veg', herbs: 'herbs', fruit: 'fruit', drink: 'pack',
  sweets: 'pack', cleaning: 'cleaning', paper: 'pack',
} as const satisfies Partial<Record<GuessIcon, string>>;

export function productCategory(name: string) {
  const key = productKey(name);
  for (const category of Object.keys(specificCategories) as (keyof typeof specificCategories)[]) {
    if (specificCategories[category].test(key)) return category;
  }
  const category = productIcon(name);
  return category in illustrationsByCategory
    ? illustrationsByCategory[category as keyof typeof illustrationsByCategory]
    : 'pack';
}
