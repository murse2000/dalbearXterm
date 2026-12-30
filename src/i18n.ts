import messages from './ui-text.json';

export const languages = ['ko', 'en', 'ja', 'zh-CN'] as const;
export type Language = typeof languages[number];
let language: Language = 'ko';

export function setLanguage(value: unknown): Language {
  language = languages.find(item => item === value) ?? 'ko';
  return language;
}

// Only look up complete application strings. Never substitute inside user data or terminal output.
export function tr(source: string): string {
  if (language === 'ko') return source;
  const key = source.trim();
  if (!Object.hasOwn(messages, key)) return source;
  const text = messages[key as keyof typeof messages][languages.indexOf(language) - 1];
  return source.replace(key, () => text);
}

export function formatUi(source: string, ...args: (string | number)[]): string {
  return tr(source).replace(/\{(\d+)\}/g, (token, index) => String(args[index] ?? token));
}
