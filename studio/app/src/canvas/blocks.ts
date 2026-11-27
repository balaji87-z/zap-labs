// The ZapLabs block set (P12b §6 + §4.5) as plain data — no Blockly import, so
// node tests can hold it against the codegen: every block the toolbox offers
// must have an Arduino statement, with its default field values (see
// tests/blocks.test.mts). CodeStage registers these with Blockly.

const PINS: Array<[string, string]> = [
  ...Array.from({ length: 14 }, (_, i) => [`D${i}`, `D${i}`] as [string, string]),
  ...Array.from({ length: 6 }, (_, i) => [`A${i}`, `A${i}`] as [string, string]),
];
const ANALOG_PINS: Array<[string, string]> = Array.from({ length: 6 }, (_, i) => [`A${i}`, `A${i}`] as [string, string]);
// The Uno's hardware-PWM pins. The option VALUE carries the "(PWM)" label —
// codegen's pinToken strips it — so saved programs keep loading.
const PWM_PINS: Array<[string, string]> = [3, 5, 6, 9, 10, 11].map((n) => [`D${n}`, `D${n} (PWM)`] as [string, string]);
const BAUDS: Array<[string, string]> = ['9600', '115200', '19200', '38400', '57600'].map((b) => [b, b] as [string, string]);
const LINE_OPTS: Array<[string, string]> = [['with a newline', '1'], ['on the same line', '0']];

export const UNO_BLOCKS = [
  {
    type: 'uno_program',
    message0: 'Arduino program',
    message1: 'on start %1',
    args1: [{ type: 'input_statement', name: 'SETUP' }],
    message2: 'repeat forever %1',
    args2: [{ type: 'input_statement', name: 'LOOP' }],
    colour: 24,
    tooltip: 'setup() runs once, the loop repeats forever.',
  },
  {
    type: 'uno_pin_mode',
    message0: 'set pin %1 as %2',
    args0: [
      { type: 'field_dropdown', name: 'PIN', options: PINS },
      { type: 'field_dropdown', name: 'MODE', options: [['output', 'OUTPUT'], ['input', 'INPUT'], ['input pullup', 'INPUT_PULLUP']] },
    ],
    previousStatement: null, nextStatement: null, colour: 122,
    tooltip: 'pinMode(pin, mode)',
  },
  {
    type: 'uno_digital_write',
    message0: 'set pin %1 to %2',
    args0: [
      { type: 'field_dropdown', name: 'PIN', options: PINS },
      { type: 'field_dropdown', name: 'VALUE', options: [['HIGH (5 V)', 'HIGH'], ['LOW (0 V)', 'LOW']] },
    ],
    previousStatement: null, nextStatement: null, colour: 160,
    tooltip: 'digitalWrite(pin, level)',
  },
  {
    type: 'uno_delay',
    message0: 'wait %1 ms',
    args0: [{ type: 'field_number', name: 'MS', value: 200, min: 0, max: 60000 }],
    previousStatement: null, nextStatement: null, colour: 200,
    tooltip: 'delay(ms)',
  },
  {
    type: 'uno_serial_begin',
    message0: 'start serial at %1 baud',
    args0: [{ type: 'field_dropdown', name: 'BAUD', options: BAUDS }],
    previousStatement: null, nextStatement: null, colour: 60,
    tooltip: 'Serial.begin(baud) — the Serial monitor panel prints it',
  },
  {
    type: 'uno_serial_print',
    message0: 'print %1 %2',
    args0: [
      { type: 'field_input', name: 'TEXT', text: 'hello' },
      { type: 'field_dropdown', name: 'LINE', options: LINE_OPTS },
    ],
    previousStatement: null, nextStatement: null, colour: 60,
    tooltip: 'Serial.print / Serial.println',
  },
  {
    type: 'uno_serial_print_analog',
    message0: 'print the reading of %1 %2',
    args0: [
      { type: 'field_dropdown', name: 'PIN', options: ANALOG_PINS },
      { type: 'field_dropdown', name: 'LINE', options: LINE_OPTS },
    ],
    previousStatement: null, nextStatement: null, colour: 60,
    tooltip: 'Serial.println(analogRead(A0)) — the voltage the solver gives that pin',
  },
  {
    type: 'uno_analog_write',
    message0: 'set pin %1 to %2 %3',
    args0: [
      { type: 'field_dropdown', name: 'PIN', options: PWM_PINS },
      { type: 'field_number', name: 'DUTY', value: 128, min: 0, max: 255 },
      { type: 'field_label', text: '/255 (PWM)' },
    ],
    previousStatement: null, nextStatement: null, colour: 160,
    tooltip: 'analogWrite(pin, duty) — a PWM output: 0 is off, 255 is full',
  },
];

export const TOOLBOX = {
  kind: 'flyoutToolbox',
  contents: [
    { kind: 'block', type: 'uno_program' },
    { kind: 'block', type: 'uno_pin_mode' },
    { kind: 'block', type: 'uno_digital_write' },
    { kind: 'block', type: 'uno_analog_write' },
    { kind: 'block', type: 'uno_delay' },
    { kind: 'block', type: 'uno_serial_begin' },
    { kind: 'block', type: 'uno_serial_print' },
    { kind: 'block', type: 'uno_serial_print_analog' },
  ],
};
