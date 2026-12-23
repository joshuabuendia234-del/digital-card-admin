-- ============================================================================
-- DIGITAL CARD - Migración 0002: Directorio Público Independiente (/directorio),
-- Pasarelas propias del cliente, Prueba Gratuita 40 días y Eliminación de NFC
-- ============================================================================

ALTER TABLE profiles ADD COLUMN categoria TEXT DEFAULT 'Otro';
ALTER TABLE profiles ADD COLUMN subcategoria TEXT; -- 'Música' | 'Entretenimiento' | 'Profesionistas' | 'Oficios'
ALTER TABLE profiles ADD COLUMN especialidad TEXT;
ALTER TABLE profiles ADD COLUMN estado_origen TEXT;
ALTER TABLE profiles ADD COLUMN municipio TEXT;
ALTER TABLE profiles ADD COLUMN tipo_perfil TEXT DEFAULT 'interno'; -- 'interno' | 'externo'
ALTER TABLE profiles ADD COLUMN url_externa TEXT;
ALTER TABLE profiles ADD COLUMN directorio_activo INTEGER DEFAULT 0; -- 0: Inactivo, 1: Activo
ALTER TABLE profiles ADD COLUMN destacado INTEGER DEFAULT 0; -- 0: Normal, 1: Destacado
ALTER TABLE profiles ADD COLUMN vigencia_directorio TEXT; -- ISO 8601 (YYYY-MM-DD)
ALTER TABLE profiles ADD COLUMN payment_links_json TEXT DEFAULT '{}';

CREATE TABLE IF NOT EXISTS directorio_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  modo_monetizacion TEXT NOT NULL DEFAULT 'gratuito', -- 'gratuito' | 'pago'
  actualizado_en TEXT DEFAULT CURRENT_TIMESTAMP
);
INSERT OR IGNORE INTO directorio_config (id, modo_monetizacion) VALUES (1, 'gratuito');

CREATE TABLE IF NOT EXISTS directorio_banners (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  categoria TEXT NOT NULL UNIQUE, -- 'Música', 'Entretenimiento', 'Profesionistas y Oficios', 'Otro'
  imagen_url TEXT,
  enlace_destino TEXT,
  activo INTEGER NOT NULL DEFAULT 0,
  vigencia TEXT, -- ISO 8601 (YYYY-MM-DD)
  modo_respaldo TEXT NOT NULL DEFAULT 'digital_card' -- 'digital_card' | 'oculto'
);
INSERT OR IGNORE INTO directorio_banners (categoria, modo_respaldo) VALUES
  ('Música', 'digital_card'),
  ('Entretenimiento', 'digital_card'),
  ('Profesionistas y Oficios', 'digital_card'),
  ('Otro', 'digital_card');

CREATE INDEX IF NOT EXISTS idx_profiles_directorio_v2 ON profiles (categoria, directorio_activo, destacado);
CREATE INDEX IF NOT EXISTS idx_profiles_ubicacion_v2 ON profiles (estado_origen, municipio);

-- Sincronizar cortesía oficial de 30 a 40 días sin costo
UPDATE courtesy_invites SET days_valid = 40, label = 'Invitación Oficial 40 Días Gratis Paquete Integral 2x1' WHERE code = 'CORTESIA-2X1-MES';
