import {
  hashPreviewToken,
  newPreviewToken,
  PREVIEW_TOKEN_PATTERN,
  previewTokenMatches,
} from './store-preview';

describe('preview link tokens', () => {
  it('[BE-PREV-001] a token is long, URL safe and different every time, and only the matching hash accepts it', () => {
    const a = newPreviewToken();
    const b = newPreviewToken();
    expect(a).toMatch(PREVIEW_TOKEN_PATTERN);
    expect(a).not.toBe(b);
    expect(previewTokenMatches(a, hashPreviewToken(a))).toBe(true);
    expect(previewTokenMatches(b, hashPreviewToken(a))).toBe(false);
    expect(previewTokenMatches(a, null)).toBe(false);
    expect(previewTokenMatches(a, 'nonsense')).toBe(false);
  });

  it('[BE-PREV-002] anything that is not a token never matches, even if its hash is stored', () => {
    for (const bad of [undefined, null, 5, '', 'short', `${'a'.repeat(43)}x`]) {
      expect(previewTokenMatches(bad, hashPreviewToken(String(bad)))).toBe(
        false,
      );
    }
  });
});
