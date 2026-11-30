// The component type of a semiconductor part picked by its label and value.
// A label says the family ("Transistor", "MOSFET"); the value, a part number,
// says which member it is. The names are the schematic's own (symbolFor), so
// the type a part is placed with is the symbol it is drawn as.
import { symbolFor } from '../../../site/js/viewer/schematic.mjs';

export type DeviceType = 'diode' | 'npn' | 'pnp' | 'nmos' | 'pmos' | 'opamp';

const DEVICE_TYPES: readonly string[] = ['diode', 'npn', 'pnp', 'nmos', 'pmos', 'opamp'];

/**
 * `diode`, `npn` or `pnp`, `nmos` or `pmos`, or `opamp` for a part with this
 * label and value; null when they name none of these. A label that says only
 * the family takes the member from the value: a transistor is an NPN and a
 * MOSFET is N-channel unless the value says otherwise. A label that says
 * nothing leaves it to the value alone.
 */
export function deviceTypeFor(label: string, value?: string | null): DeviceType | null {
  const said = String(label || '').trim();
  const number = String(value || '').trim();
  const id = symbolFor({ type: said, name: number, value: number });
  return DEVICE_TYPES.includes(id) ? (id as DeviceType) : null;
}
