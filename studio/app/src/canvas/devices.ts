// Model parameters of the semiconductor parts the solver knows by part number
// (P28 A-06, tasks/plan-studio-3d-sim-agent.md). A part that is not modelled
// from its own datasheet says so in a note, which the solver passes on with
// its result.

/** Ebers-Moll transport parameters of a bipolar transistor. */
export interface BjtParams {
  /** 1 for NPN, −1 for PNP: the sign the solver gives voltages and currents. */
  polarity: 1 | -1;
  /** Transport saturation current, in amps. */
  is: number;
  /** Forward current gain βF. */
  bf: number;
  /** Reverse current gain βR. */
  br: number;
  /** Absolute maximum collector current, in amps. */
  icMax: number;
}

// A transistor with no datasheet figures of its own. The roadmap (A-06) sets
// βF, Is and the collector limit. It sets no βR, and 1 is a choice made here,
// not a figure from a datasheet: the reverse gain has to be above zero for
// Is/βR to exist, and a transistor wired backwards should amplify little.
const GENERIC_BJT = { is: 1e-14, bf: 100, br: 1, icMax: 0.2 } as const;

/** What a transistor modelled with the generic figures says. */
export const GENERIC_BJT_NOTE = 'modelled as a generic small-signal transistor (β 100)';

// The part numbers known here, in lower case as they are searched for, with
// the polarity of each. The split is the one the schematic draws them by
// (NPN_RE and PNP_RE in studio/site/js/viewer/schematic.mjs; roadmap A-02),
// so a part is modelled with the polarity it is drawn with.
//
// A row takes a figure of its own (hFE at 10 mA, absolute maximum Ic) only
// with its datasheet, maker and document number, cited beside the number. No
// row carries one: a named part is modelled with the generic figures and its
// note says that.
const BJT_PARTS: ReadonlyArray<readonly [part: string, polarity: 1 | -1]> = [
  ['2n2222', 1],
  ['2n3904', 1],
  ['bc547', 1],
  ['bc337', 1],
  ['2n3906', -1],
  ['bc557', -1],
  ['bc327', -1],
];

/**
 * Model parameters for a placed transistor, honest about fallbacks. The part
 * number is looked for in the value, where it usually is, and then in the
 * name. A transistor that names no known part is an NPN unless its value or
 * its name says PNP.
 */
export function bjtParams(value: string | undefined | null, name: string): { p: BjtParams; note?: string } {
  const texts = [value, name].map((text) => String(text || '').toLowerCase());
  for (const text of texts) {
    const row = BJT_PARTS.find(([part]) => text.includes(part));
    if (row) {
      const [part, polarity] = row;
      return {
        p: { polarity, ...GENERIC_BJT },
        note: `the ${part.toUpperCase()}'s datasheet figures are not in the model — ${GENERIC_BJT_NOTE}`,
      };
    }
  }
  const polarity = texts.some((text) => text.includes('pnp')) ? -1 : 1;
  return { p: { polarity, ...GENERIC_BJT }, note: GENERIC_BJT_NOTE };
}
