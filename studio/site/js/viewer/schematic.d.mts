// Types for the shared schematic core (studio/site/js/viewer/schematic.js).
// The React app imports the SAME module so editor and viewer can never drift.

export interface SymPath { d: string; fill?: boolean }
export type Side = 'left' | 'right' | 'top' | 'bottom';
export interface SymPin {
  x: number; y: number; side: Side;
  id?: string;     // short label drawn beside the pin
  pos?: Side;      // which way the label sits off the pin (defaults to side)
  pol?: boolean;   // polarised pin — draws the polarity tick
}
export interface SymDef {
  w: number; h: number;
  paths: SymPath[];
  pins: Record<string, SymPin>;
  names?: Record<string, string>;   // other names for a pin (lower case) → the pin
  pinLayout?: 'cpu';
}
export interface Pt { x: number; y: number }
export interface RPin extends Pt { side: 'left' | 'right' | 'top' | 'bottom' }

export declare const PART_W: number;
export declare const PART_H: number;
export declare const SYMBOLS: Record<string, SymDef>;

export declare function symbolFor(comp: { type?: string; symbol?: string; name?: string; value?: string } | null | undefined): string;
export declare function refPrefix(comp: { type?: string; symbol?: string; name?: string; value?: string } | null | undefined): string;
export declare function pinLayout(symbolId: string, pinNames?: string[]): Record<string, SymPin>;
export declare function pinLocal(comp: object, pinId: string, catalogPins?: string[]): SymPin | undefined;
export declare function pinWorld(comp: { x?: number; y?: number; rotation?: number; type?: string; symbol?: string }, pinId: string, catalogPins?: string[]): RPin | null;
export declare function routePair(a: RPin, b: RPin, stub?: number): Pt[];
export declare function roundedPath(points: Pt[], r?: number): string;
export declare function routeNet(pins: (RPin | null | undefined)[], stub?: number, radius?: number): { d: string; junctions: Pt[]; pts: Pt[] };
export declare function wirePath(flat: number[], radius?: number): string;
export declare function wireSplinePath(flat: number[], radius?: number, samplesPerSpan?: number): { d: string; pts: Pt[] };
export declare const NET_COLOURS: Record<string, string>;
export declare function netColour(net: { id?: string; name?: string; color?: string } | null | undefined): string | null;
export declare function pinLead(anchor: SymPin, len?: number): { x1: number; y1: number; x2: number; y2: number };
export declare function miniScale(symbolId: string, box?: number): number;
