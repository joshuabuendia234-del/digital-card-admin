import type { Modality, SessionUser } from "../types";
import { initializeCloudflareResources } from "../lib/bootstrap";
import { createDynamicPaymentLink, getGatewayConfig, getPlatformPrices, resolvePriceForModality } from "../lib/payments";
import { generateQrSvg } from "../lib/qr";
import {
  applySecurityHeaders,
  generateSafeCode,
  isValidHttpUrl,
  jsonResponse,
  randomToken,
  sanitizePlainText,
  sha256Hex,
} from "../lib/security";
import { addDaysIso, generateUniqueSlug, logStructured, normalizeDigits, nowIso, safeJsonParse } from "../lib/utils";
import { runDailyMaintenanceCron } from "../cron";

const MAX_IMAGE_BYTES = 1048576; // Estricto < 1 MB
const ALLOWED_IMAGE_TYPES = new Set(["image/webp", "image/jpeg", "image/png"]);

export async function handleAdminApi(
  request: Request,
  env: Env,
  admin: SessionUser,
  url: URL
): Promise<Response> {
  const path = url.pathname;
  const method = request.method;

  try {
    // 1. Resumen global + Marcador Global de Ingresos/Visitas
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

      // Marcador Global: suma acumulada de visitas web + tarjetas + lecturas NFC + llaveros
      const globalMetrics = await env.digital
        .prepare(
          `SELECT
             COALESCE(SUM(CASE WHEN p.profile_type = 'web' THEN m.visits + m.nfc_taps ELSE 0 END), 0) AS total_web_visits,
             COALESCE(SUM(CASE WHEN p.profile_type IN ('virtual','nfc','llavero') THEN m.visits + m.nfc_taps ELSE 0 END), 0) AS total_card_visits,
             COALESCE(SUM(m.nfc_taps), 0) AS total_nfc_taps,
             COALESCE(SUM(m.visits), 0) AS total_link_qr_visits,
             COALESCE(SUM(m.vcard_downloads), 0) AS total_vcards
           FROM profiles p
           LEFT JOIN profile_metrics m ON m.profile_id = p.id`
        )
        .first<Record<string, number>>();

      const counts = await env.digital
        .prepare(
          `SELECT
             (SELECT COUNT(*) FROM profiles WHERE profile_type = 'virtual') AS virtual_count,
             (SELECT COUNT(*) FROM profiles WHERE profile_type = 'nfc') AS nfc_count,
             (SELECT COUNT(*) FROM profiles WHERE profile_type = 'web') AS web_count,
             (SELECT COUNT(DISTINCT bundle_group_id) FROM profiles WHERE bundle_group_id IS NOT NULL) AS bundle_count,
             (SELECT COUNT(*) FROM nfc_keychains) AS keychains_total,
             (SELECT COUNT(*) FROM nfc_keychains WHERE status = 'disponible') AS keychains_available,
             (SELECT COUNT(*) FROM nfc_keychains WHERE status = 'activado') AS keychains_active,
             (SELECT COALESCE(SUM(CASE WHEN payment_status = 'cobrado_efectivo' THEN price_mxn ELSE 0 END), 0) FROM nfc_keychains) AS keychains_cash_mxn,
             (SELECT COUNT(*) FROM complaints WHERE status = 'open') AS open_complaints,
             (SELECT COUNT(*) FROM ad_requests WHERE status = 'pending') AS pending_ad_requests`
        )
        .first<Record<string, number>>();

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
        global_scoreboard: {
          total_combined_visits:
            (globalMetrics?.total_web_visits || 0) + (globalMetrics?.total_card_visits || 0),
          total_web_visits: globalMetrics?.total_web_visits || 0,
          total_card_visits: globalMetrics?.total_card_visits || 0,
          total_nfc_taps: globalMetrics?.total_nfc_taps || 0,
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
      const target = sanitizePlainText(formData.get("target"), 32); // 'official_logo' | 'fallback_banner'
      const file = formData.get("file");
      if (!(file instanceof File)) {
        return jsonResponse({ error: "Archivo de imagen requerido." }, 400);
      }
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
        httpMetadata: {
          contentType: file.type,
          cacheControl: "public, max-age=31536000, immutable",
        },
      });

      await env.digital
        .prepare(
          "INSERT INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at"
        )
        .bind(settingKey, r2Key, nowIso())
        .run();

      if (prev?.value && prev.value !== r2Key) {
        await env.card.delete(prev.value);
      }

      return jsonResponse({ ok: true, key: r2Key });
    }

    if (path === "/api/admin/branding/delete" && method === "DELETE") {
      const target = url.searchParams.get("target") || "official_logo";
      const settingKey = target === "fallback_banner" ? "fallback_banner_key" : "official_logo_key";
      const prev = await env.digital
        .prepare("SELECT value FROM platform_settings WHERE key = ?")
        .bind(settingKey)
        .first<{ value: string }>();
      if (prev?.value) {
        await env.card.delete(prev.value);
      }
      await env.digital
        .prepare(
          "INSERT INTO platform_settings (key, value, updated_at) VALUES (?, '', ?) ON CONFLICT(key) DO UPDATE SET value = '', updated_at = excluded.updated_at"
        )
        .bind(settingKey, nowIso())
        .run();
      return jsonResponse({ ok: true });
    }

    // 4. Configuración global: Redes Sociales, Tarifas MXN/USD, Pasarelas, FAQ/Demos/Legales
    if (path === "/api/admin/settings/socials" && method === "PUT") {
      const body = (await request.json()) as Record<string, string>;
      const clean = {
        facebook: sanitizePlainText(body.facebook, 300),
        tiktok: sanitizePlainText(body.tiktok, 300),
        youtube: sanitizePlainText(body.youtube, 300),
        instagram: sanitizePlainText(body.instagram, 300),
        x: sanitizePlainText(body.x, 300),
        linkedin: sanitizePlainText(body.linkedin, 300),
        whatsapp: normalizeDigits(body.whatsapp, 18),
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
        nfc_mxn: Math.max(0, Number(body.nfc_mxn ?? current.nfc_mxn)),
        nfc_usd: Math.max(0, Number(body.nfc_usd ?? current.nfc_usd)),
        llavero_mxn: Math.max(0, Number(body.llavero_mxn ?? current.llavero_mxn)),
        llavero_usd: Math.max(0, Number(body.llavero_usd ?? current.llavero_usd)),
        web_mxn: Math.max(0, Number(body.web_mxn ?? current.web_mxn)),
        web_usd: Math.max(0, Number(body.web_usd ?? current.web_usd)),
        bundle_2x1_mxn: Math.max(0, Number(body.bundle_2x1_mxn ?? current.bundle_2x1_mxn)),
        bundle_2x1_usd: Math.max(0, Number(body.bundle_2x1_usd ?? current.bundle_2x1_usd)),
        promo_2x1_exclusive: Boolean(body.promo_2x1_exclusive ?? current.promo_2x1_exclusive),
        promo_2x1_active: Boolean(body.promo_2x1_active ?? current.promo_2x1_active),
        promo_2x1_valid_until: sanitizePlainText(body.promo_2x1_valid_until || current.promo_2x1_valid_until, 20),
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
      const updated = {
        paypal_active: Boolean(body.paypal_active ?? current.paypal_active),
        paypal_me_handle: sanitizePlainText(body.paypal_me_handle ?? current.paypal_me_handle, 100),
        paypal_business_email: sanitizePlainText(body.paypal_business_email ?? current.paypal_business_email, 150),
        paypal_currency_note: sanitizePlainText(body.paypal_currency_note ?? current.paypal_currency_note, 600),
        mercadopago_enabled: Boolean(body.mercadopago_enabled ?? current.mercadopago_enabled),
        mercadopago_status: Boolean(body.mercadopago_enabled) ? "active" : "future_ready",
        stripe_enabled: Boolean(body.stripe_enabled ?? current.stripe_enabled),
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

    // 5. Generador Administrativo: (1) Tarjetas propias ilimitadas sin NIP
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
      const modality = body.modality;
      const days = Math.max(1, Math.min(3650, Number(body.custom_days || 365)));

      if (!email || !email.includes("@") || !legalName) {
        return jsonResponse({ error: "Correo Gmail y nombre legal completo son obligatorios." }, 400);
      }

      const now = nowIso();
      const cc = normalizeDigits(body.phone_country_code || "52", 4) || "52";
      const phone = normalizeDigits(body.phone_number || "", 15);

      let user = await env.digital
        .prepare("SELECT id, vencimiento_web, vencimiento_tarjeta, vencimiento_nfc FROM users WHERE email = ?")
        .bind(email)
        .first<{ id: string; vencimiento_web: string | null; vencimiento_tarjeta: string | null; vencimiento_nfc: string | null }>();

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

      const createdProfiles: Array<{ id: string; type: string; slug: string; public_url: string; nfc_url: string }> = [];
      const baseSlugName = alias || legalName;

      const createSingleProfile = async (
        profileType: "virtual" | "nfc" | "web",
        expIso: string,
        bundleGroupId: string | null,
        synced: number
      ) => {
        const pid = crypto.randomUUID();
        const slug = await generateUniqueSlug(env.digital, profileType === "web" ? `${baseSlugName}-web` : baseSlugName);
        await env.digital
          .prepare(
            `INSERT INTO profiles (id, user_id, profile_type, bundle_group_id, slug, theme, status, public_alias, phone_country_code, phone_number, whatsapp_country_code, whatsapp_number, synced_from_web, expires_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 'corporativo', 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .bind(pid, userId, profileType, bundleGroupId, slug, alias || null, cc, phone, cc, phone, synced, expIso, now, now)
          .run();
        await env.digital
          .prepare("INSERT OR IGNORE INTO profile_metrics (profile_id, updated_at) VALUES (?, ?)")
          .bind(pid, now)
          .run();
        createdProfiles.push({
          id: pid,
          type: profileType,
          slug,
          public_url: `${env.PUBLIC_SITE_URL}/${slug}`,
          nfc_url: `${env.PUBLIC_SITE_URL}/${slug}?origen=nfc`,
        });
      };

      if (modality === "bundle_2x1_virtual" || modality === "bundle_2x1_nfc") {
        const bundleId = crypto.randomUUID();
        const cardType = modality === "bundle_2x1_nfc" ? "nfc" : "virtual";
        const expWeb = addDaysIso(user?.vencimiento_web, days);
        // Paquete Integral 2x1: Página Web 365 días + Tarjeta (Virtual o NFC) 395 días (365 + 30 regalo)
        const expCard = addDaysIso(
          cardType === "nfc" ? user?.vencimiento_nfc : user?.vencimiento_tarjeta,
          days + 30
        );
        await createSingleProfile("web", expWeb, bundleId, 0);
        await createSingleProfile(cardType, expCard, bundleId, 1);

        if (cardType === "nfc") {
          await env.digital
            .prepare("UPDATE users SET vencimiento_web = ?, vencimiento_nfc = ?, account_plan = ?, status = 'active', updated_at = ? WHERE id = ?")
            .bind(expWeb, expCard, modality, now, userId)
            .run();
        } else {
          await env.digital
            .prepare("UPDATE users SET vencimiento_web = ?, vencimiento_tarjeta = ?, account_plan = ?, status = 'active', updated_at = ? WHERE id = ?")
            .bind(expWeb, expCard, modality, now, userId)
            .run();
        }
      } else {
        const pType: "virtual" | "nfc" | "web" =
          modality === "web" ? "web" : modality === "nfc" ? "nfc" : "virtual";
        const exp = addDaysIso(
          pType === "web" ? user?.vencimiento_web : pType === "nfc" ? user?.vencimiento_nfc : user?.vencimiento_tarjeta,
          days
        );
        await createSingleProfile(pType, exp, null, 0);
        const col = pType === "web" ? "vencimiento_web" : pType === "nfc" ? "vencimiento_nfc" : "vencimiento_tarjeta";
        await env.digital
          .prepare(`UPDATE users SET ${col} = ?, account_plan = ?, status = 'active', updated_at = ? WHERE id = ?`)
          .bind(exp, modality, now, userId)
          .run();
      }

      logStructured("info", "Admin created own card(s) without NIP", { email, modality, count: createdProfiles.length });
      return jsonResponse({ ok: true, profiles: createdProfiles });
    }

    // 6. Generador Administrativo: (2) Tarjetas gratuitas (Cortesía fija 30 días sin NIP + QR)
    if (path === "/api/admin/generate/courtesy" && method === "POST") {
      const body = (await request.json()) as { label?: string; max_uses?: number | null };
      const code = generateSafeCode("CORT", 8);
      const now = nowIso();
      await env.digital
        .prepare(
          `INSERT INTO courtesy_invites (code, label, days_valid, status, max_uses, uses_count, created_by_email, created_at)
           VALUES (?, ?, 30, 'active', ?, 0, ?, ?)`
        )
        .bind(code, sanitizePlainText(body.label || "Cortesía 30 días 2x1", 120), body.max_uses ?? null, admin.email, now)
        .run();

      const inviteUrl = `${env.CLIENT_PANEL_URL}/cortesia/${code}`;
      return jsonResponse({
        ok: true,
        code,
        days_valid: 30,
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

    // 7. Listado de clientes/perfiles por pestaña + Informe Individual de Métricas
    if (path === "/api/admin/profiles" && method === "GET") {
      const tab = url.searchParams.get("tab") || "all";
      let whereClause = "1 = 1";
      if (tab === "virtual") whereClause = "p.profile_type = 'virtual'";
      else if (tab === "nfc") whereClause = "p.profile_type = 'nfc'";
      else if (tab === "web") whereClause = "p.profile_type = 'web'";
      else if (tab === "bundle_2x1") whereClause = "p.bundle_group_id IS NOT NULL";
      else if (tab === "llavero") whereClause = "p.profile_type = 'llavero'";

      const rows = await env.digital
        .prepare(
          `SELECT
             p.id, p.user_id, p.profile_type, p.bundle_group_id, p.slug, p.keychain_token, p.theme, p.status,
             p.public_alias, p.profession_or_category, p.directory_category, p.state_name, p.municipality_name,
             p.reviews_enabled, p.is_courtesy, p.expires_at, p.created_at, p.updated_at,
             u.email, u.legal_full_name, u.phone_country_code, u.phone_number, u.strikes_count, u.status AS user_status,
             u.vencimiento_web, u.vencimiento_tarjeta, u.vencimiento_nfc, u.vencimiento_llavero,
             COALESCE(m.visits, 0) AS visits_link_qr,
             COALESCE(m.nfc_taps, 0) AS nfc_taps,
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
        const publicUrl =
          row.profile_type === "llavero" && row.keychain_token
            ? `${env.PUBLIC_SITE_URL}/llavero/${row.keychain_token}`
            : `${env.PUBLIC_SITE_URL}/${slug}`;
        const nfcUrl = `${publicUrl}?origen=nfc`;
        return {
          ...row,
          public_url: publicUrl,
          nfc_url: nfcUrl,
          total_visits: Number(row.visits_link_qr || 0) + Number(row.nfc_taps || 0),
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
        .prepare("SELECT p.*, u.email, u.phone_country_code, u.phone_number, u.device_hash FROM profiles p JOIN users u ON u.id = p.user_id WHERE p.id = ?")
        .bind(profileId)
        .first<Record<string, string | null>>();

      if (!profile) return jsonResponse({ error: "Perfil no encontrado." }, 404);
      const now = nowIso();

      if (body.action === "pause") {
        await env.digital.prepare("UPDATE profiles SET status = 'paused', updated_at = ? WHERE id = ?").bind(now, profileId).run();
        if (profile.keychain_token) {
          await env.digital.prepare("UPDATE nfc_keychains SET status = 'en_pausa', updated_at = ? WHERE token = ?").bind(now, profile.keychain_token).run();
        }
      } else if (body.action === "activate") {
        await env.digital.prepare("UPDATE profiles SET status = 'active', updated_at = ? WHERE id = ?").bind(now, profileId).run();
        if (profile.keychain_token) {
          await env.digital.prepare("UPDATE nfc_keychains SET status = 'activado', updated_at = ? WHERE token = ?").bind(now, profile.keychain_token).run();
        }
      } else if (body.action === "suspend") {
        await env.digital.prepare("UPDATE profiles SET status = 'suspended', updated_at = ? WHERE id = ?").bind(now, profileId).run();
        if (profile.keychain_token) {
          await env.digital.prepare("UPDATE nfc_keychains SET status = 'suspendido', updated_at = ? WHERE token = ?").bind(now, profile.keychain_token).run();
        }
      } else if (body.action === "extend") {
        const extraDays = Math.max(1, Math.min(3650, Number(body.days || 365)));
        const newExp = addDaysIso(profile.expires_at, extraDays);
        await env.digital
          .prepare("UPDATE profiles SET status = 'active', expires_at = ?, is_courtesy = 0, updated_at = ? WHERE id = ?")
          .bind(newExp, now, profileId)
          .run();
        if (profile.keychain_token) {
          await env.digital
            .prepare("UPDATE nfc_keychains SET status = 'activado', vencimiento_llavero = ?, updated_at = ? WHERE token = ?")
            .bind(newExp, now, profile.keychain_token)
            .run();
        }
      } else if (body.action === "delete") {
        // Bloqueo SHA-256 irreversible de 120 días conforme a LFPDPPP tras baja definitiva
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

    // 10. Generador manual de NIPs (Virtual, NFC, Web, 2x1, Renovación Llavero)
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
      const prices = await getPlatformPrices(env.digital);
      const priceInfo = resolvePriceForModality(prices, body.modality);
      const prefixMap: Record<string, string> = {
        virtual: "VIR",
        nfc: "NFC",
        web: "WEB",
        bundle_2x1_virtual: "2X1V",
        bundle_2x1_nfc: "2X1N",
        llavero_renewal: "LLAV",
      };
      const prefix = prefixMap[body.modality] || "DC";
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
            body.modality,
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

    // 11. PESTAÑA LLAVERO: Generador de enlaces pregrabados, contabilidad efectivo y controles
    if (path === "/api/admin/keychains" && method === "GET") {
      const rows = await env.digital
        .prepare(
          `SELECT k.*, p.slug, p.public_alias, u.email AS owner_email, u.legal_full_name, u.phone_country_code, u.phone_number,
                  COALESCE(m.nfc_taps, k.nfc_taps) AS total_nfc_taps, COALESCE(m.visits, 0) AS link_visits
           FROM nfc_keychains k
           LEFT JOIN profiles p ON p.id = k.profile_id
           LEFT JOIN users u ON u.id = k.claimed_by_user_id
           LEFT JOIN profile_metrics m ON m.profile_id = k.profile_id
           ORDER BY k.created_at DESC
           LIMIT 300`
        )
        .all<Record<string, unknown>>();

      const items = (rows.results || []).map((k) => ({
        ...k,
        nfc_url: `${env.PUBLIC_SITE_URL}/llavero/${k.token}?origen=nfc`,
      }));

      const accounting = await env.digital
        .prepare(
          `SELECT
             COUNT(*) AS total,
             SUM(CASE WHEN status = 'disponible' THEN 1 ELSE 0 END) AS disponibles,
             SUM(CASE WHEN status = 'activado' THEN 1 ELSE 0 END) AS activados,
             SUM(CASE WHEN payment_status = 'cobrado_efectivo' THEN 1 ELSE 0 END) AS cobrados_efectivo_count,
             COALESCE(SUM(CASE WHEN payment_status = 'cobrado_efectivo' THEN price_mxn ELSE 0 END), 0) AS total_efectivo_mxn,
             COALESCE(SUM(CASE WHEN payment_status = 'cobrado_paypal' THEN price_usd ELSE 0 END), 0) AS total_paypal_usd
           FROM nfc_keychains`
        )
        .first();

      return jsonResponse({ items, accounting });
    }

    if (path === "/api/admin/keychains/generate" && method === "POST") {
      const body = (await request.json()) as { quantity?: number; batch_label?: string };
      const qty = Math.max(1, Math.min(100, Number(body.quantity || 1)));
      const prices = await getPlatformPrices(env.digital);
      const batch = sanitizePlainText(body.batch_label || `Lote-${nowIso().slice(0, 10)}`, 80);
      const now = nowIso();
      const generated: Array<{ token: string; nfc_url: string }> = [];

      for (let i = 0; i < qty; i++) {
        const token = randomToken(12).toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 16);
        await env.digital
          .prepare(
            `INSERT INTO nfc_keychains (token, status, batch_label, price_mxn, price_usd, payment_status, created_by_email, created_at, updated_at)
             VALUES (?, 'disponible', ?, ?, ?, 'pendiente', ?, ?, ?)`
          )
          .bind(token, batch, prices.llavero_mxn, prices.llavero_usd, admin.email, now, now)
          .run();
        generated.push({
          token,
          nfc_url: `${env.PUBLIC_SITE_URL}/llavero/${token}?origen=nfc`,
        });
      }

      return jsonResponse({ ok: true, generated });
    }

    const keychainCashMatch = path.match(/^\/api\/admin\/keychains\/([^/]+)\/cash$/);
    if (keychainCashMatch && method === "POST") {
      const token = keychainCashMatch[1];
      const body = (await request.json()) as { payment_status?: string };
      const pStatus = body.payment_status === "cobrado_paypal" ? "cobrado_paypal" : "cobrado_efectivo";
      const now = nowIso();
      await env.digital
        .prepare(
          `UPDATE nfc_keychains
           SET payment_status = ?, cash_collected_at = ?, cash_collected_by = ?, updated_at = ?
           WHERE token = ?`
        )
        .bind(pStatus, now, admin.email, now, token)
        .run();
      return jsonResponse({ ok: true });
    }

    const keychainActionMatch = path.match(/^\/api\/admin\/keychains\/([^/]+)\/action$/);
    if (keychainActionMatch && method === "POST") {
      const token = keychainActionMatch[1];
      const body = (await request.json()) as { action: string };
      const kc = await env.digital.prepare("SELECT * FROM nfc_keychains WHERE token = ?").bind(token).first<{ profile_id: string | null }>();
      if (!kc) return jsonResponse({ error: "Llavero no encontrado." }, 404);
      const now = nowIso();

      if (body.action === "pause") {
        await env.digital.prepare("UPDATE nfc_keychains SET status = 'en_pausa', updated_at = ? WHERE token = ?").bind(now, token).run();
        if (kc.profile_id) await env.digital.prepare("UPDATE profiles SET status = 'paused', updated_at = ? WHERE id = ?").bind(now, kc.profile_id).run();
      } else if (body.action === "activate") {
        await env.digital.prepare("UPDATE nfc_keychains SET status = 'activado', updated_at = ? WHERE token = ?").bind(now, token).run();
        if (kc.profile_id) await env.digital.prepare("UPDATE profiles SET status = 'active', updated_at = ? WHERE id = ?").bind(now, kc.profile_id).run();
      } else if (body.action === "suspend") {
        await env.digital.prepare("UPDATE nfc_keychains SET status = 'suspendido', updated_at = ? WHERE token = ?").bind(now, token).run();
        if (kc.profile_id) await env.digital.prepare("UPDATE profiles SET status = 'suspended', updated_at = ? WHERE id = ?").bind(now, kc.profile_id).run();
      } else if (body.action === "delete") {
        if (kc.profile_id) await env.digital.prepare("DELETE FROM profiles WHERE id = ?").bind(kc.profile_id).run();
        await env.digital.prepare("DELETE FROM nfc_keychains WHERE token = ?").bind(token).run();
      }
      return jsonResponse({ ok: true });
    }

    // 12. Enlaces dinámicos de cobro (PayPal activo / Mercado Pago y Stripe modulares)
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

    // 13. PESTAÑA ANUNCIOS (4 espacios 800×200 px + paquetes 1, 3, 6 meses y 1 año)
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

    // 14. Gobernanza: Denuncias (sin suspensión automática), 3 Strikes manuales, Lista Negra y Cron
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
      const u = await env.digital.prepare("SELECT strikes_count, strikes_notes FROM users WHERE id = ?").bind(uid).first<{ strikes_count: number; strikes_notes: string }>();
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
      if (!isValidHttpUrl(targetUrl)) {
        return jsonResponse({ error: "URL inválida para código QR." }, 400);
      }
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
