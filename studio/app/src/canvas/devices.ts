// Model parameters of the semiconductor parts the solver knows by part number
// (P28 A-06, tasks/plan-studio-3d-sim-agent.md). A part that is not in the
// table says so in a note, which the solver passes on with its result.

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

// The two parameters none of the datasheets below states: the transport
// saturation current and the reverse gain. Is is the roadmap's figure for an unknown
// transistor (A-06). The roadmap sets no βR, and 1 is a choice made here, not
// a figure from a datasheet: the reverse gain has to be above zero for Is/βR
// to exist, and a transistor wired backwards should amplify little. A part
// with a row of its own below takes both from here as well.
const UNSTATED = { is: 1e-14, br: 1 } as const;

// A transistor that names no part known here (roadmap A-06).
const GENERIC_BJT = { ...UNSTATED, bf: 100, icMax: 0.2 } as const;

/** What a transistor modelled with the generic figures says. */
export const GENERIC_BJT_NOTE = 'modelled as a generic small-signal transistor (β 100)';

interface BjtRow {
  /** The part number in lower case, as it is searched for. */
  part: string;
  polarity: 1 | -1;
  bf: number;
  icMax: number;
}

// One row a part number, each from one datasheet named beside it. The
// polarity is also the one the schematic draws the part by (NPN_RE and PNP_RE
// in studio/site/js/viewer/schematic.mjs; roadmap A-02).
//
// bf is the lowest DC current gain (hFE) the sheet guarantees for the part
// number at the test current nearest 10 mA. No sheet here states a typical
// hFE at 10 mA: the 2N2222, 2N3904 and 2N3906 sheets give limits only, and the
// BC547, BC557, BC337 and BC327 sheets test at other currents and by gain
// group (A, B, C or -16, -25, -40). The guaranteed minimum holds for every
// device sold under the number, whichever group it is from.
// icMax is the absolute maximum continuous collector current.
// A PNP sheet states its currents and voltages negative: the magnitudes are
// entered, and `polarity` carries the sign.
const BJT_PARTS: readonly BjtRow[] = [
  // onsemi P2N2222A/D, Rev. 7, January 2013: hFE min 75 at IC 10 mA,
  // VCE 10 V; IC continuous 600 mAdc. Diotec Semiconductor "2N2222A",
  // version 2026-03-10, states the same two figures under the bare number.
  { part: '2n2222', polarity: 1, bf: 75, icMax: 0.6 },
  // onsemi 2N3903/D, Rev. 9, August 2021 (2N3903, 2N3904): hFE of the 2N3904
  // min 100, max 300 at IC 10 mA, VCE 1.0 V; IC continuous 200 mAdc.
  { part: '2n3904', polarity: 1, bf: 100, icMax: 0.2 },
  // onsemi BC546/D, Rev. 8, August 2021 (BC546B, BC547A, B, C, BC548B, C):
  // hFE of the BC547 min 110, max 800 at IC 2.0 mA, VCE 5.0 V, the only
  // test current it gives a limit for; IC continuous 100 mAdc.
  { part: 'bc547', polarity: 1, bf: 110, icMax: 0.1 },
  // Diotec Semiconductor "BC337 ... BC338", version 2026-03-30 (the sheet
  // carries no document number): hFE min 100 at IC 100 mA, VCE 1 V for group
  // -16, the lowest of its three groups and the lowest test current it
  // states; collector current (dc) 800 mA.
  { part: 'bc337', polarity: 1, bf: 100, icMax: 0.8 },
  // onsemi 2N3906/D, Rev. 4, February 2010: hFE min 100, max 300 at
  // IC 10 mA, VCE 1.0 V; IC continuous 200 mAdc.
  { part: '2n3906', polarity: -1, bf: 100, icMax: 0.2 },
  // onsemi BC556B/D, Rev. 3, March 2007 (BC556B, BC557A, B, C, BC558B): hFE
  // of the BC557 min 120, max 800 at IC −2.0 mA, VCE −5.0 V, the only test
  // current it gives a limit for; IC continuous −100 mAdc.
  { part: 'bc557', polarity: -1, bf: 120, icMax: 0.1 },
  // onsemi BC327-FCS/D, Rev. 2, January 2024: hFE1 min 100, max 630 at
  // IC −100 mA, VCE −1 V, the lowest test current it states; collector
  // current (DC) −800 mA.
  { part: 'bc327', polarity: -1, bf: 100, icMax: 0.8 },
];

/**
 * Model parameters for a placed transistor, honest about fallbacks. The part
 * number is looked for in the value, where it usually is, and then in the
 * name; a part found has its datasheet's gain and collector limit and no
 * note. A transistor that names no known part is the generic one, with a
 * note, and an NPN unless its value or its name says PNP.
 */
export function bjtParams(value: string | undefined | null, name: string): { p: BjtParams; note?: string } {
  const texts = [value, name].map((text) => String(text || '').toLowerCase());
  for (const text of texts) {
    const row = BJT_PARTS.find(({ part }) => text.includes(part));
    if (row) return { p: { polarity: row.polarity, ...UNSTATED, bf: row.bf, icMax: row.icMax } };
  }
  const polarity = texts.some((text) => text.includes('pnp')) ? -1 : 1;
  return { p: { polarity, ...GENERIC_BJT }, note: GENERIC_BJT_NOTE };
}
