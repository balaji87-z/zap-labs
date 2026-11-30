// The part types the Inspector's Type field offers.

export const PART_TYPES = [
  'generic', 'resistor', 'capacitor', 'inductor', 'potentiometer', 'led', 'diode',
  'transistor', 'npn', 'pnp', 'nmos', 'pmos', 'opamp',
  'ic', 'module', 'connector', 'sensor', 'supply',
];

/**
 * The choices for the selected parts: the list above, then any type one of
 * them has that the list lacks (a board made elsewhere may type a part
 * `esp32`), so the field always shows the type a part really has.
 */
export function typeOptions(current: Array<string | null | undefined>): string[] {
  const out = [...PART_TYPES];
  for (const type of current) {
    if (type && !out.includes(type)) out.push(type);
  }
  return out;
}
