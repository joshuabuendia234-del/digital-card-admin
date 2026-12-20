import { handleAdminApi } from "./api/admin";
import { runDailyMaintenanceCron } from "./cron";
import {
  getAuthenticatedAdmin,
  getGoogleOAuthStartUrl,
  handleGoogleOAuthCallback,
  logoutAdmin,
} from "./lib/auth";
import { applySecurityHeaders, jsonResponse } from "./lib/security";
import { logStructured } from "./lib/utils";

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    void ctx;
    const url = new URL(request.url);
    const path = url.pathname;

    try {
      // Autenticación Google OAuth 2.0 exclusiva del Panel Maestro
      if (path === "/auth/google/start" && request.method === "GET") {
        const { url: authUrl, stateCookie } = getGoogleOAuthStartUrl(request, env);
        const headers = new Headers();
        headers.set("Location", authUrl);
        headers.append("Set-Cookie", stateCookie);
        return new Response(null, { status: 302, headers });
      }

      if (path === "/auth/google/callback" && request.method === "GET") {
        return handleGoogleOAuthCallback(request, env);
      }

      if (path === "/auth/logout") {
        return logoutAdmin(request, env);
      }

      // Estado de sesión del Panel Maestro
      if (path === "/api/admin/me" && request.method === "GET") {
        const admin = await getAuthenticatedAdmin(request, env);
        const logoRow = await env.digital
          .prepare("SELECT value FROM platform_settings WHERE key = 'official_logo_key'")
          .first<{ value: string }>()
          .catch(() => null);
        return jsonResponse({
          authenticated: Boolean(admin),
          admin,
          official_logo_key: logoRow?.value || "",
        });
      }

      // Entrega de archivos multimedia R2 (env.card) para vista previa en el Panel Maestro
      if (path.startsWith("/media/")) {
        const key = decodeURIComponent(path.slice("/media/".length));
        if (!key || key.includes("..")) {
          return applySecurityHeaders(new Response("Not Found", { status: 404 }));
        }
        // Los respaldos de D1 solo pueden descargarse por el administrador autenticado
        if (key.startsWith("backups/")) {
          const admin = await getAuthenticatedAdmin(request, env);
          if (!admin) return jsonResponse({ error: "No autorizado." }, 401);
        }
        const obj = await env.card.get(key);
        if (!obj) return applySecurityHeaders(new Response("Not Found", { status: 404 }));
        const headers = new Headers();
        obj.writeHttpMetadata(headers);
        headers.set("ETag", obj.httpEtag);
        headers.set("Cache-Control", key.startsWith("backups/") ? "no-store" : "public, max-age=31536000, immutable");
        return applySecurityHeaders(new Response(obj.body, { status: 200, headers }));
      }

      // API protegida del Panel Maestro
      if (path.startsWith("/api/admin/")) {
        const admin = await getAuthenticatedAdmin(request, env);
        if (!admin) {
          return jsonResponse({ error: "Sesión de Administrador Maestro requerida." }, 401);
        }
        return handleAdminApi(request, env, admin, url);
      }

      // Archivos estáticos del Panel Maestro
      const assetRes = await env.ASSETS.fetch(request);
      return applySecurityHeaders(assetRes);
    } catch (err) {
      logStructured("error", "Unhandled fetch error in admin worker", {
        path,
        error: err instanceof Error ? err.message : String(err),
      });
      return jsonResponse({ error: "Error perimetral en Panel Maestro." }, 500);
    }
  },

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    void controller;
    ctx.waitUntil(runDailyMaintenanceCron(env));
  },
} satisfies ExportedHandler<Env>;
