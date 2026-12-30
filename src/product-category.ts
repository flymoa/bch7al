import { productKey } from './format';
import { productIcon, type GuessIcon } from './icons';

// First match wins. Product forms come before their flavors or ingredients.
const specificCategories = {
  toothpaste: /(?:^| )(?:dentifrice|toothpaste|معجون الاسنان)(?: |$)/,
  towel: /(?:^| )(?:torchons?|dish towels?)(?: |$)/,
  gum: /(?:^| )(?:chewing gum|chewinggum)(?: |$)/,
  cola: /(?:^| )(?:coca|cola|pepsi|كوكا|بيبسي)(?: |$)/,
  soda: /(?:^| )(?:boissons? gazeuses?|sodas?|fanta|hawaii?|sprite|7 up|7up|poms)(?: |$)/,
  yogurtDrink: /(?:^| )(?:fawakih|yaourt a boire|yogourt a boire|lben|leben|raib)(?: |$)/,
  coffee: /(?:^| )(?:cafe|coffee|nescafe|qahwa)(?: |$)/,
  wafer: /(?:^| )(?:gaufrettes?|wafers?)(?: |$)/,
  dessert: /(?:^| )(?:desserts?|flans?|danettes?|danett|tiramisu|creme dessert)(?: |$)/,
  cheese: /(?:^| )(?:fromages?|cheeses?|edam|acheese|oland slice|emmental|cheddar|jben|جبن)(?: |$)/,
  cream: /(?:^| )(?:creme(?: +(?:liquide|fraiche|gastro))?|crem)(?= |[0-9]|$)/,
  buns: /(?:^| )(?:pains? (?:a |pour )?burgers?|burgers? (?:[0-9]+p|bimbo)|buns?)(?: |$)/,
  sandwichBread: /(?:^| )(?:pain de mie|sandwich bread)(?: |$)/,
  poultry: /(?:^| )(?:poulets?|djaj|chicken|dinde|turkey|دجاج)(?: |$)/,
  meat: /(?:^| )(?:veau|boeuf|agneau|faux filet)(?: |$)/,
  oil: /(?:^| )(?:huiles?|oil|zit|زيت)(?: |$)/,
  olives: /(?:^| )(?:olives?|زيتون)(?: |$)/,
  avocado: /(?:^| )(?:avocats?|avocados?|افوكادو)(?: |$)/,
  salad: /(?:^| )(?:salade|laitue|lettuce)(?: |$)/,
  candy: /(?:^| )(?:bonbons?|confiserie|witors)(?: |$)/,
  potato: /(?:^| )(?:pommes? de terre|potatoes|potato|batata|بطاطا|بطاطس)(?: |$)/,
  onion: /(?:^| )(?:oignons?|onions?|bsla|بصل|بصله)(?: |$)/,
  butter: /(?:^| )(?:beurre|butter|zebda|smen|زبدة|زبده)(?: |$)/,
  chocolate: /(?:^| )(?:chocolat|chocolate|choco|شوكولاته|شكلاط)(?: |$)/,
  water: /(?:^(?:eau|water|ماء)(?: |$)|(?:^| )(?:sidi ali|ain saiss|oulmes)(?: |$))/,
  milk: /(?:^| )(?:حليب|لبن|ياغورت)(?: |$)/,
  egg: /(?:^| )(?:بيض)(?: |$)/,
  bread: /(?:^| )(?:خبز)(?: |$)/,
} as const;

const illustrationsByCategory = {
  dairy: 'milk', egg: 'egg', bread: 'bread', grains: 'grains', bottle: 'oil',
  coffee: 'tea', meat: 'meat', fish: 'fish', shrimp: 'fish', veg: 'veg',
  pepper: 'veg', herbs: 'herbs', fruit: 'fruit', drink: 'soda',
  sweets: 'candy', cleaning: 'cleaning', paper: 'pack',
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
