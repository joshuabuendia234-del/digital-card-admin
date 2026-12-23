import { DEFAULT_GATEWAYS, DEFAULT_PRICES } from "./payments";
import { logStructured, nowIso } from "./utils";

const SCHEMA_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS platform_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, google_sub TEXT UNIQUE, email TEXT UNIQUE NOT NULL, role TEXT NOT NULL DEFAULT 'client', legal_full_name TEXT, phone_country_code TEXT DEFAULT '52', phone_number TEXT, account_plan TEXT, is_courtesy INTEGER NOT NULL DEFAULT 0, registration_completed INTEGER NOT NULL DEFAULT 0, vencimiento_web TEXT, vencimiento_tarjeta TEXT, vencimiento_nfc TEXT, vencimiento_llavero TEXT, status TEXT NOT NULL DEFAULT 'pending', strikes_count INTEGER NOT NULL DEFAULT 0, strikes_notes TEXT NOT NULL DEFAULT '[]', suspended_reason TEXT, deactivated_at TEXT, device_hash TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS legal_acceptances (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, email TEXT NOT NULL, modality TEXT NOT NULL, ip_hash TEXT NOT NULL, device_hash TEXT NOT NULL, accepted_at TEXT NOT NULL, legal_version TEXT NOT NULL, check_terms_service INTEGER NOT NULL, check_retention_backup INTEGER NOT NULL, check_privacy_lfpdppp INTEGER NOT NULL, check_lawful_use_disclaimer INTEGER NOT NULL, user_agent TEXT)`,
  `CREATE TABLE IF NOT EXISTS nips (code TEXT PRIMARY KEY, modality TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'available', days_granted INTEGER NOT NULL DEFAULT 365, price_mxn INTEGER NOT NULL DEFAULT 0, price_usd REAL NOT NULL DEFAULT 0, payment_gateway TEXT NOT NULL DEFAULT 'paypal', valid_until TEXT, created_by_email TEXT NOT NULL, created_at TEXT NOT NULL, used_by_user_id TEXT, used_by_email TEXT, used_at TEXT, notes TEXT)`,
  `CREATE TABLE IF NOT EXISTS courtesy_invites (code TEXT PRIMARY KEY, label TEXT, days_valid INTEGER NOT NULL DEFAULT 40, status TEXT NOT NULL DEFAULT 'active', max_uses INTEGER, uses_count INTEGER NOT NULL DEFAULT 0, created_by_email TEXT NOT NULL, created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS courtesy_claims (id TEXT PRIMARY KEY, invite_code TEXT, claim_type TEXT NOT NULL DEFAULT 'courtesy_2x1', email TEXT NOT NULL, phone_e164 TEXT NOT NULL, device_hash TEXT NOT NULL, user_id TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, blocked_until TEXT)`,
  `CREATE TABLE IF NOT EXISTS profiles (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, profile_type TEXT NOT NULL, bundle_group_id TEXT, slug TEXT UNIQUE NOT NULL, keychain_token TEXT UNIQUE, theme TEXT NOT NULL DEFAULT 'corporativo', status TEXT NOT NULL DEFAULT 'active', public_alias TEXT, profession_or_category TEXT, directory_category TEXT DEFAULT 'Otro', categoria TEXT DEFAULT 'Otro', subcategoria TEXT, especialidad TEXT, state_name TEXT, estado_origen TEXT, municipality_name TEXT, municipio TEXT, coverage_states_json TEXT NOT NULL DEFAULT '[]', tagline TEXT, hero_image_key TEXT, hero_cta_text TEXT, hero_cta_url TEXT, profile_photo_key TEXT, logo_key TEXT, phone_country_code TEXT DEFAULT '52', phone_number TEXT, whatsapp_country_code TEXT DEFAULT '52', whatsapp_number TEXT, secondary_phones_json TEXT NOT NULL DEFAULT '[]', email_public TEXT, address_text TEXT, maps_url TEXT, timezone TEXT NOT NULL DEFAULT 'America/Mexico_City', about_text TEXT, schedule_json TEXT NOT NULL DEFAULT '{}', costs_json TEXT NOT NULL DEFAULT '[]', promotions_json TEXT NOT NULL DEFAULT '[]', faq_json TEXT NOT NULL DEFAULT '[]', socials_json TEXT NOT NULL DEFAULT '{}', payment_links_json TEXT DEFAULT '{}', tipo_perfil TEXT DEFAULT 'interno', url_externa TEXT, directorio_activo INTEGER DEFAULT 0, destacado INTEGER DEFAULT 0, vigencia_directorio TEXT, show_visit_counter INTEGER NOT NULL DEFAULT 0, show_floating_whatsapp INTEGER NOT NULL DEFAULT 1, reviews_enabled INTEGER NOT NULL DEFAULT 0, reviews_lfpdppp_accepted_at TEXT, synced_from_web INTEGER NOT NULL DEFAULT 0, is_courtesy INTEGER NOT NULL DEFAULT 0, expires_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS directorio_config (id INTEGER PRIMARY KEY CHECK (id = 1), modo_monetizacion TEXT NOT NULL DEFAULT 'gratuito', actualizado_en TEXT DEFAULT CURRENT_TIMESTAMP)`,
  `CREATE TABLE IF NOT EXISTS directorio_banners (id INTEGER PRIMARY KEY AUTOINCREMENT, categoria TEXT NOT NULL UNIQUE, imagen_url TEXT, enlace_destino TEXT, activo INTEGER NOT NULL DEFAULT 0, vigencia TEXT, modo_respaldo TEXT NOT NULL DEFAULT 'digital_card')`,
  `CREATE TABLE IF NOT EXISTS profile_media (id TEXT PRIMARY KEY, profile_id TEXT NOT NULL, bundle_group_id TEXT, shared_resource_id TEXT, media_type TEXT NOT NULL, r2_key TEXT, external_url TEXT, caption TEXT, sort_order INTEGER NOT NULL DEFAULT 0, is_deleted INTEGER NOT NULL DEFAULT 0, deleted_at TEXT, created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS soft_delete_backups (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, profile_id TEXT NOT NULL, backup_reason TEXT NOT NULL, snapshot_json TEXT NOT NULL, r2_keys_json TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS service_review_nips (code TEXT PRIMARY KEY, profile_id TEXT NOT NULL, owner_user_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'available', used_by_hash TEXT, used_at TEXT, created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS reviews (id TEXT PRIMARY KEY, profile_id TEXT NOT NULL, reviewer_hash TEXT NOT NULL, author_name TEXT NOT NULL, rating INTEGER NOT NULL, vote_weight INTEGER NOT NULL DEFAULT 1, vote_mode TEXT NOT NULL DEFAULT 'free', badge_label TEXT, service_nip_code TEXT, comment TEXT, created_at TEXT NOT NULL, UNIQUE(profile_id, reviewer_hash))`,
  `CREATE TABLE IF NOT EXISTS complaints (id TEXT PRIMARY KEY, profile_id TEXT NOT NULL, reporter_hash TEXT NOT NULL, reason TEXT NOT NULL, details TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', admin_notes TEXT, created_at TEXT NOT NULL, resolved_at TEXT, UNIQUE(profile_id, reporter_hash))`,
  `CREATE TABLE IF NOT EXISTS profanity_words (word TEXT PRIMARY KEY, category TEXT NOT NULL DEFAULT 'profanity', created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS profile_metrics (profile_id TEXT PRIMARY KEY, visits INTEGER NOT NULL DEFAULT 0, nfc_taps INTEGER NOT NULL DEFAULT 0, calls INTEGER NOT NULL DEFAULT 0, whatsapp_clicks INTEGER NOT NULL DEFAULT 0, maps_clicks INTEGER NOT NULL DEFAULT 0, social_clicks INTEGER NOT NULL DEFAULT 0, video_clicks INTEGER NOT NULL DEFAULT 0, vcard_downloads INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS ad_slots (slot_id TEXT PRIMARY KEY, placement TEXT NOT NULL, advertiser_name TEXT, advertiser_email TEXT, target_url TEXT, image_r2_key TEXT, package_months INTEGER DEFAULT 1, start_month_year TEXT, end_month_year TEXT, expires_at TEXT, active INTEGER NOT NULL DEFAULT 0, impressions INTEGER NOT NULL DEFAULT 0, clicks INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS ad_requests (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, email TEXT NOT NULL, slot_id TEXT NOT NULL, package_months INTEGER NOT NULL, start_month_year TEXT NOT NULL, target_url TEXT NOT NULL, banner_r2_key TEXT, terms_accepted INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS payment_links (id TEXT PRIMARY KEY, gateway TEXT NOT NULL DEFAULT 'paypal', modality TEXT NOT NULL, customer_email TEXT NOT NULL, amount_mxn INTEGER NOT NULL DEFAULT 0, amount_usd REAL NOT NULL DEFAULT 0, currency TEXT NOT NULL DEFAULT 'USD', payment_url TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'sent', created_by TEXT, created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, email TEXT NOT NULL, role TEXT NOT NULL, expires_at TEXT NOT NULL, created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS deleted_blocks_120d (hash_value TEXT PRIMARY KEY, hash_type TEXT NOT NULL, blocked_until TEXT NOT NULL, reason TEXT, created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS cron_logs (id TEXT PRIMARY KEY, run_at TEXT NOT NULL, purged_blocks_120d INTEGER NOT NULL DEFAULT 0, paused_profiles INTEGER NOT NULL DEFAULT 0, deleted_r2_orphans INTEGER NOT NULL DEFAULT 0, backup_r2_key TEXT, summary_json TEXT)`,
  `CREATE INDEX IF NOT EXISTS idx_profiles_user_id ON profiles(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_profiles_slug ON profiles(slug)`,
  `CREATE INDEX IF NOT EXISTS idx_profiles_directorio_v2 ON profiles(categoria, directorio_activo, destacado)`,
  `CREATE INDEX IF NOT EXISTS idx_profiles_ubicacion_v2 ON profiles(estado_origen, municipio)`,
  `CREATE INDEX IF NOT EXISTS idx_reviews_profile ON reviews(profile_id, created_at DESC)`,
];

const DEFAULT_PROFANITY_WORDS = [
  "pendejo",
  "pendeja",
  "puto",
  "puta",
  "chingar",
  "chingada",
  "cabron",
  "cabrona",
  "verga",
  "culero",
  "culera",
  "mamada",
  "estafador",
  "narcotrafico",
  "cocaina",
  "metanfetamina",
  "extorsion",
  "fraude",
];

const DEFAULT_LEGAL_TEXTS = {
  terms_service:
    "Términos de Servicio y Condiciones de Suscripción de DIGITAL CARD (Walter Media Studio). Cada suscripción regular otorga 365 días de alojamiento en Cloudflare Edge; en Paquete Integral 2x1 la Página Web cuenta con 365 días y la Tarjeta Virtual con 395 días calendario (365 + 30 días de regalo). Las pruebas gratuitas / cortesías otorgan 40 días sin costo incluyendo visibilidad en /directorio. Al vencer sin renovación, el servicio pasa automáticamente a estado 'En Pausa' conservando datos, recursos, enlace y código QR.",
  retention_backup:
    "Política de Retención y Respaldo: Para auditoría, seguridad legal y prevención de abusos, toda eliminación masiva de imágenes, videos o datos clave se ejecuta como soft-delete, conservando una copia privada de respaldo en Cloudflare R2/D1 exclusivamente accesible para el administrador. Las bajas o bloqueos conservan una huella SHA-256 anónima e irreversible durante 120 días.",
  privacy_lfpdppp:
    "Aviso de Privacidad (LFPDPPP de México): Walter Media Studio protege tus datos personales conforme a la Ley Federal de Protección de Datos Personales en Posesión de los Particulares. Por privacidad y seguridad no se solicita ni publica tu colonia. Para prevenir reseñas duplicadas, denuncias repetidas y abuso de cortesías se emplea un hash criptográfico SHA-256 irreversible (IP + navegador/dispositivo) con retención máxima de 120 días tras baja.",
  lawful_use_disclaimer:
    "Uso Lícito y Deslinde Total de Responsabilidad: El suscriptor y titular asume de manera total, directa y exclusiva toda la responsabilidad legal por el contenido, enlaces externos, archivos multimedia, productos, servicios y mensajes publicados a través de su tarjeta o página web, deslindando y eximiendo formalmente a Walter Media Studio y a la plataforma DIGITAL CARD de cualquier uso indebido, engañoso o ilícito. DIGITAL CARD se reserva la facultad de suspensión inmediata, bloqueo irrevocable y eliminación definitiva sin derecho a reembolso.",
  ads_terms:
    "Términos y Condiciones de Publicidad: Los espacios publicitarios oficiales (800 × 200 px, proporción 4:1) operan bajo paquetes de 1, 3, 6 meses y 1 año. Todo anuncio está sujeto a revisión administrativa de uso lícito.",
};

const DEFAULT_FAQ = [
  {
    q: "¿Cómo comparto mi Tarjeta Digital o Página Web?",
    a: "Mediante tu enlace limpio permanente y tu código QR descargable de alta resolución (SVG y PNG), listo para WhatsApp, redes sociales, tarjetas impresas y volantes.",
  },
  {
    q: "¿Cuánto dura la prueba gratuita?",
    a: "Todas las modalidades de cortesía o prueba gratuita (Tarjeta Virtual, Página Web y Paquete Integral 2x1, incluyendo visibilidad en el Directorio Público) duran 40 días sin costo.",
  },
  {
    q: "¿Qué ocurre cuando se cumplen 365 días en el Paquete Integral 2x1 pagado?",
    a: "La Página Web pasa a 'En Pausa' conservando todo tu contenido y tu Tarjeta Virtual continúa operando 30 días extra gratis (395 días en total) de forma autónoma.",
  },
];

const DEFAULT_AD_SLOTS = [
  { slot_id: "home_header", placement: "Página de Inicio — Cabecera (800×200 px)" },
  { slot_id: "home_footer", placement: "Página de Inicio — Pie de página (800×200 px)" },
  { slot_id: "directory_header", placement: "Directorio Público — Cabecera (800×200 px)" },
  { slot_id: "directory_footer", placement: "Directorio Público — Pie de página (800×200 px)" },
];

export async function initializeCloudflareResources(env: Env): Promise<{
  d1_tables_verified: number;
  r2_prefixes_verified: string[];
  default_courtesy_code: string;
  timestamp: string;
}> {
  const now = nowIso();

  for (const sql of SCHEMA_STATEMENTS) {
    await env.digital.prepare(sql).run();
  }

  // Asegurar columnas nuevas en profiles si la tabla existía previamente
  const colsRes = await env.digital.prepare("PRAGMA table_info(profiles)").all<{ name: string }>();
  const existingCols = new Set((colsRes.results || []).map((c) => c.name));
  const requiredCols: Array<[string, string]> = [
    ["categoria", "TEXT DEFAULT 'Otro'"],
    ["subcategoria", "TEXT"],
    ["especialidad", "TEXT"],
    ["estado_origen", "TEXT"],
    ["municipio", "TEXT"],
    ["tipo_perfil", "TEXT DEFAULT 'interno'"],
    ["url_externa", "TEXT"],
    ["directorio_activo", "INTEGER DEFAULT 0"],
    ["destacado", "INTEGER DEFAULT 0"],
    ["vigencia_directorio", "TEXT"],
    ["payment_links_json", "TEXT DEFAULT '{}'"],
  ];
  for (const [col, def] of requiredCols) {
    if (!existingCols.has(col)) {
      await env.digital.prepare(`ALTER TABLE profiles ADD COLUMN ${col} ${def}`).run();
    }
  }

  await env.digital
    .prepare("INSERT OR IGNORE INTO directorio_config (id, modo_monetizacion) VALUES (1, 'gratuito')")
    .run();

  for (const cat of ["Música", "Entretenimiento", "Profesionistas y Oficios", "Otro"]) {
    await env.digital
      .prepare("INSERT OR IGNORE INTO directorio_banners (categoria, modo_respaldo) VALUES (?, 'digital_card')")
      .bind(cat)
      .run();
  }

  const defaultSettings: Array<[string, string]> = [
    ["prices_json", JSON.stringify(DEFAULT_PRICES)],
    ["payment_gateways_json", JSON.stringify(DEFAULT_GATEWAYS)],
    [
      "platform_socials_json",
      JSON.stringify({
        facebook: "",
        tiktok: "",
        youtube: "",
        instagram: "",
        x: "",
        linkedin: "",
        whatsapp: "",
      }),
    ],
    ["legal_texts_json", JSON.stringify(DEFAULT_LEGAL_TEXTS)],
    ["faq_json", JSON.stringify(DEFAULT_FAQ)],
    ["demos_json", JSON.stringify([])],
    ["official_logo_key", ""],
    ["fallback_banner_key", ""],
    ["default_courtesy_code", "CORTESIA-2X1-MES"],
  ];

  for (const [key, value] of defaultSettings) {
    await env.digital
      .prepare("INSERT OR IGNORE INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?)")
      .bind(key, value, now)
      .run();
  }

  for (const slot of DEFAULT_AD_SLOTS) {
    await env.digital
      .prepare("INSERT OR IGNORE INTO ad_slots (slot_id, placement, active, updated_at) VALUES (?, ?, 0, ?)")
      .bind(slot.slot_id, slot.placement, now)
      .run();
  }

  for (const word of DEFAULT_PROFANITY_WORDS) {
    await env.digital
      .prepare("INSERT OR IGNORE INTO profanity_words (word, category, created_at) VALUES (?, 'profanity', ?)")
      .bind(word, now)
      .run();
  }

  await env.digital
    .prepare(
      `INSERT INTO courtesy_invites (code, label, days_valid, status, max_uses, uses_count, created_by_email, created_at)
       VALUES ('CORTESIA-2X1-MES', 'Invitación Oficial 40 Días Gratis Paquete Integral 2x1', 40, 'active', NULL, 0, 'system@waltermediastudio.com', ?)
       ON CONFLICT(code) DO UPDATE SET days_valid = 40, label = 'Invitación Oficial 40 Días Gratis Paquete Integral 2x1'`
    )
    .bind(now)
    .run();

  const prefixes = ["branding/.keep", "profiles/.keep", "ads/.keep", "backups/.keep"];
  for (const key of prefixes) {
    const existing = await env.card.head(key);
    if (!existing) {
      await env.card.put(key, `DIGITAL CARD R2 prefix initialized at ${now}`, {
        httpMetadata: { contentType: "text/plain; charset=utf-8" },
      });
    }
  }

  logStructured("info", "Cloudflare D1 and R2 initialized idempotently", {
    statements: SCHEMA_STATEMENTS.length,
    prefixes,
  });

  return {
    d1_tables_verified: SCHEMA_STATEMENTS.length,
    r2_prefixes_verified: prefixes,
    default_courtesy_code: "CORTESIA-2X1-MES",
    timestamp: now,
  };
}
