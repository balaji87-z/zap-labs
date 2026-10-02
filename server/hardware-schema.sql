-- =============================================================================
-- ZAP-LABS — Hardware Lab Phase 1 schema + seed (SINGLE script).
-- Paste this ENTIRE file into the Supabase SQL editor and press Run.
--
-- Idempotent & non-destructive: safe to run repeatedly; never drops a table
-- or deletes data. Follows the same security model as supabase_setup.sql:
--   • Clients (anon key + user JWT) may only READ THEIR OWN rows.
--   • EVERY write goes through the ZAP-LABS server using the service role.
-- =============================================================================

create extension if not exists pgcrypto;   -- gen_random_uuid()

-- =============================================================================
-- 1) hardware_projects — canonical project model. SERVER-WRITE ONLY.
-- =============================================================================
create table if not exists public.hardware_projects (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references auth.users(id) on delete cascade,
  name            text not null,
  description     text not null default '',
  mode            text not null default 'manual' check (mode in ('ai_assisted','manual','hybrid')),
  target_platform text not null default 'esp32' check (target_platform in ('esp32','arduino','generic')),
  power_source    text not null default 'usb' check (power_source in ('usb','battery','external')),
  design          jsonb not null default '{}'::jsonb,  -- components, nets, schematic, breadboard
  revision        integer not null default 1,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists hardware_projects_user_idx on public.hardware_projects(user_id);
create index if not exists hardware_projects_updated_idx on public.hardware_projects(updated_at desc);

-- Auto-update updated_at on any change
create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

drop trigger if exists trigger_hardware_projects_updated_at on public.hardware_projects;
create trigger trigger_hardware_projects_updated_at
  before update on public.hardware_projects
  for each row execute function public.set_updated_at();

alter table public.hardware_projects enable row level security;

drop policy if exists "hardware_projects select own" on public.hardware_projects;
create policy "hardware_projects select own" on public.hardware_projects
  for select to authenticated using (auth.uid() = user_id);

revoke insert, update, delete on public.hardware_projects from authenticated;
revoke insert, update, delete on public.hardware_projects from anon;
grant  select                 on public.hardware_projects to authenticated;
grant  select, insert, update, delete on public.hardware_projects to service_role;

-- =============================================================================
-- 2) hardware_component_catalog — global catalog. READ-ALL (public reference).
-- =============================================================================
create table if not exists public.hardware_component_catalog (
  id                 uuid primary key default gen_random_uuid(),
  name               text not null,
  category           text not null check (category in ('Controller','Sensor','Display','Basic','Power')),
  part_number        text,
  manufacturer       text,
  pins               jsonb not null default '[]'::jsonb,   -- [{name, number, type, voltageRange, signalType}]
  symbol             text,                                   -- SVG path or reference
  footprint          text,
  properties         jsonb not null default '{}'::jsonb,
  datasheet_url      text,
  source             text,
  license            text,
  verification_status text not null default 'unverified',
  version            text not null default '1.0',
  created_at         timestamptz not null default now()
);
create index if not exists hardware_component_catalog_category_idx on public.hardware_component_catalog(category);
create index if not exists hardware_component_catalog_name_idx on public.hardware_component_catalog(name);

alter table public.hardware_component_catalog enable row level security;

drop policy if exists "hardware_component_catalog read all" on public.hardware_component_catalog;
create policy "hardware_component_catalog read all" on public.hardware_component_catalog
  for select to authenticated using (true);

revoke insert, update, delete on public.hardware_component_catalog from authenticated;
revoke insert, update, delete on public.hardware_component_catalog from anon;
grant  select                 on public.hardware_component_catalog to authenticated;
grant  select, insert, update, delete on public.hardware_component_catalog to service_role;

-- =============================================================================
-- 3) hardware_pins — normalized pin definitions (derived from catalog.pins JSONB).
--    Provides queryable FK target for nets.pinId. SERVER-WRITE ONLY.
-- =============================================================================
create table if not exists public.hardware_pins (
  id            uuid primary key default gen_random_uuid(),
  component_id  uuid not null references public.hardware_component_catalog(id) on delete cascade,
  name          text not null,
  number        integer,
  type          text check (type in ('digital','analog','power','ground','communication','pwm')),
  voltage_range text,
  signal_type   text,
  created_at    timestamptz not null default now()
);
create index if not exists hardware_pins_component_idx on public.hardware_pins(component_id);

alter table public.hardware_pins enable row level security;

drop policy if exists "hardware_pins read all" on public.hardware_pins;
create policy "hardware_pins read all" on public.hardware_pins
  for select to authenticated using (true);

revoke insert, update, delete on public.hardware_pins from authenticated;
revoke insert, update, delete on public.hardware_pins from anon;
grant  select                 on public.hardware_pins to authenticated;
grant  select, insert, update, delete on public.hardware_pins to service_role;

-- =============================================================================
-- 4) hardware_nets — electrical connections within a project. SERVER-WRITE ONLY.
-- =============================================================================
create table if not exists public.hardware_nets (
  id          uuid primary key default gen_random_uuid(),
  project_id  uuid not null references public.hardware_projects(id) on delete cascade,
  name        text not null,
  connections jsonb not null default '[]'::jsonb,  -- [{componentId, pinId}]
  created_at  timestamptz not null default now()
);
create index if not exists hardware_nets_project_idx on public.hardware_nets(project_id);
create index if not exists hardware_nets_name_idx on public.hardware_nets(name);

alter table public.hardware_nets enable row level security;

drop policy if exists "hardware_nets select own" on public.hardware_nets;
create policy "hardware_nets select own" on public.hardware_nets
  for select to authenticated using (
    exists (select 1 from public.hardware_projects p
            where p.id = hardware_nets.project_id and p.user_id = auth.uid())
  );

revoke insert, update, delete on public.hardware_nets from authenticated;
revoke insert, update, delete on public.hardware_nets from anon;
grant  select                 on public.hardware_nets to authenticated;
grant  select, insert, update, delete on public.hardware_nets to service_role;

-- =============================================================================
-- 5) hardware_revisions — immutable revision history. SERVER-WRITE ONLY.
-- =============================================================================
create table if not exists public.hardware_revisions (
  id               uuid primary key default gen_random_uuid(),
  project_id       uuid not null references public.hardware_projects(id) on delete cascade,
  revision_number  integer not null,
  user_id          uuid references auth.users(id) on delete set null,
  change_summary   text not null default '',
  design_snapshot  jsonb not null default '{}'::jsonb,
  created_at       timestamptz not null default now(),
  unique (project_id, revision_number)
);
create index if not exists hardware_revisions_project_idx on public.hardware_revisions(project_id);

alter table public.hardware_revisions enable row level security;

drop policy if exists "hardware_revisions select own" on public.hardware_revisions;
create policy "hardware_revisions select own" on public.hardware_revisions
  for select to authenticated using (
    exists (select 1 from public.hardware_projects p
            where p.id = hardware_revisions.project_id and p.user_id = auth.uid())
  );

revoke insert, update, delete on public.hardware_revisions from authenticated;
revoke insert, update, delete on public.hardware_revisions from anon;
grant  select                 on public.hardware_revisions to authenticated;
grant  select, insert, update, delete on public.hardware_revisions to service_role;

-- =============================================================================
-- 6) hardware_ai_changes — AI change-set proposals. SERVER-WRITE ONLY.
-- =============================================================================
create table if not exists public.hardware_ai_changes (
  id           uuid primary key default gen_random_uuid(),
  project_id   uuid not null references public.hardware_projects(id) on delete cascade,
  change_set   jsonb not null default '{}'::jsonb,  -- structured proposal
  status       text not null default 'pending' check (status in ('pending','applied','rejected')),
  created_at   timestamptz not null default now()
);
create index if not exists hardware_ai_changes_project_idx on public.hardware_ai_changes(project_id);

alter table public.hardware_ai_changes enable row level security;

drop policy if exists "hardware_ai_changes select own" on public.hardware_ai_changes;
create policy "hardware_ai_changes select own" on public.hardware_ai_changes
  for select to authenticated using (
    exists (select 1 from public.hardware_projects p
            where p.id = hardware_ai_changes.project_id and p.user_id = auth.uid())
  );

revoke insert, update, delete on public.hardware_ai_changes from authenticated;
revoke insert, update, delete on public.hardware_ai_changes from anon;
grant  select                 on public.hardware_ai_changes to authenticated;
grant  select, insert, update, delete on public.hardware_ai_changes to service_role;

-- =============================================================================
-- 7) hardware_validations — validation results per project. SERVER-WRITE ONLY.
-- =============================================================================
create table if not exists public.hardware_validations (
  id            uuid primary key default gen_random_uuid(),
  project_id    uuid not null references public.hardware_projects(id) on delete cascade,
  revision      integer references public.hardware_revisions(id) on delete set null,
  severity      text not null check (severity in ('info','warning','error')),
  category      text not null,
  message       text not null,
  component_ids jsonb not null default '[]'::jsonb,
  pin_ids       jsonb not null default '[]'::jsonb,
  net_ids       jsonb not null default '[]'::jsonb,
  created_at    timestamptz not null default now()
);
create index if not exists hardware_validations_project_idx on public.hardware_validations(project_id);
create index if not exists hardware_validations_revision_idx on public.hardware_validations(revision);

alter table public.hardware_validations enable row level security;

drop policy if exists "hardware_validations select own" on public.hardware_validations;
create policy "hardware_validations select own" on public.hardware_validations
  for select to authenticated using (
    exists (select 1 from public.hardware_projects p
            where p.id = hardware_validations.project_id and p.user_id = auth.uid())
  );

revoke insert, update, delete on public.hardware_validations from authenticated;
revoke insert, update, delete on public.hardware_validations from anon;
grant  select                 on public.hardware_validations to authenticated;
grant  select, insert, update, delete on public.hardware_validations to service_role;

-- =============================================================================
-- 8) Seed: component catalog (15 components)
-- =============================================================================
insert into public.hardware_component_catalog (id, name, category, part_number, manufacturer, pins, symbol, footprint, properties, datasheet_url, source, license, verification_status, version)
values
  ('a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11', 'ESP32 Dev Board', 'Controller', 'ESP32-DEVKIT-V1', 'Espressif',
   '[{"name":"GPIO21","number":21,"type":"digital","voltageRange":"3.3V","signalType":"GPIO"},{"name":"GPIO4","number":4,"type":"digital","voltageRange":"3.3V","signalType":"GPIO"},{"name":"GPIO2","number":2,"type":"digital","voltageRange":"3.3V","signalType":"GPIO"},{"name":"GPIO5","number":5,"type":"digital","voltageRange":"3.3V","signalType":"GPIO"},{"name":"GPIO18","number":18,"type":"digital","voltageRange":"3.3V","signalType":"GPIO"},{"name":"GPIO19","number":19,"type":"digital","voltageRange":"3.3V","signalType":"GPIO"},{"name":"GPIO22","number":22,"type":"digital","voltageRange":"3.3V","signalType":"GPIO"},{"name":"GPIO23","number":23,"type":"digital","voltageRange":"3.3V","signalType":"GPIO"},{"name":"SCL","number":null,"type":"digital","voltageRange":"3.3V","signalType":"I2C"},{"name":"SDA","number":null,"type":"digital","voltageRange":"3.3V","signalType":"I2C"}]'::jsonb,
   'cpu', 'DIP-38', '{"mcu":"ESP32","wifi":true,"bluetooth":true,"cores":2}'::jsonb,
   'https://www.espressif.com/sites/default/files/documentation/esp32_devkitc-v1_datasheet_en.pdf', 'Espressif', 'MIT', 'verified', '1.0'),

  ('a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a12', 'Arduino Uno', 'Controller', 'A000066', 'Arduino',
   '[{"name":"D0","number":0,"type":"digital","voltageRange":"5V","signalType":"GPIO"},{"name":"D1","number":1,"type":"digital","voltageRange":"5V","signalType":"GPIO"},{"name":"D2","number":2,"type":"digital","voltageRange":"5V","signalType":"GPIO"},{"name":"D3","number":3,"type":"pwm","voltageRange":"5V","signalType":"GPIO"},{"name":"D4","number":4,"type":"digital","voltageRange":"5V","signalType":"GPIO"},{"name":"D5","number":5,"type":"pwm","voltageRange":"5V","signalType":"GPIO"},{"name":"D6","number":6,"type":"pwm","voltageRange":"5V","signalType":"GPIO"},{"name":"D7","number":7,"type":"digital","voltageRange":"5V","signalType":"GPIO"},{"name":"D8","number":8,"type":"digital","voltageRange":"5V","signalType":"GPIO"},{"name":"D9","number":9,"type":"pwm","voltageRange":"5V","signalType":"GPIO"},{"name":"D10","number":10,"type":"pwm","voltageRange":"5V","signalType":"GPIO"},{"name":"D11","number":11,"type":"pwm","voltageRange":"5V","signalType":"GPIO"},{"name":"D12","number":12,"type":"digital","voltageRange":"5V","signalType":"GPIO"},{"name":"D13","number":13,"type":"digital","voltageRange":"5V","signalType":"GPIO"},{"name":"A0","number":14,"type":"analog","voltageRange":"5V","signalType":"ADC"},{"name":"A1","number":15,"type":"analog","voltageRange":"5V","signalType":"ADC"},{"name":"A2","number":16,"type":"analog","voltageRange":"5V","signalType":"ADC"},{"name":"A3","number":17,"type":"analog","voltageRange":"5V","signalType":"ADC"},{"name":"A4","number":18,"type":"digital","voltageRange":"5V","signalType":"I2C"},{"name":"A5","number":19,"type":"digital","voltageRange":"5V","signalType":"I2C"}]'::jsonb,
   'cpu', 'DIP-28', '{"mcu":"ATmega328P","wifi":false,"bluetooth":false,"cores":1}'::jsonb,
   'https://docs.arduino.cc/resources/datasheets/A000066-datasheet.pdf', 'Arduino', 'CC BY-SA', 'verified', '1.0'),

  ('a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a13', 'DHT11', 'Sensor', 'DHT11', 'Aosong',
   '[{"name":"VCC","number":1,"type":"power","voltageRange":"3.3-5V","signalType":"power"},{"name":"DATA","number":2,"type":"digital","voltageRange":"3.3-5V","signalType":"data"},{"name":"NC","number":3,"type":"digital","voltageRange":"","signalType":"nc"},{"name":"GND","number":4,"type":"ground","voltageRange":"","signalType":"ground"}]'::jsonb,
   'thermo', 'TO-92', '{"type":"temperature_humidity","accuracy":"±2°C"}'::jsonb,
   'https://www.mouser.com/datasheet/2/758/DHT11-Technical-Data-Sheet-Translated-Version-1143054.pdf', 'Aosong', 'MIT', 'verified', '1.0'),

  ('a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a14', 'DHT22', 'Sensor', 'DHT22/AM2302', 'Aosong',
   '[{"name":"VCC","number":1,"type":"power","voltageRange":"3.3-5V","signalType":"power"},{"name":"DATA","number":2,"type":"digital","voltageRange":"3.3-5V","signalType":"data"},{"name":"NC","number":3,"type":"digital","voltageRange":"","signalType":"nc"},{"name":"GND","number":4,"type":"ground","voltageRange":"","signalType":"ground"}]'::jsonb,
   'thermo', 'TO-92', '{"type":"temperature_humidity","accuracy":"±0.5°C"}'::jsonb,
   'https://www.mouser.com/datasheet/2/758/DHT22-Technical-Data-Sheet-Translated-Version-1143054.pdf', 'Aosong', 'MIT', 'verified', '1.0'),

  ('a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a15', 'BMP280', 'Sensor', 'BMP280', 'Bosch',
   '[{"name":"VCC","number":1,"type":"power","voltageRange":"3.3V","signalType":"power"},{"name":"GND","number":2,"type":"ground","voltageRange":"","signalType":"ground"},{"name":"SCL","number":3,"type":"digital","voltageRange":"3.3V","signalType":"I2C"},{"name":"SDA","number":4,"type":"digital","voltageRange":"3.3V","signalType":"I2C"},{"name":"CSB","number":5,"type":"digital","voltageRange":"3.3V","signalType":"SPI"},{"name":"SDO","number":6,"type":"digital","voltageRange":"3.3V","signalType":"SPI"}]'::jsonb,
   'gauge', 'LGA-8', '{"type":"pressure_temperature","accuracy":"±1hPa"}'::jsonb,
   'https://www.bosch-sensortec.com/media/boschsensortec/downloads/datasheets/bst-bmp280-ds001.pdf', 'Bosch', 'MIT', 'verified', '1.0'),

  ('a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a16', '0.96" I2C OLED', 'Display', 'SSD1306', 'Solomon Systech',
   '[{"name":"GND","number":1,"type":"ground","voltageRange":"","signalType":"ground"},{"name":"VCC","number":2,"type":"power","voltageRange":"3.3-5V","signalType":"power"},{"name":"SCL","number":3,"type":"digital","voltageRange":"3.3-5V","signalType":"I2C"},{"name":"SDA","number":4,"type":"digital","voltageRange":"3.3-5V","signalType":"I2C"}]'::jsonb,
   'display', 'OLED-28', '{"resolution":"128x64","interface":"I2C","address":"0x3C"}'::jsonb,
   'https://cdn-shop.adafruit.com/datasheets/SSD1306.pdf', 'Adafruit', 'MIT', 'verified', '1.0'),

  ('a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a17', 'LED', 'Basic', 'LED-5MM', 'Generic',
   '[{"name":"Anode","number":1,"type":"power","voltageRange":"2-3.3V","signalType":"anode"},{"name":"Cathode","number":2,"type":"ground","voltageRange":"","signalType":"cathode"}]'::jsonb,
   'led', 'LED-5MM', '{"color":"red","forwardVoltage":"2V","maxCurrent":"20mA"}'::jsonb,
   null, 'Generic', 'MIT', 'verified', '1.0'),

  ('a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a18', 'Resistor', 'Basic', 'R-1/4W', 'Generic',
   '[{"name":"Pin1","number":1,"type":"analog","voltageRange":"","signalType":"passive"},{"name":"Pin2","number":2,"type":"analog","voltageRange":"","signalType":"passive"}]'::jsonb,
   'resistor', 'AXIAL-0.4', '{"power":"0.25W","tolerance":"±5%"}'::jsonb,
   null, 'Generic', 'MIT', 'verified', '1.0'),

  ('a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a19', 'Capacitor', 'Basic', 'C-100UF', 'Generic',
   '[{"name":"Positive","number":1,"type":"power","voltageRange":"","signalType":"passive"},{"name":"Negative","number":2,"type":"ground","voltageRange":"","signalType":"passive"}]'::jsonb,
   'capacitor', 'RADIAL-5MM', '{"capacitance":"100µF","voltage":"25V"}'::jsonb,
   null, 'Generic', 'MIT', 'verified', '1.0'),

  ('a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a20', 'Push Button', 'Basic', 'BTN-6MM', 'Generic',
   '[{"name":"Pin1","number":1,"type":"digital","voltageRange":"","signalType":"passive"},{"name":"Pin2","number":2,"type":"digital","voltageRange":"","signalType":"passive"},{"name":"Pin3","number":3,"type":"digital","voltageRange":"","signalType":"passive"},{"name":"Pin4","number":4,"type":"digital","voltageRange":"","signalType":"passive"}]'::jsonb,
   'button', 'BTN-6MM', '{"type":"momentary","throughHole":true}'::jsonb,
   null, 'Generic', 'MIT', 'verified', '1.0'),

  ('a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a21', 'Buzzer', 'Basic', 'BZ-12MM', 'Generic',
   '[{"name":"Positive","number":1,"type":"power","voltageRange":"3-5V","signalType":"passive"},{"name":"Negative","number":2,"type":"ground","voltageRange":"","signalType":"passive"}]'::jsonb,
   'speaker', 'BZ-12MM', '{"type":"active","frequency":"2.7kHz"}'::jsonb,
   null, 'Generic', 'MIT', 'verified', '1.0'),

  ('a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a22', 'Potentiometer', 'Basic', 'POT-10K', 'Generic',
   '[{"name":"Pin1","number":1,"type":"analog","voltageRange":"","signalType":"passive"},{"name":"Wiper","number":2,"type":"analog","voltageRange":"","signalType":"passive"},{"name":"Pin3","number":3,"type":"analog","voltageRange":"","signalType":"passive"}]'::jsonb,
   'dial', 'POT-6MM', '{"resistance":"10kΩ","type":"linear"}'::jsonb,
   null, 'Generic', 'MIT', 'verified', '1.0'),

  ('a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a23', '5V Supply', 'Power', '5V-RAIL', 'Generic',
   '[{"name":"VCC","number":1,"type":"power","voltageRange":"5V","signalType":"power"}]'::jsonb,
   'power', 'RAIL', '{"voltage":"5V","type":"rail"}'::jsonb,
   null, 'Generic', 'MIT', 'verified', '1.0'),

  ('a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a24', '3.3V Supply', 'Power', '3V3-RAIL', 'Generic',
   '[{"name":"VCC","number":1,"type":"power","voltageRange":"3.3V","signalType":"power"}]'::jsonb,
   'power', 'RAIL', '{"voltage":"3.3V","type":"rail"}'::jsonb,
   null, 'Generic', 'MIT', 'verified', '1.0'),

  ('a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a25', 'GND', 'Power', 'GND-RAIL', 'Generic',
   '[{"name":"GND","number":1,"type":"ground","voltageRange":"","signalType":"ground"}]'::jsonb,
   'ground', 'RAIL', '{"type":"ground"}'::jsonb,
   null, 'Generic', 'MIT', 'verified', '1.0')
on conflict (id) do nothing;

-- =============================================================================
-- 9) Seed: demo project (ESP32 Temperature Monitor)
-- =============================================================================
-- This seed project uses a placeholder user_id. In production, the server creates
-- projects with the real authenticated user's UUID. To use this seed, replace
-- '00000000-0000-0000-0000-000000000000' with an actual user UUID from auth.users.
-- =============================================================================
insert into public.hardware_projects (id, user_id, name, description, mode, target_platform, power_source, design, revision)
values
  ('b0eebc99-9c0b-4ef8-bb6d-6bb9bd380a01', '00000000-0000-0000-0000-000000000000',
   'ESP32 Temperature Monitor',
   'ESP32 device that measures temperature, shows the value on OLED and sends the data through Wi-Fi.',
   'hybrid', 'esp32', 'usb',
   '{"components":[{"id":"comp-1","type":"esp32","name":"ESP32 Dev Board","x":200,"y":200,"rotation":0},{"id":"comp-2","type":"dht22","name":"DHT22","x":400,"y":150,"rotation":0},{"id":"comp-3","type":"oled-096","name":"0.96\" I2C OLED","x":400,"y":300,"rotation":0},{"id":"comp-4","type":"led","name":"LED","x":600,"y":200,"rotation":0},{"id":"comp-5","type":"resistor","name":"Resistor","x":600,"y":300,"rotation":0},{"id":"comp-6","type":"3v3-supply","name":"3.3V Supply","x":100,"y":100,"rotation":0},{"id":"comp-7","type":"gnd","name":"GND","x":100,"y":400,"rotation":0}],"nets":[{"id":"net-1","name":"I2C","connections":[{"componentId":"comp-1","pinId":"SDA"},{"componentId":"comp-3","pinId":"SDA"}]},{"id":"net-2","name":"DATA","connections":[{"componentId":"comp-1","pinId":"GPIO4"},{"componentId":"comp-2","pinId":"DATA"}]},{"id":"net-3","name":"VCC","connections":[{"componentId":"comp-1","pinId":"VCC"},{"componentId":"comp-2","pinId":"VCC"},{"componentId":"comp-3","pinId":"VCC"},{"componentId":"comp-6","pinId":"VCC"}]},{"id":"net-4","name":"GND","connections":[{"componentId":"comp-1","pinId":"GND"},{"componentId":"comp-2","pinId":"GND"},{"componentId":"comp-3","pinId":"GND"},{"componentId":"comp-4","pinId":"Cathode"},{"componentId":"comp-5","pinId":"Pin2"},{"componentId":"comp-7","pinId":"GND"}]}],"schematic":{"wires":[]},"breadboard":{"holes":[]}}'::jsonb,
   1)
on conflict (id) do nothing;

-- =============================================================================
-- 10) Grants for service_role on all hardware tables
-- =============================================================================
grant usage, select on all sequences in schema public to service_role;
