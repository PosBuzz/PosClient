const escape = (value: string) => value.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The browser icon of a shop with no icon of its own: its first letter on its colour */
export function shopIcon(name: string, background: string, color: string): string {
  const letter = Array.from(new Intl.Segmenter().segment(name.trim()), (part) => part.segment)[0] ?? 'S';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${escape(background)}"/><text x="32" y="43" font-family="system-ui,sans-serif" font-size="34" font-weight="700" text-anchor="middle" fill="${escape(color)}">${escape(letter.toUpperCase())}</text></svg>`;
}
