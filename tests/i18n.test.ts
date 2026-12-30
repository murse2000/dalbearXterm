import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import messages from '../src/ui-text.json';
import { formatUi, languages, setLanguage, tr } from '../src/i18n';

test('all UI strings have three complete translations with the same placeholders', () => {
  const fields = (s: string) => (s.match(/__APP_VERSION__|\{\d+\}/g) ?? []).sort();
  for (const [source, translations] of Object.entries(messages)) {
    assert.equal(translations.length, languages.length - 1, source);
    for (const text of translations) {
      assert.ok(text.trim() && !/[가-힣]/.test(text), source);
      assert.deepEqual(fields(text), fields(source), source);
    }
  }
});

test('Korean markup and accessibility labels have translations', () => {
  const html = readFileSync('src/index.html', 'utf8').replaceAll('&gt;', '>');
  for (const match of html.matchAll(/(?:title|aria-label|placeholder|alt)="([^"]+)"|>([^<>]+)</g)) {
    const text = (match[1] ?? match[2]).trim();
    if (/[가-힣]/.test(text) && text !== '한국어') assert.ok(Object.hasOwn(messages, text), text);
  }
});

test('language fallback, whitespace and user-supplied names are preserved', () => {
  try {
    for (const [lang, word] of [['en', 'Save'], ['ja', '保存'], ['zh-CN', '保存'], ['ko', '저장']]) {
      setLanguage(lang);
      assert.equal(tr(' 저장 '), ' ' + word + ' ');
      assert.equal(tr('로그 저장 / 사용자 입력'), '로그 저장 / 사용자 입력');
      const name = '저장 $& {1}';
      assert.ok(formatUi('“{0}” 탭 {1}/{2}개 복원', name, 1, 2).includes(name));
    }
    assert.equal(setLanguage('unknown'), 'ko');
  } finally { setLanguage('ko'); }
});
