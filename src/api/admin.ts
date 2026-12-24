import type { Modality, SessionUser } from "../types";
import { initializeCloudflareResources } from "../lib/bootstrap";
import { createDynamicPaymentLink, getGatewayConfig, getPlatformPrices, resolvePriceForModality } from "../lib/payments";
import { generateQrSvg } from "../lib/qr";
import {
  applySecurityHeaders,
  generateSafeCode,
  isValidHttpUrl,
  jsonResponse,
  sanitizePlainText,
  sha256Hex,
} from "../lib/security";
import { addDaysIso, generateUniqueSlug, logStructured, normalizeDigits, nowIso, safeJsonParse } from "../lib/utils";
import { runDailyMaintenanceCron } from "../cron";

const MAX_IMAGE_BYTES = 1048576; // Estricto < 1 MB
const ALLOWED_IMAGE_TYPES = new Set(["image/webp", "image/jpeg", "image/png"]);
const DIRECTORY_BANNER_CATS = new Set(["Música", "Entretenimiento", "Profesionistas y Oficios", "Otro"]);

export async function handleAdminApi(
  request: Request,
  env: Env,
  admin: SessionUser,
  url: URL
): Promise<Response> {
  const path = url.pathname;
  const method = request.method;

  try {
    // 1. Resumen global + Marcador Global de Visitas (sin NFC / Llaveros)
    if (path === "/api/admin/bootstrap-summary" && method === "GET") {
      const prices = await getPlatformPrices(env.digital);
      const gateways = await getGatewayConfig(env.digital);

      const settingsRows = await env.digital
        .prepare(
          "SELECT key, value FROM platform_settings WHERE key IN ('official_logo_key','fallback_banner_key','platform_socials_json','legal_texts_json','faq_json','demos_json','first_admin_email','default_courtesy_code')"
        )
        .all<{ key: string; value: string }>();
      const settingsMap: Record<string, string> = {};
      for (const r of settingsRows.results || []) settingsMap[r.key] = r.value;

      const globalMetrics = await env.digital
        .prepare(
          `SELECT
             COALESCE(SUM(CASE WHEN p.profile_type = 'web' THEN m.visits ELSE 0 END), 0) AS total_web_visits,
             COALESCE(SUM(CASE WHEN p.profile_type = 'virtual' THEN m.visits ELSE 0 END), 0) AS total_card_visits,
             COALESCE(SUM(m.visits), 0) AS total_link_qr_visits,
             COALESCE(SUM(m.vcard_downloads), 0) AS total_vcards
           FROM profiles p
           LEFT JOIN profile_metrics m ON m.profile_id = p.id
           WHERE p.profile_type IN ('virtual', 'web')`
        )
        .first<Record<string, number>>();

      const counts = await env.digital
        .prepare(
          `SELECT
             (SELECT COUNT(*) FROM profiles WHERE profile_type = 'virtual' AND COALESCE(tipo_perfil,'interno') = 'interno') AS virtual_count,
             (SELECT COUNT(*) FROM profiles WHERE profile_type = 'web' AND COALESCE(tipo_perfil,'interno') = 'interno') AS web_count,
             (SELECT COUNT(DISTINCT bundle_group_id) FROM profiles WHERE bundle_group_id IS NOT NULL) AS bundle_count,
             (SELECT COUNT(*) FROM profiles WHERE COALESCE(tipo_perfil,'interno') = 'externo') AS external_count,
             (SELECT COUNT(*) FROM profiles WHERE directorio_activo = 1) AS directory_active_count,
             (SELECT COUNT(*) FROM complaints WHERE status = 'open') AS open_complaints,
             (SELECT COUNT(*) FROM ad_requests WHERE status = 'pending') AS pending_ad_requests`
        )
        .first<Record<string, number>>();

      const dirCfg = await env.digital
        .prepare("SELECT modo_monetizacion FROM directorio_config WHERE id = 1")
        .first<{ modo_monetizacion: string }>()
        .catch(() => null);

      return jsonResponse({
        admin,
        urls: {
          admin: env.ADMIN_BASE_URL,
          client: env.CLIENT_PANEL_URL,
          public: env.PUBLIC_SITE_URL,
          campaigns_sso: env.RED_CAMPAIGNS_URL,
        },
        official_logo_key: settingsMap.official_logo_key || "",
        fallback_banner_key: settingsMap.fallback_banner_key || "",
        default_courtesy_code: settingsMap.default_courtesy_code || "CORTESIA-2X1-MES",
        socials: safeJsonParse(settingsMap.platform_socials_json, {}),
        legal_texts: safeJsonParse(settingsMap.legal_texts_json, {}),
        faq: safeJsonParse(settingsMap.faq_json, []),
        demos: safeJsonParse(settingsMap.demos_json, []),
        prices,
        gateways,
        modo_monetizacion: dirCfg?.modo_monetizacion || "gratuito",
        global_scoreboard: {
          total_combined_visits:
            (globalMetrics?.total_web_visits || 0) + (globalMetrics?.total_card_visits || 0),
          total_web_visits: globalMetrics?.total_web_visits || 0,
          total_card_visits: globalMetrics?.total_card_visits || 0,
          total_link_qr_visits: globalMetrics?.total_link_qr_visits || 0,
          total_vcards: globalMetrics?.total_vcards || 0,
        },
        counts: counts || {},
      });
    }

    // 2. Botón "Conexión Cloudflare (D1 / R2)" — Autoinicialización idempotente
    if (path === "/api/admin/cloudflare/init" && method === "POST") {
      const result = await initializeCloudflareResources(env);
      return jsonResponse({ ok: true, ...result });
    }

    // 3. Logotipo oficial DIGITAL CARD y banner de respaldo en R2 (env.card)
    if (path === "/api/admin/branding/upload" && method === "POST") {
      const formData = await request.formData();
      const target = sanitizePlainText(formData.get("target"), 32);
      const file = formData.get("file");
      if (!(file instanceof File)) return jsonResponse({ error: "Archivo de imagen requerido." }, 400);
      if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
        return jsonResponse({ error: "Solo se permiten imágenes WebP, JPEG o PNG." }, 400);
      }
      if (file.size >= MAX_IMAGE_BYTES) {
        return jsonResponse({ error: "La imagen excede el límite estricto de 1 MB." }, 400);
      }

      const settingKey = target === "fallback_banner" ? "fallback_banner_key" : "official_logo_key";
      const prev = await env.digital
        .prepare("SELECT value FROM platform_settings WHERE key = ?")
        .bind(settingKey)
        .first<{ value: string }>();

      const ext = file.type === "image/webp" ? "webp" : file.type === "image/png" ? "png" : "jpg";
      const r2Key = `branding/${target}-${Date.now()}.${ext}`;

      await env.card.put(r2Key, file.stream(), {
        httpMetadata: { contentType: file.type, cacheControl: "public, max-age=31536000, immutable" },
      });

      await env.digital
        .prepare(
          "INSERT INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at"
        )
        .bind(settingKey, r2Key, nowIso())
        .run();

      if (prev?.value && prev.value !== r2Key) await env.card.delete(prev.value);
      return jsonResponse({ ok: true, key: r2Key });
    }

    if (path === "/api/admin/branding/delete" && method === "DELETE") {
      const target = url.searchParams.get("target") || "official_logo";
      const settingKey = target === "fallback_banner" ? "fallback_banner_key" : "official_logo_key";
      const prev = await env.digital
        .prepare("SELECT value FROM platform_settings WHERE key = ?")
        .bind(settingKey)
        .first<{ value: string }>();
      if (prev?.value) await env.card.delete(prev.value);
      await env.digital
        .prepare(
          "INSERT INTO platform_settings (key, value, updated_at) VALUES (?, '', ?) ON CONFLICT(key) DO UPDATE SET value = '', updated_at = excluded.updated_at"
        )
        .bind(settingKey, nowIso())
        .run();
      return jsonResponse({ ok: true });
    }

    // 4. Configuración global: Celular WhatsApp exclusivo, Redes Sociales, Tarifas MXN/USD, Pasarelas y Legales
    if (path === "/api/admin/settings/whatsapp" && method === "PUT") {
      const body = (await request.json()) as { whatsapp?: string };
      const prevRow = await env.digital
        .prepare("SELECT value FROM platform_settings WHERE key = 'platform_socials_json'")
        .first<{ value: string }>();
      const current = safeJsonParse<Record<string, string>>(prevRow?.value, {});
      const cleanWa = normalizeDigits(body.whatsapp || "", 18);
      const updated = { ...current, whatsapp: cleanWa };
      await env.digital
        .prepare(
          "INSERT INTO platform_settings (key, value, updated_at) VALUES ('platform_socials_json', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at"
        )
        .bind(JSON.stringify(updated), nowIso())
        .run();
      return jsonResponse({ ok: true, whatsapp: cleanWa });
    }

    if (path === "/api/admin/settings/socials" && method === "PUT") {
      const body = (await request.json()) as Record<string, string>;
      const prevRow = await env.digital
        .prepare("SELECT value FROM platform_settings WHERE key = 'platform_socials_json'")
        .first<{ value: string }>();
      const prev = safeJsonParse<Record<string, string>>(prevRow?.value, {});
      const clean = {
        facebook: sanitizePlainText(body.facebook, 300),
        tiktok: sanitizePlainText(body.tiktok, 300),
        youtube: sanitizePlainText(body.youtube, 300),
        instagram: sanitizePlainText(body.instagram, 300),
        x: sanitizePlainText(body.x, 300),
        linkedin: sanitizePlainText(body.linkedin, 300),
        whatsapp: body.whatsapp !== undefined ? normalizeDigits(body.whatsapp, 18) : prev.whatsapp || "",
      };
      await env.digital
        .prepare(
          "INSERT INTO platform_settings (key, value, updated_at) VALUES ('platform_socials_json', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at"
        )
        .bind(JSON.stringify(clean), nowIso())
        .run();
      return jsonResponse({ ok: true, socials: clean });
    }

    if (path === "/api/admin/settings/prices" && method === "PUT") {
      const body = (await request.json()) as Record<string, unknown>;
      const current = await getPlatformPrices(env.digital);
      const updated = {
        virtual_mxn: Math.max(0, Number(body.virtual_mxn ?? current.virtual_mxn)),
        virtual_usd: Math.max(0, Number(body.virtual_usd ?? current.virtual_usd)),
        web_mxn: Math.max(0, Number(body.web_mxn ?? current.web_mxn)),
        web_usd: Math.max(0, Number(body.web_usd ?? current.web_usd)),
        bundle_2x1_mxn: Math.max(0, Number(body.bundle_2x1_mxn ?? current.bundle_2x1_mxn)),
        bundle_2x1_usd: Math.max(0, Number(body.bundle_2x1_usd ?? current.bundle_2x1_usd)),
        promo_2x1_exclusive: Boolean(body.promo_2x1_exclusive ?? current.promo_2x1_exclusive),
        promo_2x1_active: Boolean(body.promo_2x1_active ?? current.promo_2x1_active),
        promo_2x1_valid_until: sanitizePlainText(body.promo_2x1_valid_until || current.promo_2x1_valid_until, 20),
        promo_5d_discount_20_enabled: Boolean(
          body.promo_5d_discount_20_enabled ?? current.promo_5d_discount_20_enabled
        ),
      };
      await env.digital
        .prepare(
          "INSERT INTO platform_settings (key, value, updated_at) VALUES ('prices_json', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at"
        )
        .bind(JSON.stringify(updated), nowIso())
        .run();
      return jsonResponse({ ok: true, prices: updated });
    }

    if (path === "/api/admin/settings/gateways" && method === "PUT") {
      const body = (await request.json()) as Record<string, unknown>;
      const current = await getGatewayConfig(env.digital);
      const mpLink = sanitizePlainText(body.mercadopago_link ?? current.mercadopago_link ?? "", 400);
      const stLink = sanitizePlainText(body.stripe_link ?? current.stripe_link ?? "", 400);
      if (mpLink && !isValidHttpUrl(mpLink)) return jsonResponse({ error: "URL de Mercado Pago inválida." }, 400);
      if (stLink && !isValidHttpUrl(stLink)) return jsonResponse({ error: "URL de Stripe inválida." }, 400);

      const updated = {
        paypal_active: Boolean(body.paypal_active ?? current.paypal_active),
        paypal_me_handle: sanitizePlainText(body.paypal_me_handle ?? current.paypal_me_handle, 100),
        paypal_business_email: sanitizePlainText(body.paypal_business_email ?? current.paypal_business_email, 150),
        paypal_currency_note: sanitizePlainText(body.paypal_currency_note ?? current.paypal_currency_note, 600),
        mercadopago_enabled: Boolean(body.mercadopago_enabled ?? current.mercadopago_enabled),
        mercadopago_link: mpLink,
        mercadopago_status: Boolean(body.mercadopago_enabled) ? "active" : "future_ready",
        stripe_enabled: Boolean(body.stripe_enabled ?? current.stripe_enabled),
        stripe_link: stLink,
        stripe_status: Boolean(body.stripe_enabled) ? "active" : "future_ready",
      };
      await env.digital
        .prepare(
          "INSERT INTO platform_settings (key, value, updated_at) VALUES ('payment_gateways_json', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at"
        )
        .bind(JSON.stringify(updated), nowIso())
        .run();
      return jsonResponse({ ok: true, gateways: updated });
    }

    if (path === "/api/admin/settings/content" && method === "PUT") {
      const body = (await request.json()) as {
        legal_texts?: Record<string, string>;
        faq?: Array<{ q: string; a: string }>;
        demos?: Array<{ title: string; type: string; url: string }>;
      };
      const now = nowIso();
      if (body.legal_texts) {
        await env.digital
          .prepare(
            "INSERT INTO platform_settings (key, value, updated_at) VALUES ('legal_texts_json', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at"
          )
          .bind(JSON.stringify(body.legal_texts), now)
          .run();
      }
      if (body.faq) {
        await env.digital
          .prepare(
            "INSERT INTO platform_settings (key, value, updated_at) VALUES ('faq_json', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at"
          )
          .bind(JSON.stringify(body.faq), now)
          .run();
      }
      if (body.demos) {
        await env.digital
          .prepare(
            "INSERT INTO platform_settings (key, value, updated_at) VALUES ('demos_json', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at"
          )
          .bind(JSON.stringify(body.demos), now)
          .run();
      }
      return jsonResponse({ ok: true });
    }

    // 5. Generador Administrativo: (1) Tarjetas propias ilimitadas sin NIP (solo Tarjeta Virtual, Web y 2x1 — enlaces y QR)
    if (path === "/api/admin/generate/own" && method === "POST") {
      const body = (await request.json()) as {
        email: string;
        legal_full_name: string;
        public_alias?: string;
        phone_country_code?: string;
        phone_number?: string;
        modality: Modality;
        custom_days?: number;
      };

      const email = sanitizePlainText(body.email, 160).toLowerCase();
      const legalName = sanitizePlainText(body.legal_full_name, 160);
      const alias = sanitizePlainText(body.public_alias, 160);
      const modality: Modality =
        body.modality === "web" || body.modality === "bundle_2x1_virtual" ? body.modality : "virtual";
      const days = Math.max(1, Math.min(3650, Number(body.custom_days || 365)));

      if (!email || !email.includes("@") || !legalName) {
        return jsonResponse({ error: "Correo Gmail y nombre legal completo son obligatorios." }, 400);
      }

      const now = nowIso();
      const cc = normalizeDigits(body.phone_country_code || "52", 4) || "52";
      const phone = normalizeDigits(body.phone_number || "", 15);

      const user = await env.digital
        .prepare("SELECT id, vencimiento_web, vencimiento_tarjeta FROM users WHERE email = ?")
        .bind(email)
        .first<{ id: string; vencimiento_web: string | null; vencimiento_tarjeta: string | null }>();

      let userId: string;
      if (!user) {
        userId = crypto.randomUUID();
        await env.digital
          .prepare(
            `INSERT INTO users (id, email, role, legal_full_name, phone_country_code, phone_number, account_plan, registration_completed, status, created_at, updated_at)
             VALUES (?, ?, 'client', ?, ?, ?, ?, 1, 'active', ?, ?)`
          )
          .bind(userId, email, legalName, cc, phone, modality, now, now)
          .run();
      } else {
        userId = user.id;
      }

      const createdProfiles: Array<{ id: string; type: string; slug: string; public_url: string; qr_url: string }> = [];
      const baseSlugName = alias || legalName;

      const createSingleProfile = async (
        profileType: "virtual" | "web",
        expIso: string,
        bundleGroupId: string | null,
        synced: number
      ) => {
        const pid = crypto.randomUUID();
        const slug = await generateUniqueSlug(env.digital, profileType === "web" ? `${baseSlugName}-web` : baseSlugName);
        await env.digital
          .prepare(
            `INSERT INTO profiles (id, user_id, profile_type, bundle_group_id, slug, theme, status, public_alias, phone_country_code, phone_number, whatsapp_country_code, whatsapp_number, tipo_perfil, categoria, synced_from_web, expires_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 'corporativo', 'active', ?, ?, ?, ?, ?, 'interno', 'Otro', ?, ?, ?, ?)`
          )
          .bind(pid, userId, profileType, bundleGroupId, slug, alias || null, cc, phone, cc, phone, synced, expIso, now, now)
          .run();
        await env.digital
          .prepare("INSERT OR IGNORE INTO profile_metrics (profile_id, updated_at) VALUES (?, ?)")
          .bind(pid, now)
          .run();
        const pubUrl = `${env.PUBLIC_SITE_URL}/${slug}`;
        createdProfiles.push({
          id: pid,
          type: profileType,
          slug,
          public_url: pubUrl,
          qr_url: `/api/admin/qr?url=${encodeURIComponent(pubUrl)}`,
        });
      };

      if (modality === "bundle_2x1_virtual") {
        const bundleId = crypto.randomUUID();
        const expWeb = addDaysIso(user?.vencimiento_web, days);
        // Paquete Integral 2x1: Página Web 365 días + Tarjeta Virtual 395 días (365 + 30 regalo)
        const expCard = addDaysIso(user?.vencimiento_tarjeta, days + 30);
        await createSingleProfile("web", expWeb, bundleId, 0);
        await createSingleProfile("virtual", expCard, bundleId, 1);

        await env.digital
          .prepare("UPDATE users SET vencimiento_web = ?, vencimiento_tarjeta = ?, account_plan = ?, status = 'active', updated_at = ? WHERE id = ?")
          .bind(expWeb, expCard, modality, now, userId)
          .run();
      } else {
        const pType: "virtual" | "web" = modality === "web" ? "web" : "virtual";
        const exp = addDaysIso(pType === "web" ? user?.vencimiento_web : user?.vencimiento_tarjeta, days);
        await createSingleProfile(pType, exp, null, 0);
        const col = pType === "web" ? "vencimiento_web" : "vencimiento_tarjeta";
        await env.digital
          .prepare(`UPDATE users SET ${col} = ?, account_plan = ?, status = 'active', updated_at = ? WHERE id = ?`)
          .bind(exp, modality, now, userId)
          .run();
      }

      logStructured("info", "Admin created own profile(s) without NIP", { email, modality, count: createdProfiles.length });
      return jsonResponse({ ok: true, profiles: createdProfiles });
    }

    // 6. Generador Administrativo: (2) Cortesías / Prueba Gratuita de 40 DÍAS sin NIP + QR
    if (path === "/api/admin/generate/courtesy" && method === "POST") {
      const body = (await request.json()) as { label?: string; max_uses?: number | null };
      const code = generateSafeCode("CORT40", 8);
      const now = nowIso();
      await env.digital
        .prepare(
          `INSERT INTO courtesy_invites (code, label, days_valid, status, max_uses, uses_count, created_by_email, created_at)
           VALUES (?, ?, 40, 'active', ?, 0, ?, ?)`
        )
        .bind(code, sanitizePlainText(body.label || "Prueba Gratuita 40 días (2x1 / Virtual / Web)", 120), body.max_uses ?? null, admin.email, now)
        .run();

      const inviteUrl = `${env.CLIENT_PANEL_URL}/cortesia/${code}`;
      return jsonResponse({
        ok: true,
        code,
        days_valid: 40,
        invite_url: inviteUrl,
        qr_endpoint: `/api/admin/qr?url=${encodeURIComponent(inviteUrl)}`,
      });
    }

    if (path === "/api/admin/courtesies" && method === "GET") {
      const rows = await env.digital
        .prepare("SELECT * FROM courtesy_invites ORDER BY created_at DESC LIMIT 100")
        .all();
      return jsonResponse({ items: rows.results || [] });
    }

    // 7. Listado de perfiles internos por pestaña (Virtual, Web, 2x1)
    if (path === "/api/admin/profiles" && method === "GET") {
      const tab = url.searchParams.get("tab") || "all";
      let whereClause = "COALESCE(p.tipo_perfil,'interno') = 'interno' AND p.profile_type IN ('virtual','web')";
      if (tab === "virtual") whereClause += " AND p.profile_type = 'virtual'";
      else if (tab === "web") whereClause += " AND p.profile_type = 'web'";
      else if (tab === "bundle_2x1") whereClause += " AND p.bundle_group_id IS NOT NULL";

      const rows = await env.digital
        .prepare(
          `SELECT
             p.id, p.user_id, p.profile_type, p.bundle_group_id, p.slug, p.theme, p.status,
             p.public_alias, p.profession_or_category, p.categoria, p.subcategoria, p.especialidad,
             p.estado_origen, p.municipio, p.reviews_enabled, p.directorio_activo, p.destacado, p.vigencia_directorio,
             p.is_courtesy, p.expires_at, p.created_at, p.updated_at,
             u.email, u.legal_full_name, u.phone_country_code, u.phone_number, u.strikes_count, u.status AS user_status,
             u.vencimiento_web, u.vencimiento_tarjeta,
             COALESCE(m.visits, 0) AS visits_link_qr,
             COALESCE(m.vcard_downloads, 0) AS vcard_downloads,
             COALESCE(m.whatsapp_clicks, 0) AS whatsapp_clicks,
             (SELECT COUNT(*) FROM soft_delete_backups b WHERE b.profile_id = p.id) AS soft_delete_count
           FROM profiles p
           JOIN users u ON u.id = p.user_id
           LEFT JOIN profile_metrics m ON m.profile_id = p.id
           WHERE ${whereClause}
           ORDER BY p.created_at DESC
           LIMIT 300`
        )
        .all<Record<string, unknown>>();

      const enriched = (rows.results || []).map((row) => {
        const slug = String(row.slug || "");
        const publicUrl = `${env.PUBLIC_SITE_URL}/${slug}`;
        return {
          ...row,
          public_url: publicUrl,
          total_visits: Number(row.visits_link_qr || 0),
        };
      });

      return jsonResponse({ items: enriched });
    }

    // 8. Controles exclusivos del Admin sobre cada perfil (Pausar, Activar, Suspender, Eliminar, Extender)
    const profileActionMatch = path.match(/^\/api\/admin\/profiles\/([^/]+)\/action$/);
    if (profileActionMatch && method === "POST") {
      const profileId = profileActionMatch[1];
      const body = (await request.json()) as { action: string; days?: number; reason?: string };
      const profile = await env.digital
        .prepare("SELECT p.*, u.email, u.phone_country_code, u.phone_number FROM profiles p LEFT JOIN users u ON u.id = p.user_id WHERE p.id = ?")
        .bind(profileId)
        .first<Record<string, string | null>>();

      if (!profile) return jsonResponse({ error: "Perfil no encontrado." }, 404);
      const now = nowIso();

      if (body.action === "pause") {
        await env.digital.prepare("UPDATE profiles SET status = 'paused', updated_at = ? WHERE id = ?").bind(now, profileId).run();
      } else if (body.action === "activate") {
        await env.digital.prepare("UPDATE profiles SET status = 'active', updated_at = ? WHERE id = ?").bind(now, profileId).run();
      } else if (body.action === "suspend") {
        await env.digital.prepare("UPDATE profiles SET status = 'suspended', updated_at = ? WHERE id = ?").bind(now, profileId).run();
      } else if (body.action === "extend") {
        const extraDays = Math.max(1, Math.min(3650, Number(body.days || 365)));
        const newExp = addDaysIso(profile.expires_at, extraDays);
        await env.digital
          .prepare("UPDATE profiles SET status = 'active', expires_at = ?, is_courtesy = 0, updated_at = ? WHERE id = ?")
          .bind(newExp, now, profileId)
          .run();
      } else if (body.action === "delete") {
        const blockedUntil = addDaysIso(now, 120);
        if (profile.email) {
          const emailHash = await sha256Hex(profile.email.toLowerCase());
          await env.digital
            .prepare("INSERT OR REPLACE INTO deleted_blocks_120d (hash_value, hash_type, blocked_until, reason, created_at) VALUES (?, 'email', ?, ?, ?)")
            .bind(emailHash, blockedUntil, sanitizePlainText(body.reason || "Eliminación definitiva admin", 200), now)
            .run();
        }
        if (profile.phone_number) {
          const phoneHash = await sha256Hex(`${profile.phone_country_code || "52"}${profile.phone_number}`);
          await env.digital
            .prepare("INSERT OR REPLACE INTO deleted_blocks_120d (hash_value, hash_type, blocked_until, reason, created_at) VALUES (?, 'phone', ?, ?, ?)")
            .bind(phoneHash, blockedUntil, sanitizePlainText(body.reason || "Eliminación definitiva admin", 200), now)
            .run();
        }
        await env.digital.prepare("DELETE FROM profiles WHERE id = ?").bind(profileId).run();
      } else {
        return jsonResponse({ error: "Acción inválida." }, 400);
      }

      return jsonResponse({ ok: true });
    }

    // 9. Inspector de respaldos Soft-Delete (solo administrador)
    const backupsMatch = path.match(/^\/api\/admin\/profiles\/([^/]+)\/backups$/);
    if (backupsMatch && method === "GET") {
      const profileId = backupsMatch[1];
      const backups = await env.digital
        .prepare("SELECT * FROM soft_delete_backups WHERE profile_id = ? ORDER BY created_at DESC LIMIT 50")
        .bind(profileId)
        .all();
      const deletedMedia = await env.digital
        .prepare("SELECT * FROM profile_media WHERE profile_id = ? AND is_deleted = 1 ORDER BY deleted_at DESC")
        .bind(profileId)
        .all();
      return jsonResponse({
        backups: backups.results || [],
        deleted_media: deletedMedia.results || [],
      });
    }

    // 10. Generador manual de NIPs (solo Virtual, Web y 2x1 — sin NFC ni Llavero)
    if (path === "/api/admin/nips" && method === "GET") {
      const modality = url.searchParams.get("modality");
      const query = modality
        ? env.digital.prepare("SELECT * FROM nips WHERE modality = ? ORDER BY created_at DESC LIMIT 200").bind(modality)
        : env.digital.prepare("SELECT * FROM nips ORDER BY created_at DESC LIMIT 200");
      const rows = await query.all();
      return jsonResponse({ items: rows.results || [] });
    }

    if (path === "/api/admin/nips" && method === "POST") {
      const body = (await request.json()) as {
        modality: Modality;
        quantity?: number;
        notes?: string;
        payment_gateway?: string;
      };
      const qty = Math.max(1, Math.min(50, Number(body.quantity || 1)));
      const modality: Modality =
        body.modality === "web" || body.modality === "bundle_2x1_virtual" ? body.modality : "virtual";
      const prices = await getPlatformPrices(env.digital);
      const priceInfo = resolvePriceForModality(prices, modality);
      const prefixMap: Record<string, string> = {
        virtual: "VIR",
        web: "WEB",
        bundle_2x1_virtual: "2X1",
      };
      const prefix = prefixMap[modality] || "DC";
      const now = nowIso();
      const created: string[] = [];

      for (let i = 0; i < qty; i++) {
        const code = generateSafeCode(prefix, 8);
        await env.digital
          .prepare(
            `INSERT INTO nips (code, modality, status, days_granted, price_mxn, price_usd, payment_gateway, created_by_email, created_at, notes)
             VALUES (?, ?, 'available', 365, ?, ?, ?, ?, ?, ?)`
          )
          .bind(
            code,
            modality,
            priceInfo.mxn,
            priceInfo.usd,
            sanitizePlainText(body.payment_gateway || "paypal", 30),
            admin.email,
            now,
            sanitizePlainText(body.notes || "", 200)
          )
          .run();
        created.push(code);
      }
      return jsonResponse({ ok: true, codes: created });
    }

    const nipDeleteMatch = path.match(/^\/api\/admin\/nips\/([^/]+)$/);
    if (nipDeleteMatch && method === "DELETE") {
      await env.digital
        .prepare("UPDATE nips SET status = 'revoked' WHERE code = ? AND status = 'available'")
        .bind(nipDeleteMatch[1])
        .run();
      return jsonResponse({ ok: true });
    }

    // 11. PESTAÑA "DIRECTORIO": Monetización global, perfiles internos, alta rápida externos y 4 banners por categoría
    if (path === "/api/admin/directory" && method === "GET") {
      const [cfg, profilesRes, bannersRes] = await Promise.all([
        env.digital.prepare("SELECT modo_monetizacion, actualizado_en FROM directorio_config WHERE id = 1").first(),
        env.digital
          .prepare(
            `SELECT p.id, p.user_id, p.profile_type, p.bundle_group_id, p.slug, p.status, p.public_alias,
                    p.profession_or_category, p.tagline, p.profile_photo_key, p.whatsapp_country_code, p.whatsapp_number,
                    COALESCE(p.categoria, p.directory_category, 'Otro') AS categoria,
                    p.subcategoria, p.especialidad,
                    COALESCE(p.estado_origen, p.state_name, '') AS estado_origen,
                    COALESCE(p.municipio, p.municipality_name, '') AS municipio,
                    COALESCE(p.tipo_perfil, 'interno') AS tipo_perfil,
                    p.url_externa, p.directorio_activo, p.destacado, p.vigencia_directorio, p.reviews_enabled,
                    u.email, u.legal_full_name
             FROM profiles p
             LEFT JOIN users u ON u.id = p.user_id
             WHERE p.profile_type IN ('virtual','web') OR COALESCE(p.tipo_perfil,'interno') = 'externo'
             ORDER BY p.destacado DESC, p.created_at DESC
             LIMIT 400`
          )
          .all(),
        env.digital.prepare("SELECT * FROM directorio_banners ORDER BY id ASC").all(),
      ]);

      return jsonResponse({
        config: cfg || { modo_monetizacion: "gratuito" },
        profiles: profilesRes.results || [],
        banners: bannersRes.results || [],
      });
    }

    if (path === "/api/admin/directory/config" && method === "PUT") {
      const body = (await request.json()) as { modo_monetizacion: string };
      const modo = body.modo_monetizacion === "pago" ? "pago" : "gratuito";
      await env.digital
        .prepare(
          "INSERT INTO directorio_config (id, modo_monetizacion, actualizado_en) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET modo_monetizacion = excluded.modo_monetizacion, actualizado_en = excluded.actualizado_en"
        )
        .bind(modo, nowIso())
        .run();
      return jsonResponse({ ok: true, modo_monetizacion: modo });
    }

    const dirProfMatch = path.match(/^\/api\/admin\/directory\/profiles\/([^/]+)$/);
    if (dirProfMatch && method === "PUT") {
      const profileId = dirProfMatch[1];
      const body = (await request.json()) as Record<string, unknown>;
      const categoria = sanitizePlainText(body.categoria || "Otro", 60) || "Otro";
      const subcategoria = sanitizePlainText(body.subcategoria || "", 40) || null;
      const especialidad = sanitizePlainText(body.especialidad || "", 80) || null;
      const estado = sanitizePlainText(body.estado_origen || "", 80) || null;
      const municipio = sanitizePlainText(body.municipio || "", 80) || null;
      const destacado = body.destacado ? 1 : 0;
      const directorioActivo = body.directorio_activo ? 1 : 0;
      const vigencia = sanitizePlainText(body.vigencia_directorio || "", 20) || null;
      const urlExterna = sanitizePlainText(body.url_externa || "", 400) || null;
      if (urlExterna && !isValidHttpUrl(urlExterna)) {
        return jsonResponse({ error: "URL externa inválida." }, 400);
      }

      await env.digital
        .prepare(
          `UPDATE profiles
           SET categoria = ?, directory_category = ?, subcategoria = ?, especialidad = ?,
               estado_origen = ?, state_name = ?, municipio = ?, municipality_name = ?,
               destacado = ?, directorio_activo = ?, vigencia_directorio = ?,
               url_externa = COALESCE(?, url_externa), updated_at = ?
           WHERE id = ?`
        )
        .bind(
          categoria,
          categoria,
          subcategoria,
          especialidad,
          estado,
          estado,
          municipio,
          municipio,
          destacado,
          directorioActivo,
          vigencia,
          urlExterna,
          nowIso(),
          profileId
        )
        .run();
      return jsonResponse({ ok: true });
    }

    // Alta rápida de cliente externo (multipart/form-data para admitir foto/logo opcional <1 MB en R2)
    if (path === "/api/admin/directory/external" && method === "POST") {
      const formData = await request.formData();
      const nombre = sanitizePlainText(formData.get("nombre_comercial"), 140);
      const categoria = sanitizePlainText(formData.get("categoria") || "Otro", 60);
      const subcategoria = sanitizePlainText(formData.get("subcategoria") || "", 40) || null;
      const especialidad = sanitizePlainText(formData.get("especialidad") || "", 80) || null;
      const estado = sanitizePlainText(formData.get("estado_origen") || "", 80) || null;
      const municipio = sanitizePlainText(formData.get("municipio") || "", 80) || null;
      const descripcion = sanitizePlainText(formData.get("descripcion") || "", 160);
      const urlExterna = sanitizePlainText(formData.get("url_externa") || "", 400);
      const vigencia = sanitizePlainText(formData.get("vigencia_directorio") || "", 20) || addDaysIso(nowIso(), 365).slice(0, 10);
      const destacado = formData.get("destacado") === "true" || formData.get("destacado") === "1" ? 1 : 0;
      const waNumber = normalizeDigits(formData.get("whatsapp_number") || "", 15);
      const waCC = normalizeDigits(formData.get("whatsapp_country_code") || "52", 4) || "52";

      if (!nombre || !urlExterna || !isValidHttpUrl(urlExterna)) {
        return jsonResponse({ error: "Nombre comercial y URL externa válida (https://...) son obligatorios." }, 400);
      }

      let photoKey: string | null = null;
      const file = formData.get("file");
      if (file instanceof File && file.size > 0) {
        if (!ALLOWED_IMAGE_TYPES.has(file.type) || file.size >= MAX_IMAGE_BYTES) {
          return jsonResponse({ error: "La imagen debe ser WebP, JPG o PNG y pesar menos de 1 MB." }, 400);
        }
        const ext = file.type === "image/webp" ? "webp" : file.type === "image/png" ? "png" : "jpg";
        photoKey = `profiles/ext-${Date.now()}-${crypto.randomUUID().slice(0, 6)}.${ext}`;
        await env.card.put(photoKey, file.stream(), {
          httpMetadata: { contentType: file.type, cacheControl: "public, max-age=31536000, immutable" },
        });
      }

      const now = nowIso();
      const pid = crypto.randomUUID();
      const slug = await generateUniqueSlug(env.digital, `ext-${nombre}`);

      await env.digital
        .prepare(
          `INSERT INTO profiles (
             id, user_id, profile_type, slug, theme, status, public_alias, profession_or_category,
             directory_category, categoria, subcategoria, especialidad,
             state_name, estado_origen, municipality_name, municipio,
             tagline, profile_photo_key, whatsapp_country_code, whatsapp_number,
             tipo_perfil, url_externa, directorio_activo, destacado, vigencia_directorio,
             reviews_enabled, created_at, updated_at
           ) VALUES (?, ?, 'virtual', ?, 'corporativo', 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'externo', ?, 1, ?, ?, 1, ?, ?)`
        )
        .bind(
          pid,
          admin.id,
          slug,
          nombre,
          especialidad || subcategoria || categoria,
          categoria,
          categoria,
          subcategoria,
          especialidad,
          estado,
          estado,
          municipio,
          municipio,
          descripcion,
          photoKey,
          waCC,
          waNumber,
          urlExterna,
          destacado,
          vigencia,
          now,
          now
        )
        .run();

      return jsonResponse({ ok: true, id: pid });
    }

    const delExtMatch = path.match(/^\/api\/admin\/directory\/external\/([^/]+)$/);
    if (delExtMatch && method === "DELETE") {
      await env.digital
        .prepare("DELETE FROM profiles WHERE id = ? AND tipo_perfil = 'externo'")
        .bind(delExtMatch[1])
        .run();
      return jsonResponse({ ok: true });
    }

    // Banners independientes de /directorio por categoría (Música, Entretenimiento, Profesionistas y Oficios, Otro)
    const dirBannerMatch = path.match(/^\/api\/admin\/directory\/banners\/([^/]+)$/);
    if (dirBannerMatch && method === "PUT") {
      const cat = decodeURIComponent(dirBannerMatch[1]);
      if (!DIRECTORY_BANNER_CATS.has(cat)) return jsonResponse({ error: "Categoría de banner inválida." }, 400);
      const body = (await request.json()) as {
        enlace_destino?: string;
        vigencia?: string;
        activo?: boolean;
        modo_respaldo?: string;
      };
      const enlace = sanitizePlainText(body.enlace_destino || "", 400);
      if (enlace && !isValidHttpUrl(enlace)) return jsonResponse({ error: "Enlace destino inválido." }, 400);
      const modo = body.modo_respaldo === "oculto" ? "oculto" : "digital_card";

      await env.digital
        .prepare(
          `INSERT INTO directorio_banners (categoria, enlace_destino, vigencia, activo, modo_respaldo)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(categoria) DO UPDATE SET
             enlace_destino = excluded.enlace_destino,
             vigencia = excluded.vigencia,
             activo = excluded.activo,
             modo_respaldo = excluded.modo_respaldo`
        )
        .bind(cat, enlace || null, sanitizePlainText(body.vigencia || "", 20) || null, body.activo ? 1 : 0, modo)
        .run();
      return jsonResponse({ ok: true });
    }

    const dirBannerImgMatch = path.match(/^\/api\/admin\/directory\/banners\/([^/]+)\/image$/);
    if (dirBannerImgMatch && method === "POST") {
      const cat = decodeURIComponent(dirBannerImgMatch[1]);
      if (!DIRECTORY_BANNER_CATS.has(cat)) return jsonResponse({ error: "Categoría de banner inválida." }, 400);
      const formData = await request.formData();
      const file = formData.get("file");
      if (!(file instanceof File) || !ALLOWED_IMAGE_TYPES.has(file.type) || file.size >= MAX_IMAGE_BYTES) {
        return jsonResponse({ error: "Banner inválido o superior a 1 MB (recomendado 800×200 px)." }, 400);
      }
      const ext = file.type === "image/webp" ? "webp" : file.type === "image/png" ? "png" : "jpg";
      const r2Key = `ads/dir-${Date.now()}-${crypto.randomUUID().slice(0, 5)}.${ext}`;
      await env.card.put(r2Key, file.stream(), {
        httpMetadata: { contentType: file.type, cacheControl: "public, max-age=31536000, immutable" },
      });
      const imageUrl = `/media/${encodeURIComponent(r2Key)}`;
      await env.digital
        .prepare("UPDATE directorio_banners SET imagen_url = ? WHERE categoria = ?")
        .bind(imageUrl, cat)
        .run();
      return jsonResponse({ ok: true, imagen_url: imageUrl });
    }

    // 12. Enlaces dinámicos de cobro
    if (path === "/api/admin/payments/link" && method === "POST") {
      const body = (await request.json()) as {
        gateway?: "paypal" | "mercadopago" | "stripe";
        modality: Modality;
        customer_email: string;
        currency?: "USD" | "MXN";
      };
      if (!body.customer_email || !body.customer_email.includes("@")) {
        return jsonResponse({ error: "Correo electrónico del cliente requerido." }, 400);
      }
      const res = await createDynamicPaymentLink(env, {
        gateway: body.gateway || "paypal",
        modality: body.modality,
        customerEmail: body.customer_email,
        currency: body.currency,
        createdBy: admin.email,
      });
      return jsonResponse({ ok: true, ...res });
    }

    if (path === "/api/admin/payments/links" && method === "GET") {
      const rows = await env.digital.prepare("SELECT * FROM payment_links ORDER BY created_at DESC LIMIT 100").all();
      return jsonResponse({ items: rows.results || [] });
    }

    // 13. PESTAÑA ANUNCIOS (4 espacios 800×200 px)
    if (path === "/api/admin/ads" && method === "GET") {
      const slots = await env.digital.prepare("SELECT * FROM ad_slots ORDER BY slot_id ASC").all();
      const requests = await env.digital.prepare("SELECT * FROM ad_requests ORDER BY created_at DESC LIMIT 100").all();
      return jsonResponse({ slots: slots.results || [], requests: requests.results || [] });
    }

    const adSlotMatch = path.match(/^\/api\/admin\/ads\/([^/]+)$/);
    if (adSlotMatch && method === "PUT") {
      const slotId = adSlotMatch[1];
      const body = (await request.json()) as {
        advertiser_name?: string;
        advertiser_email?: string;
        target_url?: string;
        package_months?: number;
        start_month_year?: string;
        end_month_year?: string;
        active?: boolean;
      };
      const months = [1, 3, 6, 12].includes(Number(body.package_months)) ? Number(body.package_months) : 1;
      const targetUrl = sanitizePlainText(body.target_url || "", 400);
      if (targetUrl && !isValidHttpUrl(targetUrl)) {
        return jsonResponse({ error: "URL destino de anuncio inválida." }, 400);
      }
      const expiresAt = addDaysIso(nowIso(), months * 30);
      await env.digital
        .prepare(
          `UPDATE ad_slots
           SET advertiser_name = ?, advertiser_email = ?, target_url = ?, package_months = ?,
               start_month_year = ?, end_month_year = ?, expires_at = ?, active = ?, updated_at = ?
           WHERE slot_id = ?`
        )
        .bind(
          sanitizePlainText(body.advertiser_name || "", 120),
          sanitizePlainText(body.advertiser_email || "", 150),
          targetUrl,
          months,
          sanitizePlainText(body.start_month_year || "", 30),
          sanitizePlainText(body.end_month_year || "", 30),
          expiresAt,
          body.active ? 1 : 0,
          nowIso(),
          slotId
        )
        .run();
      return jsonResponse({ ok: true });
    }

    const adImgMatch = path.match(/^\/api\/admin\/ads\/([^/]+)\/image$/);
    if (adImgMatch && method === "POST") {
      const slotId = adImgMatch[1];
      const formData = await request.formData();
      const file = formData.get("file");
      if (!(file instanceof File) || !ALLOWED_IMAGE_TYPES.has(file.type) || file.size >= MAX_IMAGE_BYTES) {
        return jsonResponse({ error: "Imagen inválida o mayor a 1 MB (formato recomendado 800×200 px)." }, 400);
      }
      const ext = file.type === "image/webp" ? "webp" : file.type === "image/png" ? "png" : "jpg";
      const r2Key = `ads/${slotId}-${Date.now()}.${ext}`;
      await env.card.put(r2Key, file.stream(), {
        httpMetadata: { contentType: file.type, cacheControl: "public, max-age=31536000, immutable" },
      });
      await env.digital
        .prepare("UPDATE ad_slots SET image_r2_key = ?, updated_at = ? WHERE slot_id = ?")
        .bind(r2Key, nowIso(), slotId)
        .run();
      return jsonResponse({ ok: true, key: r2Key });
    }

    const adReqMatch = path.match(/^\/api\/admin\/ads\/requests\/([^/]+)\/decision$/);
    if (adReqMatch && method === "POST") {
      const reqId = adReqMatch[1];
      const body = (await request.json()) as { decision: "approved" | "rejected" };
      const adReq = await env.digital.prepare("SELECT * FROM ad_requests WHERE id = ?").bind(reqId).first<Record<string, unknown>>();
      if (!adReq) return jsonResponse({ error: "Solicitud no encontrada." }, 404);

      await env.digital.prepare("UPDATE ad_requests SET status = ? WHERE id = ?").bind(body.decision, reqId).run();
      if (body.decision === "approved") {
        const months = Number(adReq.package_months || 1);
        await env.digital
          .prepare(
            `UPDATE ad_slots
             SET advertiser_email = ?, target_url = ?, image_r2_key = COALESCE(?, image_r2_key),
                 package_months = ?, start_month_year = ?, expires_at = ?, active = 1, updated_at = ?
             WHERE slot_id = ?`
          )
          .bind(
            adReq.email,
            adReq.target_url,
            adReq.banner_r2_key || null,
            months,
            adReq.start_month_year,
            addDaysIso(nowIso(), months * 30),
            nowIso(),
            adReq.slot_id
          )
          .run();
      }
      return jsonResponse({ ok: true });
    }

    // 14. Gobernanza: Denuncias, 3 Strikes, Lista Negra y Cron
    if (path === "/api/admin/complaints" && method === "GET") {
      const rows = await env.digital
        .prepare(
          `SELECT c.*, p.slug, p.public_alias, p.user_id, u.email AS owner_email, u.strikes_count, u.status AS user_status
           FROM complaints c
           JOIN profiles p ON p.id = c.profile_id
           JOIN users u ON u.id = p.user_id
           ORDER BY c.created_at DESC LIMIT 200`
        )
        .all();
      return jsonResponse({ items: rows.results || [] });
    }

    const complaintMatch = path.match(/^\/api\/admin\/complaints\/([^/]+)\/resolve$/);
    if (complaintMatch && method === "POST") {
      const cid = complaintMatch[1];
      const body = (await request.json()) as { status: "reviewed" | "dismissed" | "strike_applied"; admin_notes?: string };
      const comp = await env.digital
        .prepare("SELECT c.*, p.user_id FROM complaints c JOIN profiles p ON p.id = c.profile_id WHERE c.id = ?")
        .bind(cid)
        .first<{ user_id: string; profile_id: string }>();
      if (!comp) return jsonResponse({ error: "Denuncia no encontrada." }, 404);

      const now = nowIso();
      await env.digital
        .prepare("UPDATE complaints SET status = ?, admin_notes = ?, resolved_at = ? WHERE id = ?")
        .bind(body.status, sanitizePlainText(body.admin_notes || "", 500), now, cid)
        .run();

      if (body.status === "strike_applied") {
        const userRow = await env.digital
          .prepare("SELECT strikes_count, strikes_notes FROM users WHERE id = ?")
          .bind(comp.user_id)
          .first<{ strikes_count: number; strikes_notes: string }>();
        const nextStrikes = Math.min(3, (userRow?.strikes_count || 0) + 1);
        const notesArr = safeJsonParse<Array<{ at: string; note: string }>>(userRow?.strikes_notes, []);
        notesArr.push({ at: now, note: sanitizePlainText(body.admin_notes || "Strike validado por denuncia", 240) });
        await env.digital
          .prepare("UPDATE users SET strikes_count = ?, strikes_notes = ?, updated_at = ? WHERE id = ?")
          .bind(nextStrikes, JSON.stringify(notesArr), now, comp.user_id)
          .run();
      }
      return jsonResponse({ ok: true });
    }

    const strikeMatch = path.match(/^\/api\/admin\/users\/([^/]+)\/strike$/);
    if (strikeMatch && method === "POST") {
      const uid = strikeMatch[1];
      const body = (await request.json()) as { delta?: number; suspend?: boolean; reason?: string };
      const u = await env.digital
        .prepare("SELECT strikes_count, strikes_notes FROM users WHERE id = ?")
        .bind(uid)
        .first<{ strikes_count: number; strikes_notes: string }>();
      if (!u) return jsonResponse({ error: "Usuario no encontrado." }, 404);
      const now = nowIso();
      const next = Math.max(0, Math.min(3, (u.strikes_count || 0) + Number(body.delta || 0)));
      const notes = safeJsonParse<Array<{ at: string; note: string }>>(u.strikes_notes, []);
      if (body.reason) notes.push({ at: now, note: sanitizePlainText(body.reason, 240) });

      await env.digital
        .prepare("UPDATE users SET strikes_count = ?, strikes_notes = ?, status = ?, suspended_reason = ?, updated_at = ? WHERE id = ?")
        .bind(
          next,
          JSON.stringify(notes),
          body.suspend ? "suspended" : "active",
          body.suspend ? sanitizePlainText(body.reason || "Suspendido por Administrador Maestro", 240) : null,
          now,
          uid
        )
        .run();

      if (body.suspend !== undefined) {
        await env.digital
          .prepare("UPDATE profiles SET status = ?, updated_at = ? WHERE user_id = ?")
          .bind(body.suspend ? "suspended" : "active", now, uid)
          .run();
      }
      return jsonResponse({ ok: true, strikes_count: next });
    }

    if (path === "/api/admin/profanity" && method === "GET") {
      const rows = await env.digital.prepare("SELECT word, category, created_at FROM profanity_words ORDER BY word ASC").all();
      return jsonResponse({ items: rows.results || [] });
    }

    if (path === "/api/admin/profanity" && method === "POST") {
      const body = (await request.json()) as { word: string; category?: string };
      const w = sanitizePlainText(body.word, 60).toLowerCase();
      if (!w) return jsonResponse({ error: "Palabra requerida." }, 400);
      await env.digital
        .prepare("INSERT OR IGNORE INTO profanity_words (word, category, created_at) VALUES (?, ?, ?)")
        .bind(w, sanitizePlainText(body.category || "profanity", 40), nowIso())
        .run();
      return jsonResponse({ ok: true });
    }

    const profDeleteMatch = path.match(/^\/api\/admin\/profanity\/([^/]+)$/);
    if (profDeleteMatch && method === "DELETE") {
      await env.digital.prepare("DELETE FROM profanity_words WHERE word = ?").bind(decodeURIComponent(profDeleteMatch[1])).run();
      return jsonResponse({ ok: true });
    }

    if (path === "/api/admin/cron/run" && method === "POST") {
      const res = await runDailyMaintenanceCron(env);
      return jsonResponse({ ok: true, ...res });
    }

    if (path === "/api/admin/cron/logs" && method === "GET") {
      const rows = await env.digital.prepare("SELECT * FROM cron_logs ORDER BY run_at DESC LIMIT 30").all();
      return jsonResponse({ items: rows.results || [] });
    }

    // 15. Generador QR SVG de alta resolución
    if (path === "/api/admin/qr" && method === "GET") {
      const targetUrl = url.searchParams.get("url") || "";
      if (!isValidHttpUrl(targetUrl)) return jsonResponse({ error: "URL inválida para código QR." }, 400);
      const svg = generateQrSvg(targetUrl, 600);
      return applySecurityHeaders(
        new Response(svg, {
          status: 200,
          headers: {
            "Content-Type": "image/svg+xml; charset=utf-8",
            "Cache-Control": "public, max-age=86400",
          },
        })
      );
    }

    return jsonResponse({ error: "Ruta administrativa no encontrada." }, 404);
  } catch (err) {
    logStructured("error", "Admin API error", {
      path,
      error: err instanceof Error ? err.message : String(err),
    });
    return jsonResponse({ error: err instanceof Error ? err.message : "Error interno del servidor." }, 500);
  }
}
