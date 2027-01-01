/**
 * Nutrition targets shown in the app, and the published source behind each one.
 *
 * Rule: a health number or statement may only be displayed if it has an entry in
 * NUTRITION_STATEMENTS with at least one source that supports that exact statement.
 * nutrition.test.ts enforces it. Sources were opened and read on 2027-01-01.
 */

export type NutritionSource = {
  id: string;
  title: string;
  publisher: string;
  /** Publication or last-review date as printed by the publisher. */
  date: string | null;
  /** Where in the document the supporting text is. */
  locator: string | null;
  url: string;
};

export const NUTRITION_SOURCES = {
  dga2020: {
    id: 'dga2020',
    title: 'Dietary Guidelines for Americans, 2020–2025',
    publisher: 'U.S. Department of Agriculture and U.S. Department of Health and Human Services',
    date: 'December 2020',
    locator:
      'Appendix 1, Table A1-2 (macronutrient ranges from the National Academies’ Dietary Reference Intakes); Appendix 2, Estimated Calorie Needs',
    url: 'https://www.dietaryguidelines.gov/sites/default/files/2021-03/Dietary_Guidelines_for_Americans-2020-2025.pdf',
  },
  dga2025: {
    id: 'dga2025',
    title: 'Dietary Guidelines for Americans, 2025–2030',
    publisher: 'U.S. Department of Agriculture and U.S. Department of Health and Human Services',
    date: null,
    locator: '“Eat the Right Amount for You”',
    url: 'https://www.realfood.gov/documents/DGA.pdf',
  },
  fdaLabel: {
    id: 'fdaLabel',
    title: 'How to Understand and Use the Nutrition Facts Label',
    publisher: 'U.S. Food and Drug Administration (FDA)',
    date: 'March 5, 2024',
    locator: 'Calories',
    url: 'https://www.fda.gov/food/nutrition-facts-label/how-understand-and-use-nutrition-facts-label',
  },
  cfr1019: {
    id: 'cfr1019',
    title: '21 CFR 101.9 – Nutrition labeling of food',
    publisher: 'U.S. Code of Federal Regulations (text hosted by Cornell Law School)',
    date: null,
    locator: 'Paragraph (c)(1)(i)(B): general factors of 4, 4 and 9 calories per gram',
    url: 'https://www.law.cornell.edu/cfr/text/21/101.9',
  },
  medlineRapid: {
    id: 'medlineRapid',
    title: 'Diet for rapid weight loss',
    publisher: 'MedlinePlus, U.S. National Library of Medicine (NIH)',
    date: 'Reviewed May 18, 2026',
    locator: 'Very Low-Calorie Diet (VLCD) and Low-Calorie Diet (LCD)',
    url: 'https://medlineplus.gov/ency/patientinstructions/000885.htm',
  },
  fdc: {
    id: 'fdc',
    title: 'FoodData Central',
    publisher: 'U.S. Department of Agriculture, Agricultural Research Service',
    date: null,
    locator: null,
    url: 'https://fdc.nal.usda.gov/',
  },
  off: {
    id: 'off',
    title: 'Open Food Facts – Terms of use, contribution and re-use',
    publisher: 'Open Food Facts (contributor-maintained database, ODbL)',
    date: null,
    locator: null,
    url: 'https://world.openfoodfacts.org/terms-of-use',
  },
} as const satisfies Record<string, NutritionSource>;

export type NutritionSourceId = keyof typeof NUTRITION_SOURCES;

export type NutritionStatement = {
  id: string;
  title: string;
  text: string;
  sources: NutritionSourceId[];
};

/** Share of daily calories used for the macro targets. Each sits inside the adult range below. */
export const MACRO_SPLIT = { protein: 0.25, carbs: 0.45, fat: 0.3 } as const;
/** Acceptable Macronutrient Distribution Ranges, adults 19+ (dga2020, Table A1-2). */
export const ADULT_AMDR = {
  protein: [0.1, 0.35],
  carbs: [0.45, 0.65],
  fat: [0.2, 0.35],
} as const;
/** Calories per gram (cfr1019). */
export const KCAL_PER_GRAM = { protein: 4, carbs: 4, fat: 9 } as const;

export const DEFAULT_CALORIE_GOAL = 1600;
/** Below this, the app shows the medical-supervision notice (medlineRapid). */
export const LOW_CALORIE_NOTICE_BELOW = 1200;

export function macroTargets(calorieGoal: number): { protein: number; carbs: number; fat: number } {
  const grams = (k: keyof typeof MACRO_SPLIT) =>
    Math.round((calorieGoal * MACRO_SPLIT[k]) / KCAL_PER_GRAM[k]);
  return { protein: grams('protein'), carbs: grams('carbs'), fat: grams('fat') };
}

export const NUTRITION_STATEMENTS = {
  calorieGoal: {
    id: 'calorieGoal',
    title: 'Daily calorie goal',
    text:
      'The app starts at 1,600 kcal until you set your own goal. That is the low end of the estimated range for adult women (1,600–2,400 kcal a day); the range for adult men is 2,000–3,000. Your needs depend on your age, sex, height, weight and activity, so 1,600 may not be right for you.',
    sources: ['dga2020', 'dga2025', 'fdaLabel'],
  },
  macroTargets: {
    id: 'macroTargets',
    title: 'Protein, carbs and fat targets',
    text:
      'Targets are 25% of your calorie goal from protein, 45% from carbohydrate and 30% from fat. This split is the app’s own default. Each share is within the recommended range for adults: protein 10–35%, carbohydrate 45–65% and fat 20–35% of calories.',
    sources: ['dga2020'],
  },
  kcalPerGram: {
    id: 'kcalPerGram',
    title: 'Turning calories into grams',
    text: 'Grams are worked out using 4 kcal per gram of protein, 4 per gram of carbohydrate and 9 per gram of fat.',
    sources: ['cfr1019'],
  },
  lowCalorie: {
    id: 'lowCalorie',
    title: 'Low calorie goals',
    text:
      'Low-calorie diets usually allow about 1,200–1,500 kcal a day for women and 1,500–1,800 for men, and should still be supervised by your healthcare provider. A very low-calorie diet (as few as 800 kcal a day) should only be used with your provider’s help.',
    sources: ['medlineRapid'],
  },
  foodValues: {
    id: 'foodValues',
    title: 'Calories and nutrients in foods',
    text:
      'Search results come from USDA FoodData Central and Open Food Facts, which is maintained by contributors and can contain errors. The app’s built-in common foods are approximate values. Check the product label when accuracy matters, and don’t use these values for medical decisions.',
    sources: ['fdc', 'off'],
  },
} as const satisfies Record<string, NutritionStatement>;

export type NutritionStatementId = keyof typeof NUTRITION_STATEMENTS;

/** Where a food's numbers came from, from its stored code. */
export function foodDataSource(code: string | null | undefined): string | null {
  if (!code) return null;
  if (code.startsWith('staple:')) return 'Approximate built-in value';
  if (code.startsWith('usda:')) return 'USDA FoodData Central';
  return 'Open Food Facts';
}
