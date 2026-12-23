import { logStructured, nowIso } from "./lib/utils";

/**
 * Cron Trigger diario en Cloudflare (`0 3 * * *`):
 * 1. Pasa a estado 'paused' los perfiles cuyo vencimiento expiró (conservando datos, R2, QR y enlace).
 * 2. Purga registros bloqueados que hayan cumplido 120 días (LFPDPPP).
 * 3. Limpia archivos huérfanos en Cloudflare R2 (env.card) sin tocar respaldos soft-delete ni branding/ads.
 * 4. Genera un respaldo JSON completo de D1 (env.digital) dentro de R2 (`backups/d1-YYYY-MM-DD.json`).
 */
export async function runDailyMaintenanceCron(env: Env): Promise<{
  paused_profiles: number;
  purged_blocks_120d: number;
  deleted_r2_orphans: number;
  backup_r2_key: string;
}> {
  const now = nowIso();
  const todayDate = now.slice(0, 10);

  // 1. Auto-pausa perfiles internos vencidos
  const pauseProfilesRes = await env.digital
    .prepare(
      `UPDATE profiles
       SET status = 'paused', updated_at = ?
       WHERE status = 'active' AND COALESCE(tipo_perfil,'interno') = 'interno' AND expires_at IS NOT NULL AND expires_at < ?`
    )
    .bind(now, now)
    .run();

  // Desactivar anuncios vencidos (ad_slots y directorio_banners)
  await env.digital
    .prepare(`UPDATE ad_slots SET active = 0, updated_at = ? WHERE active = 1 AND expires_at IS NOT NULL AND expires_at < ?`)
    .bind(now, now)
    .run();
  await env.digital
    .prepare(`UPDATE directorio_banners SET activo = 0 WHERE activo = 1 AND vigencia IS NOT NULL AND vigencia < ?`)
    .bind(todayDate)
    .run();

  const pausedProfiles = pauseProfilesRes.meta?.changes || 0;

  // 2. Purgar sesiones vencidas y bloqueos SHA-256 de 120 días (LFPDPPP)
  await env.digital.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now).run();
  const purgeBlocksRes = await env.digital
    .prepare("DELETE FROM deleted_blocks_120d WHERE blocked_until < ?")
    .bind(now)
    .run();
  const purgedBlocks = purgeBlocksRes.meta?.changes || 0;

  // 3. Recolectar todas las claves R2 activas (incluyendo respaldos soft-delete protegidos)
  const activeR2Keys = new Set<string>();

  const profileKeys = await env.digital
    .prepare("SELECT profile_photo_key, logo_key, hero_image_key FROM profiles")
    .all<{ profile_photo_key: string | null; logo_key: string | null; hero_image_key: string | null }>();
  for (const row of profileKeys.results || []) {
    if (row.profile_photo_key) activeR2Keys.add(row.profile_photo_key);
    if (row.logo_key) activeR2Keys.add(row.logo_key);
    if (row.hero_image_key) activeR2Keys.add(row.hero_image_key);
  }

  const mediaKeys = await env.digital
    .prepare("SELECT r2_key FROM profile_media WHERE r2_key IS NOT NULL")
    .all<{ r2_key: string }>();
  for (const row of mediaKeys.results || []) {
    if (row.r2_key) activeR2Keys.add(row.r2_key);
  }

  const backupKeysRows = await env.digital
    .prepare("SELECT r2_keys_json FROM soft_delete_backups")
    .all<{ r2_keys_json: string }>();
  for (const row of backupKeysRows.results || []) {
    try {
      const parsed = JSON.parse(row.r2_keys_json) as string[];
      for (const k of parsed) activeR2Keys.add(k);
    } catch {
      // ignore
    }
  }

  const settingsKeys = await env.digital
    .prepare("SELECT value FROM platform_settings WHERE key IN ('official_logo_key', 'fallback_banner_key')")
    .all<{ value: string }>();
  for (const row of settingsKeys.results || []) {
    if (row.value) activeR2Keys.add(row.value);
  }

  const adKeys = await env.digital
    .prepare("SELECT image_r2_key FROM ad_slots WHERE image_r2_key IS NOT NULL")
    .all<{ image_r2_key: string }>();
  for (const row of adKeys.results || []) {
    if (row.image_r2_key) activeR2Keys.add(row.image_r2_key);
  }

  const dirBannerKeys = await env.digital
    .prepare("SELECT imagen_url FROM directorio_banners WHERE imagen_url IS NOT NULL")
    .all<{ imagen_url: string }>();
  for (const row of dirBannerKeys.results || []) {
    if (row.imagen_url && row.imagen_url.startsWith("/media/")) {
      activeR2Keys.add(decodeURIComponent(row.imagen_url.slice("/media/".length)));
    }
  }

  const adReqKeys = await env.digital
    .prepare("SELECT banner_r2_key FROM ad_requests WHERE banner_r2_key IS NOT NULL")
    .all<{ banner_r2_key: string }>();
  for (const row of adReqKeys.results || []) {
    if (row.banner_r2_key) activeR2Keys.add(row.banner_r2_key);
  }

  let deletedOrphans = 0;
  const cutoffMs = Date.now() - 48 * 60 * 60 * 1000;
  let cursor: string | undefined;
  do {
    const listed = await env.card.list({ prefix: "profiles/", cursor, limit: 200 });
    for (const obj of listed.objects) {
      if (obj.key.endsWith("/.keep")) continue;
      if (!activeR2Keys.has(obj.key) && obj.uploaded.getTime() < cutoffMs) {
        await env.card.delete(obj.key);
        deletedOrphans++;
      }
    }
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);

  // 4. Respaldo lógico de D1 en Cloudflare R2
  const tablesToBackup = [
    "platform_settings",
    "directorio_config",
    "directorio_banners",
    "users",
    "profiles",
    "profile_media",
    "nips",
    "reviews",
    "complaints",
    "ad_slots",
    "soft_delete_backups",
  ];
  const snapshot: Record<string, unknown[]> = {};
  for (const tbl of tablesToBackup) {
    const res = await env.digital.prepare(`SELECT * FROM ${tbl}`).all();
    snapshot[tbl] = res.results || [];
  }

  const backupKey = `backups/d1-backup-${todayDate}.json`;
  await env.card.put(backupKey, JSON.stringify({ generated_at: now, tables: snapshot }), {
    httpMetadata: { contentType: "application/json; charset=utf-8" },
  });

  await env.digital
    .prepare(
      `INSERT INTO cron_logs (id, run_at, purged_blocks_120d, paused_profiles, deleted_r2_orphans, backup_r2_key, summary_json)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      crypto.randomUUID(),
      now,
      purgedBlocks,
      pausedProfiles,
      deletedOrphans,
      backupKey,
      JSON.stringify({ pausedProfiles, purgedBlocks, deletedOrphans, backupKey })
    )
    .run();

  logStructured("info", "Daily maintenance cron finished", {
    pausedProfiles,
    purgedBlocks,
    deletedOrphans,
    backupKey,
  });

  return {
    paused_profiles: pausedProfiles,
    purged_blocks_120d: purgedBlocks,
    deleted_r2_orphans: deletedOrphans,
    backup_r2_key: backupKey,
  };
}
