import { BRAND } from './brand';
export type ThemeChoice = 'system' | 'light' | 'dark';
const KEY = 'liminal-theme';

export function loadTheme(): ThemeChoice {
  try {
    const v = localStorage.getItem(KEY);
    if (v === 'light' || v === 'dark' || v === 'system') return v;
  } catch {
    /* storage unavailable */
  }
  return 'system';
}

export function applyTheme(choice: ThemeChoice) {
  const root = document.documentElement;
  if (choice === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', choice);
  // The browser's own bar follows the chosen theme: night or morning (item 31).
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    const own = meta.media.includes('dark') ? BRAND.themeColorDark : BRAND.themeColorLight;
    meta.content = choice === 'system' ? own : choice === 'dark' ? BRAND.themeColorDark : BRAND.themeColorLight;
  }
  try {
    localStorage.setItem(KEY, choice);
  } catch {
    /* storage unavailable */
  }
}
