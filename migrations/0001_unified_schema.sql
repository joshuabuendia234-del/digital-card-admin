-- ============================================================================
-- DIGITAL CARD - Esquema Unificado Cloudflare D1 (binding: env.digital)
-- Todas las consultas de la aplicación DEBEN usar sentencias parametrizadas.
-- ============================================================================

CREATE TABLE IF NOT EXISTS platform_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  google_sub TEXT UNIQUE,
  email TEXT UNIQUE NOT NULL,
  role TEXT NOT NULL DEFAULT 'client', -- 'admin' | 'client'
  legal_full_name TEXT,
  phone_country_code TEXT DEFAULT '52',
  phone_number TEXT,
  account_plan TEXT, -- 'virtual' | 'nfc' | 'web' | 'bundle_2x1_virtual' | 'bundle_2x1_nfc' | 'llavero' | 'courtesy_2x1'
  is_courtesy INTEGER NOT NULL DEFAULT 0,
  registration_completed INTEGER NOT NULL DEFAULT 0,
  vencimiento_web TEXT,
  vencimiento_tarjeta TEXT,
  vencimiento_nfc TEXT,
  vencimiento_llavero TEXT,
  status TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'active' | 'paused' | 'suspended'
  strikes_count INTEGER NOT NULL DEFAULT 0,
  strikes_notes TEXT NOT NULL DEFAULT '[]',
  suspended_reason TEXT,
  deactivated_at TEXT,
  device_hash TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS legal_acceptances (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  email TEXT NOT NULL,
  modality TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  device_hash TEXT NOT NULL,
  accepted_at TEXT NOT NULL,
  legal_version TEXT NOT NULL,
  check_terms_service INTEGER NOT NULL,
  check_retention_backup INTEGER NOT NULL,
  check_privacy_lfpdppp INTEGER NOT NULL,
  check_lawful_use_disclaimer INTEGER NOT NULL,
  user_agent TEXT,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS nips (
  code TEXT PRIMARY KEY,
  modality TEXT NOT NULL, -- 'virtual' | 'nfc' | 'web' | 'bundle_2x1_virtual' | 'bundle_2x1_nfc' | 'llavero_renewal'
  status TEXT NOT NULL DEFAULT 'available', -- 'available' | 'used' | 'revoked'
  days_granted INTEGER NOT NULL DEFAULT 365,
  price_mxn INTEGER NOT NULL DEFAULT 0,
  price_usd REAL NOT NULL DEFAULT 0,
  payment_gateway TEXT NOT NULL DEFAULT 'paypal', -- 'paypal' | 'cash' | 'mercadopago' | 'stripe' | 'admin'
  valid_until TEXT,
  created_by_email TEXT NOT NULL,
  created_at TEXT NOT NULL,
  used_by_user_id TEXT,
  used_by_email TEXT,
  used_at TEXT,
  notes TEXT
);

CREATE TABLE IF NOT EXISTS nfc_keychains (
  token TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'disponible', -- 'disponible' | 'activado' | 'en_pausa' | 'suspendido'
  batch_label TEXT,
  price_mxn INTEGER NOT NULL DEFAULT 150,
  price_usd REAL NOT NULL DEFAULT 9,
  payment_status TEXT NOT NULL DEFAULT 'pendiente', -- 'pendiente' | 'cobrado_efectivo' | 'cobrado_paypal'
  cash_collected_at TEXT,
  cash_collected_by TEXT,
  claimed_by_user_id TEXT,
  profile_id TEXT,
  activated_at TEXT,
  vencimiento_llavero TEXT,
  nfc_taps INTEGER NOT NULL DEFAULT 0,
  created_by_email TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS courtesy_invites (
  code TEXT PRIMARY KEY,
  label TEXT,
  days_valid INTEGER NOT NULL DEFAULT 30,
  status TEXT NOT NULL DEFAULT 'active', -- 'active' | 'disabled'
  max_uses INTEGER,
  uses_count INTEGER NOT NULL DEFAULT 0,
  created_by_email TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS courtesy_claims (
  id TEXT PRIMARY KEY,
  invite_code TEXT,
  claim_type TEXT NOT NULL DEFAULT 'courtesy_2x1', -- 'courtesy_2x1' | 'llavero'
  email TEXT NOT NULL,
  phone_e164 TEXT NOT NULL,
  device_hash TEXT NOT NULL,
  user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  blocked_until TEXT
);

CREATE TABLE IF NOT EXISTS profiles (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  profile_type TEXT NOT NULL, -- 'virtual' | 'nfc' | 'web' | 'llavero'
  bundle_group_id TEXT,
  slug TEXT UNIQUE NOT NULL,
  keychain_token TEXT UNIQUE,
  theme TEXT NOT NULL DEFAULT 'corporativo', -- 'corporativo' | 'minimalista' | 'creativo' | 'ejecutivo' | 'industrial'
  status TEXT NOT NULL DEFAULT 'active', -- 'active' | 'paused' | 'suspended'
  public_alias TEXT,
  profession_or_category TEXT,
  directory_category TEXT DEFAULT 'Profesionistas y Oficios', -- 'Artístico y Eventos' | 'Profesionistas y Oficios' | 'Otro'
  state_name TEXT,
  municipality_name TEXT,
  coverage_states_json TEXT NOT NULL DEFAULT '[]',
  tagline TEXT,
  hero_image_key TEXT,
  hero_cta_text TEXT,
  hero_cta_url TEXT,
  profile_photo_key TEXT,
  logo_key TEXT,
  phone_country_code TEXT DEFAULT '52',
  phone_number TEXT,
  whatsapp_country_code TEXT DEFAULT '52',
  whatsapp_number TEXT,
  secondary_phones_json TEXT NOT NULL DEFAULT '[]',
  email_public TEXT,
  address_text TEXT,
  maps_url TEXT,
  timezone TEXT NOT NULL DEFAULT 'America/Mexico_City',
  about_text TEXT,
  schedule_json TEXT NOT NULL DEFAULT '{}',
  costs_json TEXT NOT NULL DEFAULT '[]',
  promotions_json TEXT NOT NULL DEFAULT '[]',
  faq_json TEXT NOT NULL DEFAULT '[]',
  socials_json TEXT NOT NULL DEFAULT '{}',
  show_visit_counter INTEGER NOT NULL DEFAULT 0,
  show_floating_whatsapp INTEGER NOT NULL DEFAULT 1,
  reviews_enabled INTEGER NOT NULL DEFAULT 0,
  reviews_lfpdppp_accepted_at TEXT,
  synced_from_web INTEGER NOT NULL DEFAULT 0,
  is_courtesy INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS profile_media (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL,
  bundle_group_id TEXT,
  shared_resource_id TEXT,
  media_type TEXT NOT NULL, -- 'gallery' | 'facilities' | 'certifications' | 'video'
  r2_key TEXT,
  external_url TEXT,
  caption TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_deleted INTEGER NOT NULL DEFAULT 0,
  deleted_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (profile_id) REFERENCES profiles(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS soft_delete_backups (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  backup_reason TEXT NOT NULL,
  snapshot_json TEXT NOT NULL,
  r2_keys_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS service_review_nips (
  code TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL,
  owner_user_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'available', -- 'available' | 'used'
  used_by_hash TEXT,
  used_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (profile_id) REFERENCES profiles(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS reviews (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL,
  reviewer_hash TEXT NOT NULL,
  author_name TEXT NOT NULL,
  rating INTEGER NOT NULL CHECK(rating >= 1 AND rating <= 5),
  vote_weight INTEGER NOT NULL DEFAULT 1 CHECK(vote_weight IN (1, 2)),
  vote_mode TEXT NOT NULL DEFAULT 'free', -- 'free' | 'service_nip'
  badge_label TEXT, -- NULL o 'Cliente con NIP' (jamás 'Verificado')
  service_nip_code TEXT,
  comment TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(profile_id, reviewer_hash),
  FOREIGN KEY (profile_id) REFERENCES profiles(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS complaints (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL,
  reporter_hash TEXT NOT NULL,
  reason TEXT NOT NULL,
  details TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open', -- 'open' | 'reviewed' | 'dismissed' | 'strike_applied'
  admin_notes TEXT,
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  UNIQUE(profile_id, reporter_hash),
  FOREIGN KEY (profile_id) REFERENCES profiles(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS profanity_words (
  word TEXT PRIMARY KEY,
  category TEXT NOT NULL DEFAULT 'profanity',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS profile_metrics (
  profile_id TEXT PRIMARY KEY,
  visits INTEGER NOT NULL DEFAULT 0,
  nfc_taps INTEGER NOT NULL DEFAULT 0,
  calls INTEGER NOT NULL DEFAULT 0,
  whatsapp_clicks INTEGER NOT NULL DEFAULT 0,
  maps_clicks INTEGER NOT NULL DEFAULT 0,
  social_clicks INTEGER NOT NULL DEFAULT 0,
  video_clicks INTEGER NOT NULL DEFAULT 0,
  vcard_downloads INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (profile_id) REFERENCES profiles(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS ad_slots (
  slot_id TEXT PRIMARY KEY, -- 'home_header' | 'home_footer' | 'directory_header' | 'directory_footer'
  placement TEXT NOT NULL,
  advertiser_name TEXT,
  advertiser_email TEXT,
  target_url TEXT,
  image_r2_key TEXT,
  package_months INTEGER DEFAULT 1,
  start_month_year TEXT,
  end_month_year TEXT,
  expires_at TEXT,
  active INTEGER NOT NULL DEFAULT 0,
  impressions INTEGER NOT NULL DEFAULT 0,
  clicks INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ad_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  email TEXT NOT NULL,
  slot_id TEXT NOT NULL,
  package_months INTEGER NOT NULL,
  start_month_year TEXT NOT NULL,
  target_url TEXT NOT NULL,
  banner_r2_key TEXT,
  terms_accepted INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'approved' | 'rejected'
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS payment_links (
  id TEXT PRIMARY KEY,
  gateway TEXT NOT NULL DEFAULT 'paypal', -- 'paypal' | 'mercadopago' | 'stripe'
  modality TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  amount_mxn INTEGER NOT NULL DEFAULT 0,
  amount_usd REAL NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'USD',
  payment_url TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'sent', -- 'sent' | 'paid' | 'expired'
  created_by TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  email TEXT NOT NULL,
  role TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS deleted_blocks_120d (
  hash_value TEXT PRIMARY KEY,
  hash_type TEXT NOT NULL, -- 'email' | 'phone' | 'device'
  blocked_until TEXT NOT NULL,
  reason TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cron_logs (
  id TEXT PRIMARY KEY,
  run_at TEXT NOT NULL,
  purged_blocks_120d INTEGER NOT NULL DEFAULT 0,
  paused_profiles INTEGER NOT NULL DEFAULT 0,
  deleted_r2_orphans INTEGER NOT NULL DEFAULT 0,
  backup_r2_key TEXT,
  summary_json TEXT
);

-- Índices optimizados para consultas Edge de baja latencia
CREATE INDEX IF NOT EXISTS idx_profiles_user_id ON profiles(user_id);
CREATE INDEX IF NOT EXISTS idx_profiles_slug ON profiles(slug);
CREATE INDEX IF NOT EXISTS idx_profiles_bundle ON profiles(bundle_group_id);
CREATE INDEX IF NOT EXISTS idx_profiles_directory ON profiles(status, reviews_enabled, directory_category, state_name);
CREATE INDEX IF NOT EXISTS idx_profiles_keychain ON profiles(keychain_token);
CREATE INDEX IF NOT EXISTS idx_profile_media_profile ON profile_media(profile_id, media_type, is_deleted, sort_order);
CREATE INDEX IF NOT EXISTS idx_profile_media_shared ON profile_media(shared_resource_id);
CREATE INDEX IF NOT EXISTS idx_reviews_profile ON reviews(profile_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_service_nips_profile ON service_review_nips(profile_id, status);
CREATE INDEX IF NOT EXISTS idx_complaints_status ON complaints(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_nips_modality_status ON nips(modality, status);
CREATE INDEX IF NOT EXISTS idx_keychains_status ON nfc_keychains(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_courtesy_claims_email ON courtesy_claims(email);
CREATE INDEX IF NOT EXISTS idx_courtesy_claims_phone ON courtesy_claims(phone_e164);
CREATE INDEX IF NOT EXISTS idx_courtesy_claims_device ON courtesy_claims(device_hash);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_blocks_120d_until ON deleted_blocks_120d(blocked_until);
CREATE INDEX IF NOT EXISTS idx_soft_delete_profile ON soft_delete_backups(profile_id, created_at DESC);
