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

/** Level-1 parameters of an enhancement MOSFET. */
export interface MosParams {
  /** 1 for N-channel, −1 for P-channel: the sign the solver gives voltages and currents. */
  polarity: 1 | -1;
  /** Gate threshold voltage, in volts, as a magnitude. */
  vth: number;
  /** Transconductance parameter Kp, in A/V². */
  kp: number;
  /** Channel-length modulation λ, in 1/V. */
  lambda: number;
  /** Absolute maximum continuous drain current, in amps. */
  idMax: number;
}

// None of the datasheets below states a channel-length modulation, and no
// figure is made up for one: with λ = 0 the drain current in saturation does
// not rise with the drain voltage. Every MOSFET here takes it.
const MOS_LAMBDA = 0;

// A MOSFET that names no part known here. The roadmap (A-06) sets Vth and Kp.
// It sets no drain limit, and 0.2 A is a choice made here: the limit of the
// generic transistor above.
const GENERIC_MOS = { vth: 2, kp: 0.1, lambda: MOS_LAMBDA, idMax: 0.2 } as const;

/** What a MOSFET modelled with the generic figures says. */
export const GENERIC_MOS_NOTE = 'modelled as a generic small-signal MOSFET (Vth 2 V)';

interface MosRow {
  /** The part number in lower case, as it is searched for. */
  part: string;
  polarity: 1 | -1;
  /** Gate threshold voltage, in volts. */
  vth: number;
  /** One on-resistance row of the datasheet: RDS(on) in ohms, at this gate
      voltage in volts and this drain current in amps. */
  rds: number;
  vgs: number;
  id: number;
  idMax: number;
  /** A letter after the part number that makes it another device, made on
      another process with figures of its own. */
  unlike?: string;
}

/**
 * Kp of the level-1 model that has on-resistance `rds` at gate voltage `vgs`
 * and drain current `id`: the triode equation Id = Kp·(Vov·Vds − Vds²/2), with
 * Vov = Vgs − Vth and λ = 0, solved for Kp at Vds = Id·RDS(on).
 */
export function kpFor(vth: number, vgs: number, id: number, rds: number): number {
  const vds = id * rds;
  return id / ((vgs - vth) * vds - (vds * vds) / 2);
}

// One row a part number, each from one datasheet named beside it. The channel
// is also the one the schematic draws the part by (NMOS_RE and PMOS_RE in
// studio/site/js/viewer/schematic.mjs; roadmap A-03).
//
// vth is the typical gate threshold where the sheet states one. Four sheets
// (IRLZ44N, IRF540, BS250, IRF9540) state only a minimum and a maximum, and
// for those vth is the middle of the two: a figure worked out here, which the
// sheet does not call typical.
// rds, vgs and id are one on-resistance row of the sheet, from which Kp is
// solved (kpFor): the row whose gate voltage is nearest 5 V, the level a
// microcontroller pin drives a gate at, and its typical figure where the
// sheet states one, otherwise its maximum.
// idMax is the absolute maximum continuous drain current.
// A P-channel sheet states its voltages and currents negative: the magnitudes
// are entered, and `polarity` carries the sign.
const MOS_PARTS: readonly MosRow[] = [
  // onsemi NDS7002A/D, Rev. 11, March 2025 (2N7000, 2N7002, NDS7002A): of the
  // 2N7000, VGS(th) typ 2.1 V at ID 1 mA; RDS(on) typ 1.8 Ω at VGS 4.5 V,
  // ID 75 mA; ID continuous 200 mA.
  { part: '2n7000', polarity: 1, vth: 2.1, rds: 1.8, vgs: 4.5, id: 0.075, idMax: 0.2 },
  // The same sheet: of the 2N7002, VGS(th) typ 2.1 V at ID 250 µA; RDS(on)
  // typ 1.7 Ω at VGS 5 V, ID 50 mA; ID continuous 115 mA.
  { part: '2n7002', polarity: 1, vth: 2.1, rds: 1.7, vgs: 5, id: 0.05, idMax: 0.115 },
  // onsemi BS170/D, Rev. 7, November 2017: VGS(Th) typ 2.0 V at ID 1.0 mA;
  // rDS(on) typ 1.8 Ω at VGS 10 V, ID 200 mA, the one row it has; ID 0.5 A.
  { part: 'bs170', polarity: 1, vth: 2.0, rds: 1.8, vgs: 10, id: 0.2, idMax: 0.5 },
  // International Rectifier IRLZ44NPbF, PD-94831: VGS(th) min 1.0 V, max
  // 2.0 V at ID 250 µA (no typical: 1.5 V is the middle); RDS(on) max 0.025 Ω
  // at VGS 5.0 V, ID 25 A (no typical); ID continuous 47 A at TC 25 °C.
  { part: 'irlz44n', polarity: 1, vth: 1.5, rds: 0.025, vgs: 5, id: 25, idMax: 47 },
  // Vishay Siliconix IRF540, document number 91021, Rev. C, 02-Aug-2021:
  // VGS(th) min 2.0 V, max 4.0 V at ID 250 µA (no typical: 3.0 V is the
  // middle); RDS(on) max 0.077 Ω at VGS 10 V, ID 17 A, the one row it has (no
  // typical); ID continuous 28 A at TC 25 °C.
  // The IRF540N is another device: Infineon IRF540NPbF, Rev. 2.1, states
  // RDS(on) max 44 mΩ and ID 33 A.
  { part: 'irf540', polarity: 1, vth: 3.0, rds: 0.077, vgs: 10, id: 17, idMax: 28, unlike: 'n' },
  // Diodes Incorporated BS250P, document number DS33014, Rev. 3-2, October
  // 2019: VGS(TH) min −1 V, max −3.5 V at ID −1 mA (no typical: 2.25 V is the
  // middle); RDS(ON) max 14 Ω at VGS −10 V, ID −200 mA, the one row it has (no
  // typical); ID continuous −230 mA.
  { part: 'bs250', polarity: -1, vth: 2.25, rds: 14, vgs: 10, id: 0.2, idMax: 0.23 },
  // Vishay Siliconix IRF9540, document number 91078, Rev. C, 16-Aug-2021:
  // VGS(th) min −2.0 V, max −4.0 V at ID −250 µA (no typical: 3.0 V is the
  // middle); RDS(on) max 0.20 Ω at VGS −10 V, ID −11 A, the one row it has (no
  // typical); ID continuous −19 A at TC 25 °C.
  // The IRF9540N is another device: International Rectifier IRF9540NPbF,
  // PD-94790A, states RDS(on) 0.117 Ω and ID −23 A.
  { part: 'irf9540', polarity: -1, vth: 3.0, rds: 0.2, vgs: 10, id: 11, idMax: 19, unlike: 'n' },
  // Alpha & Omega Semiconductor AO3401, Rev 6.1, February 2024 (the sheet
  // carries no document number): VGS(th) typ −0.9 V at ID −250 µA; RDS(ON) typ
  // 47 mΩ at VGS −4.5 V, ID −3.7 A; ID continuous −4 A at TA 25 °C.
  { part: 'ao3401', polarity: -1, vth: 0.9, rds: 0.047, vgs: 4.5, id: 3.7, idMax: 4 },
];

// A channel said in words, as the schematic reads it (PMOS_RE and
// P_CHANNEL_RE in studio/site/js/viewer/schematic.mjs).
const P_CHANNEL = /\bp-?mos|\bp[- ]?ch(an(nel)?)?\b/;

/**
 * Model parameters for a placed MOSFET, honest about fallbacks. The part
 * number is looked for in the value, where it usually is, and then in the
 * name; a part found has its datasheet's threshold, the Kp that gives its
 * datasheet's on-resistance, and its drain limit, with no note. A MOSFET that
 * names no known part is the generic one, with a note, and N-channel unless
 * its value or its name says P-channel.
 */
export function mosParams(value: string | undefined | null, name: string): { p: MosParams; note?: string } {
  const texts = [value, name].map((text) => String(text || '').toLowerCase());
  for (const text of texts) {
    for (const row of MOS_PARTS) {
      const at = text.indexOf(row.part);
      if (at < 0) continue;
      const p: MosParams = {
        polarity: row.polarity, vth: row.vth, kp: kpFor(row.vth, row.vgs, row.id, row.rds), lambda: MOS_LAMBDA, idMax: row.idMax,
      };
      const part = row.part.toUpperCase();
      const suffix = text.charAt(at + row.part.length);
      if (row.unlike && suffix === row.unlike) {
        return { p, note: `the ${part}${suffix.toUpperCase()} is a different device from the ${part} — modelled with the ${part}'s figures` };
      }
      return { p };
    }
  }
  const polarity = texts.some((text) => P_CHANNEL.test(text)) ? -1 : 1;
  return { p: { polarity, ...GENERIC_MOS }, note: GENERIC_MOS_NOTE };
}

/** Parameters of an op-amp whose output is limited by its supply pins. */
export interface OpampParams {
  /** DC open-loop voltage gain, in V/V. */
  a0: number;
  /** Gain-bandwidth product, in hertz. */
  gbw: number;
  /** How far below its positive supply the output stops, in volts. */
  headHigh: number;
  /** How far above its negative supply the output stops, in volts. */
  headLow: number;
  /** Output current above which the solver warns, in amps; Infinity when the
      datasheet states no short-circuit current, so nothing is checked. */
  iscMax: number;
}

// An op-amp that names no part known here (roadmap A-06). The roadmap sets no
// output current for it, and none is made up: an ideal output has no limit.
const GENERIC_OPAMP = { a0: 1e5, gbw: 1e6, headHigh: 0, headLow: 0, iscMax: Infinity } as const;

/** What an op-amp modelled with the generic figures says. */
export const GENERIC_OPAMP_NOTE = 'ideal op-amp, output limited to its supply pins';

interface OpampRow extends OpampParams {
  /** The part number in lower case, as it is searched for. */
  part: string;
  /** A letter after the part number that makes it another device, with a
      table of its own in the datasheet. */
  unlike?: string;
  /** What the model does not get right about this part. */
  note?: string;
}

// One row a part number, each from one datasheet named beside it, in its
// typical figures at 25 °C. The part numbers are the ones the schematic draws
// as an op-amp (OPAMP_RE in studio/site/js/viewer/schematic.mjs; roadmap
// A-04), and like it a longer number is another part.
//
// a0 is the typical open-loop gain: a sheet's 100 V/mV is 1e5, and a gain in
// decibels is 10^(dB/20).
// headHigh and headLow are the sheet's output swing, as the distance from
// each supply at the load it states. A heavier load stops the output further
// from the rail, which the model does not follow.
// iscMax is the typical short-circuit output current.
const OPAMP_PARTS: readonly OpampRow[] = [
  // Texas Instruments SLOS068AB, revised October 2024, section 5.7 (LM358,
  // LM358A), VS 5 V: open-loop gain typ 100 V/mV; gain bandwidth product
  // 0.7 MHz; swing from the positive rail 1.5 V with RL ≥ 2 kΩ, from the
  // negative rail typ 5 mV with RL ≤ 10 kΩ; short-circuit current typ ±40 mA.
  // The LM358B has its own table (section 5.5).
  { part: 'lm358', a0: 1e5, gbw: 0.7e6, headHigh: 1.5, headLow: 0.005, iscMax: 0.04, unlike: 'b' },
  // Texas Instruments SLOS066AE, revised September 2025, section 6.7 (LM324,
  // LM324K), VCC 5 V: large-signal amplification typ 100 V/mV; high-level
  // output VCC − 1.5 V with RL 2 kΩ; low-level output typ 5 mV with
  // RL ≤ 10 kΩ; short-circuit output current typ ±40 mA. Section 6.10:
  // unity-gain bandwidth typ 1.2 MHz at VCC ±15 V. The LM324B has its own
  // table (section 6.5).
  { part: 'lm324', a0: 1e5, gbw: 1.2e6, headHigh: 1.5, headLow: 0.005, iscMax: 0.04, unlike: 'b' },
  // Texas Instruments SLOS080W, revised July 2025, section 5.8 (TL07xC, AC,
  // BC, I, M), VS ±15 V: open-loop gain typ 200 V/mV; maximum peak output
  // swing typ ±13.5 V with RL 10 kΩ, which is 1.5 V from each rail;
  // gain-bandwidth product 5.25 MHz (3 MHz in the NS and PS packages and for
  // the TL07xM). The section states no short-circuit current, so none is
  // checked. The TL072H has its own table (section 5.7).
  { part: 'tl072', a0: 2e5, gbw: 5.25e6, headHigh: 1.5, headLow: 1.5, iscMax: Infinity, unlike: 'h' },
  // Texas Instruments SLOS081O, revised September 2025, section 5.8 (TL08xC,
  // AC, BC, I, M), VS ±15 V: the same four figures as the TL072 above, and no
  // short-circuit current either. The TL081H has its own table (section 5.7).
  { part: 'tl081', a0: 2e5, gbw: 5.25e6, headHigh: 1.5, headLow: 1.5, iscMax: Infinity, unlike: 'h' },
  // Microchip DS20001733L (MCP6001/1R/1U/2/4): DC open-loop gain typ 112 dB;
  // gain bandwidth product typ 1.0 MHz; maximum output voltage swing
  // VSS + 25 mV to VDD − 25 mV at VDD 5.5 V with RL 10 kΩ; output
  // short-circuit current typ ±23 mA at VDD 5.5 V (±6 mA at 1.8 V).
  { part: 'mcp6002', a0: 10 ** (112 / 20), gbw: 1.0e6, headHigh: 0.025, headLow: 0.025, iscMax: 0.023 },
  // onsemi LM393/D, Rev. 35 (LM293, LM393, LM393E): voltage gain typ
  // 200 V/mV; output saturation voltage typ 150 mV at a sink current of 4 mA;
  // output sink current typ 16 mA. It is a comparator whose output only pulls
  // low: released, a pull-up resistor takes it to that resistor's supply,
  // which the model stands in for with an output that drives up to V+. The
  // sheet states a response time (1.3 µs) and no gain-bandwidth product, so
  // gbw is the generic figure. The LM393B has its own table in Texas
  // Instruments SLCS005AH.
  {
    part: 'lm393', a0: 2e5, gbw: GENERIC_OPAMP.gbw, headHigh: 0, headLow: 0.15, iscMax: 0.016, unlike: 'b',
    note: 'the LM393 is a comparator with an open-collector output — modelled as driving its output both ways, with a generic gain-bandwidth (1 MHz)',
  },
];

/**
 * Model parameters for a placed op-amp, honest about fallbacks. The part
 * number is looked for in the value, where it usually is, and then in the
 * name; a part found has its datasheet's figures, and a note only where the
 * model is not that part. An op-amp that names no known part is the ideal
 * one, with a note.
 */
export function opampParams(value: string | undefined | null, name: string): { p: OpampParams; note?: string } {
  const texts = [value, name].map((text) => String(text || '').toLowerCase());
  for (const text of texts) {
    for (const row of OPAMP_PARTS) {
      const at = text.indexOf(row.part);
      const suffix = text.charAt(at + row.part.length);
      if (at < 0 || /\d/.test(suffix)) continue;
      const p: OpampParams = { a0: row.a0, gbw: row.gbw, headHigh: row.headHigh, headLow: row.headLow, iscMax: row.iscMax };
      const part = row.part.toUpperCase();
      if (row.unlike && suffix === row.unlike) {
        return { p, note: `the ${part}${suffix.toUpperCase()} is a different device from the ${part} — modelled with the ${part}'s figures` };
      }
      return row.note ? { p, note: row.note } : { p };
    }
  }
  return { p: { ...GENERIC_OPAMP }, note: GENERIC_OPAMP_NOTE };
}
