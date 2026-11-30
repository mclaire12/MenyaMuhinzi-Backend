import type { Language } from '../../../generated/prisma/client';

export type UssdMenuCode =
  | 'MAIN'
  | 'LANGUAGE'
  | 'LEARN'
  | 'CROP_LIST'
  | 'MY_COURSES'
  | 'CONTINUE'
  | 'PROGRESS'
  | 'ASSESSMENT_LIST'
  | 'ASSESSMENT_QUESTION'
  | 'COURSE_LIST'
  | 'COURSE_CONFIRM'
  | 'MODULE_LIST'
  | 'LESSON_LIST'
  | 'LESSON_CONTENT'
  | 'HELP'
  | 'BLOCKED'
  | 'UNKNOWN'
  | 'DISABLED';

const MAIN: Record<Language, string[]> = {
  rw: [
    'MENYAMUHINZI',
    'Murakaza neza!',
    'Hitamo serivisi:',
    '1. Kwiga imboga',
    '2. Amasomo nize',
    '3. Komeza aho nari ngeze',
    '4. Aho ngeze mu myigire',
    '5. Guhindura ururimi',
    '6. Ubufasha',
    '7. Ibizamini',
    '0. Gusohoka',
  ],
  en: [
    'MENYAMUHINZI',
    'Welcome!',
    'Choose a service:',
    '1. Learn vegetables',
    '2. My courses',
    '3. Continue where I stopped',
    '4. My learning progress',
    '5. Change language',
    '6. Help',
    '7. Assessments',
    '0. Exit',
  ],
};

const LANGUAGE: Record<Language, string[]> = {
  rw: ['Hitamo ururimi:', '1. Kinyarwanda', '2. Icyongereza', '0. Gusubira inyuma'],
  en: ['Choose language:', '1. Kinyarwanda', '2. English', '0. Back'],
};

const CROP_LIST: Record<Language, string[]> = {
  rw: ['Hitamo igihingwa:'],
  en: ['Choose a crop:'],
};

export const USSD_MENU_TEXT: Partial<Record<UssdMenuCode, Record<Language, string[]>>> = {
  MAIN,
  LANGUAGE,
  CROP_LIST,
};

export function menuLines(code: UssdMenuCode, language: Language, extra?: string[]): string[] {
  const base = USSD_MENU_TEXT[code]?.[language];
  if (base) return extra ? [...base, ...extra] : [...base];
  return extra ?? (language === 'rw' ? ['Hitamo igisubizo'] : ['Choose an option']);
}
