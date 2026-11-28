// The app's theme choice, shared with the marketing site: its toggle stores
// 'day' or 'night' under zs-theme, and no stored value means "follow the
// system". Kept apart from React so the choice is one small, testable rule.
export type ThemeChoice = 'system' | 'day' | 'night';
export type Theme = 'day' | 'night';

const KEY = 'zs-theme';

export function themeChoice(): ThemeChoice {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'day' || v === 'night' ? v : 'system';
  } catch {
    return 'system';
  }
}

/** The theme a choice comes to, given whether the system prefers dark. */
export const resolveTheme = (choice: ThemeChoice, systemDark: boolean): Theme =>
  (choice === 'system' ? (systemDark ? 'night' : 'day') : choice);

const systemDark = () => typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;

/** Puts a choice into effect on the page, without storing it. */
export function showTheme(choice: ThemeChoice): Theme {
  const theme = resolveTheme(choice, systemDark());
  document.documentElement.dataset.theme = theme;
  document.querySelectorAll<HTMLMetaElement>('meta[name=theme-color]').forEach((m) => { m.content = theme === 'night' ? '#1C1815' : '#FBF7F2'; });
  return theme;
}

/** Stores a choice and puts it into effect. */
export function setThemeChoice(choice: ThemeChoice): Theme {
  try {
    if (choice === 'system') localStorage.removeItem(KEY); else localStorage.setItem(KEY, choice);
  } catch { /* private mode: the choice lasts for this page only */ }
  return showTheme(choice);
}
