// Player accent color. Always the color Owlbear reports for that player (party/player API),
// never a value from the roll message; validated because it ends up in an inline CSS variable.

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGB = /^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(?:,\s*(?:0|1|0?\.\d+)\s*)?\)$/i;

/** A safe CSS color string, or null (the card then uses the neutral accent). */
export function safeColor(c: string | null | undefined): string | null {
  if (typeof c !== "string") return null;
  const v = c.trim();
  return HEX.test(v) || RGB.test(v) ? v : null;
}

/** Inline style that scopes the accent to ONE element tree (no leaking between notifications). */
export function accentStyle(c: string | null | undefined): Record<string, string> | undefined {
  const color = safeColor(c);
  return color ? { "--player": color } : undefined;
}
