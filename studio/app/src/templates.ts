// Static template catalog (P3). Templates seed a new project's design JSONB —
// forking is instant, no server round-trip needed for the template itself.

export interface DesignSeed {
  components: any[];
  nets: any[];
  meta?: Record<string, any>;
}

export interface Template {
  id: string;
  name: string;
  blurb: string;
  tags: string[];
  fabricator?: boolean;   // fabricator-rule templates render golden + first
  design: DesignSeed;
}

export const TEMPLATE_CHIPS = [
  'Temperature logger that pings Wi-Fi when it crosses 60 °C',
  'IoT plant monitor with solar trickle charging',
  'UART bridge between two sensor sleds',
];

export const TEMPLATES: Template[] = [
  {
    id: 'tpl-jlcpcb',
    name: 'Two-layer, JLCPCB rules',
    blurb: 'Clean two-layer skeleton preloaded with JLCPCB standard-service design rules — traces, clearance and drills pass their cheapest tier.',
    tags: ['fabricator', 'rules'],
    fabricator: true,
    design: {
      components: [],
      nets: [],
      meta: {
        rules: { fab: 'JLCPCB standard', layers: 2, minTraceMm: 0.127, minClearanceMm: 0.127, minDrillMm: 0.3 },
      },
    },
  },
  {
    id: 'tpl-sensor',
    name: 'ESP32 sensor node',
    blurb: 'ESP32 + DHT22 + I²C OLED on a 3.3 V rail. The classic first board — probe pads, done.',
    tags: ['esp32', 'sensor'],
    design: {
      components: [
        { id: 'comp-1', type: 'esp32', name: 'ESP32 Dev Board', x: 200, y: 200, rotation: 0 },
        { id: 'comp-2', type: 'dht22', name: 'DHT22', x: 400, y: 150, rotation: 0 },
        { id: 'comp-3', type: 'oled-096', name: '0.96" I2C OLED', x: 400, y: 300, rotation: 0 },
        { id: 'comp-4', type: 'led', name: 'LED', x: 600, y: 200, rotation: 0 },
        { id: 'comp-5', type: 'resistor', name: 'Resistor', x: 600, y: 300, rotation: 0 },
        { id: 'comp-6', type: '3v3-supply', name: '3.3V Supply', x: 100, y: 100, rotation: 0 },
        { id: 'comp-7', type: 'gnd', name: 'GND', x: 100, y: 400, rotation: 0 },
      ],
      nets: [
        { id: 'net-1', name: 'I2C', connections: [{ componentId: 'comp-1', pinId: 'SDA' }, { componentId: 'comp-3', pinId: 'SDA' }] },
        { id: 'net-2', name: 'DATA', connections: [{ componentId: 'comp-1', pinId: 'GPIO4' }, { componentId: 'comp-2', pinId: 'DATA' }] },
        { id: 'net-3', name: 'VCC', connections: [{ componentId: 'comp-1', pinId: 'VCC' }, { componentId: 'comp-2', pinId: 'VCC' }, { componentId: 'comp-3', pinId: 'VCC' }, { componentId: 'comp-6', pinId: 'VCC' }] },
        { id: 'net-4', name: 'GND', connections: [{ componentId: 'comp-1', pinId: 'GND' }, { componentId: 'comp-2', pinId: 'GND' }, { componentId: 'comp-3', pinId: 'GND' }, { componentId: 'comp-4', pinId: 'Cathode' }, { componentId: 'comp-5', pinId: 'Pin2' }, { componentId: 'comp-7', pinId: 'GND' }] },
      ],
    },
  },
  {
    id: 'tpl-uno-shield',
    name: 'Arduino shield skeleton',
    blurb: 'The classic: an Uno host board with a clean field beside it. Route anything you like.',
    tags: ['arduino'],
    design: {
      components: [
        // The Footprint names the board, so the PCB gets the Uno's four shield
        // headers and not a stand-in pin header.
        { id: 'comp-uno', type: 'arduino-uno', name: 'Arduino Uno', footprint: 'Arduino_UNO_R3_Shield', x: 220, y: 220, rotation: 0 },
      ],
      nets: [],
    },
  },
];

export function templateById(id: string): Template | undefined {
  return TEMPLATES.find((t) => t.id === id);
}

export function cloneSeed(t: Template): any {
  return JSON.parse(JSON.stringify(t.design));
}
