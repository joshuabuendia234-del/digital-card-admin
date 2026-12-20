import type { SessionUser } from "../types";
import { base64UrlDecode, base64UrlEncode, hmacSign, hmacVerify, randomToken, sha256Hex } from "./security";
import { addDaysIso, logStructured, nowIso } from "./utils";

const SESSION_COOKIE_NAME = "dc_sso_session";
const OAUTH_STATE_COOKIE = "dc_admin_oauth_state";
const SESSION_TTL_DAYS = 14;

export function parseCookies(request: Request): Record<string, string> {
  const header = request.headers.get("Cookie") || "";
  const result: Record<string, string> = {};
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) result[key] = decodeURIComponent(val);
  }
  return result;
}

function buildCookieString(name: string, value: string, requestUrl: URL, env: Env, maxAgeSeconds: number): string {
  const isHttps = requestUrl.protocol === "https:";
  const host = requestUrl.hostname;
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (isHttps) parts.push("Secure");
  // Cookie SSO compartida en .waltermediastudio.com para unificar Panel Admin, Panel Cliente y red.waltermediastudio.com
  if (env.SSO_COOKIE_DOMAIN && host.endsWith(env.SSO_COOKIE_DOMAIN.replace(/^\./, ""))) {
    parts.push(`Domain=${env.SSO_COOKIE_DOMAIN}`);
  }
  return parts.join("; ");
}

export function getGoogleOAuthStartUrl(request: Request, env: Env): { url: string; stateCookie: string } {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
    throw new Error("Faltan secretos de Cloudflare: GOOGLE_CLIENT_ID y GOOGLE_CLIENT_SECRET.");
  }
  const reqUrl = new URL(request.url);
  const state = randomToken(24);
  const redirectUri = `${env.ADMIN_BASE_URL || reqUrl.origin}/auth/google/callback`;

  const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authUrl.searchParams.set("client_id", env.GOOGLE_CLIENT_ID);
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("scope", "openid email profile");
  authUrl.searchParams.set("state", state);
  authUrl.searchParams.set("prompt", "select_account");

  const stateCookie = buildCookieString(OAUTH_STATE_COOKIE, state, reqUrl, env, 600);
  return { url: authUrl.toString(), stateCookie };
}

export async function handleGoogleOAuthCallback(request: Request, env: Env): Promise<Response> {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.SESSION_SECRET) {
    return new Response("Secretos OAuth/SESSION no configurados en Cloudflare.", { status: 500 });
  }
  const reqUrl = new URL(request.url);
  const code = reqUrl.searchParams.get("code");
  const state = reqUrl.searchParams.get("state");
  const cookies = parseCookies(request);

  if (!code || !state || !cookies[OAUTH_STATE_COOKIE] || cookies[OAUTH_STATE_COOKIE] !== state) {
    return new Response("Estado OAuth inválido o expirado. Intenta iniciar sesión nuevamente.", { status: 400 });
  }

  const redirectUri = `${env.ADMIN_BASE_URL || reqUrl.origin}/auth/google/callback`;

  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
    }),
  });

  if (!tokenRes.ok) {
    logStructured("error", "Google token exchange failed", { status: tokenRes.status });
    return new Response("No se pudo autenticar con Google OAuth 2.0.", { status: 401 });
  }

  const tokenData = (await tokenRes.json()) as { access_token?: string };
  if (!tokenData.access_token) {
    return new Response("Respuesta de Google OAuth incompleta.", { status: 401 });
  }

  const userInfoRes = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
    headers: { Authorization: `Bearer ${tokenData.access_token}` },
  });
  if (!userInfoRes.ok) {
    return new Response("No se pudo obtener el perfil de Google.", { status: 401 });
  }

  const profile = (await userInfoRes.json()) as {
    sub?: string;
    email?: string;
    email_verified?: boolean;
    name?: string;
  };

  if (!profile.sub || !profile.email || !profile.email_verified) {
    return new Response("La cuenta de Google debe tener correo verificado.", { status: 403 });
  }

  const normalizedEmail = profile.email.trim().toLowerCase();
  const now = nowIso();

  // Regla de Acceso Maestro: el primer correo de Google que inicie sesión en el Panel Maestro
  // queda registrado en D1 como el ÚNICO administrador autorizado.
  const firstAdminRow = await env.digital
    .prepare("SELECT value FROM platform_settings WHERE key = 'first_admin_email'")
    .first<{ value: string }>();

  let authorizedAdminEmail = firstAdminRow?.value?.trim().toLowerCase() || "";
  if (!authorizedAdminEmail) {
    await env.digital
      .prepare(
        "INSERT INTO platform_settings (key, value, updated_at) VALUES ('first_admin_email', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at"
      )
      .bind(normalizedEmail, now)
      .run();
    authorizedAdminEmail = normalizedEmail;
    logStructured("info", "First master admin registered in D1", { email: normalizedEmail });
  }

  if (normalizedEmail !== authorizedAdminEmail) {
    logStructured("warn", "Unauthorized admin login attempt blocked", { email: normalizedEmail });
    return new Response(
      "Acceso denegado: el Panel Maestro de DIGITAL CARD solo permite el correo de Google del administrador autorizado.",
      { status: 403 }
    );
  }

  // Upsert del administrador en users
  let userRow = await env.digital
    .prepare("SELECT id, email, role, google_sub, legal_full_name FROM users WHERE email = ?")
    .bind(normalizedEmail)
    .first<SessionUser>();

  if (!userRow) {
    const newId = crypto.randomUUID();
    await env.digital
      .prepare(
        `INSERT INTO users (id, google_sub, email, role, legal_full_name, registration_completed, status, created_at, updated_at)
         VALUES (?, ?, ?, 'admin', ?, 1, 'active', ?, ?)`
      )
      .bind(newId, profile.sub, normalizedEmail, profile.name || "Administrador Maestro", now, now)
      .run();
    userRow = {
      id: newId,
      email: normalizedEmail,
      role: "admin",
      google_sub: profile.sub,
      legal_full_name: profile.name || "Administrador Maestro",
    };
  } else {
    await env.digital
      .prepare("UPDATE users SET google_sub = COALESCE(google_sub, ?), role = 'admin', updated_at = ? WHERE id = ?")
      .bind(profile.sub, now, userRow.id)
      .run();
    userRow.role = "admin";
  }

  // Emitir token SSO firmado (JWT compacto HMAC-SHA256) + sesión en D1
  const rawSessionToken = randomToken(32);
  const tokenHash = await sha256Hex(rawSessionToken);
  const expiresAt = addDaysIso(now, SESSION_TTL_DAYS);

  await env.digital
    .prepare("INSERT INTO sessions (token_hash, user_id, email, role, expires_at, created_at) VALUES (?, ?, ?, 'admin', ?, ?)")
    .bind(tokenHash, userRow.id, userRow.email, expiresAt, now)
    .run();

  const payloadB64 = base64UrlEncode(
    new TextEncoder().encode(
      JSON.stringify({
        sid: rawSessionToken,
        uid: userRow.id,
        email: userRow.email,
        role: "admin",
        exp: Math.floor(new Date(expiresAt).getTime() / 1000),
      })
    )
  );
  const sig = await hmacSign(payloadB64, env.SESSION_SECRET);
  const cookieVal = `${payloadB64}.${sig}`;

  const headers = new Headers();
  headers.set("Location", `${env.ADMIN_BASE_URL || reqUrl.origin}/`);
  headers.append("Set-Cookie", buildCookieString(SESSION_COOKIE_NAME, cookieVal, reqUrl, env, SESSION_TTL_DAYS * 86400));
  headers.append("Set-Cookie", buildCookieString(OAUTH_STATE_COOKIE, "", reqUrl, env, 0));
  return new Response(null, { status: 302, headers });
}

export async function getAuthenticatedAdmin(request: Request, env: Env): Promise<SessionUser | null> {
  if (!env.SESSION_SECRET) return null;
  const cookies = parseCookies(request);
  const token = cookies[SESSION_COOKIE_NAME];
  if (!token || !token.includes(".")) return null;

  const [payloadB64, sig] = token.split(".");
  if (!payloadB64 || !sig) return null;

  const valid = await hmacVerify(payloadB64, sig, env.SESSION_SECRET);
  if (!valid) return null;

  const decodedBytes = base64UrlDecode(payloadB64);
  if (!decodedBytes) return null;
  let parsed: { sid: string; uid: string; email: string; role: string; exp: number };
  try {
    parsed = JSON.parse(new TextDecoder().decode(decodedBytes));
  } catch {
    return null;
  }

  if (!parsed.sid || !parsed.exp || parsed.exp * 1000 < Date.now()) return null;

  const tokenHash = await sha256Hex(parsed.sid);
  const session = await env.digital
    .prepare(
      `SELECT u.id, u.email, u.role, u.google_sub, u.legal_full_name
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ? AND u.role = 'admin'`
    )
    .bind(tokenHash, nowIso())
    .first<SessionUser>();

  if (!session) return null;

  const firstAdminRow = await env.digital
    .prepare("SELECT value FROM platform_settings WHERE key = 'first_admin_email'")
    .first<{ value: string }>();

  if (firstAdminRow?.value && firstAdminRow.value.trim().toLowerCase() !== session.email.toLowerCase()) {
    return null;
  }

  return session;
}

export async function logoutAdmin(request: Request, env: Env): Promise<Response> {
  const reqUrl = new URL(request.url);
  const cookies = parseCookies(request);
  const token = cookies[SESSION_COOKIE_NAME];
  if (token && token.includes(".")) {
    const decoded = base64UrlDecode(token.split(".")[0]);
    if (decoded) {
      try {
        const parsed = JSON.parse(new TextDecoder().decode(decoded)) as { sid?: string };
        if (parsed.sid) {
          const hash = await sha256Hex(parsed.sid);
          await env.digital.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(hash).run();
        }
      } catch {
        // ignore malformed cookie
      }
    }
  }
  const headers = new Headers();
  headers.set("Location", `${env.ADMIN_BASE_URL || reqUrl.origin}/`);
  headers.append("Set-Cookie", buildCookieString(SESSION_COOKIE_NAME, "", reqUrl, env, 0));
  return new Response(null, { status: 302, headers });
}
