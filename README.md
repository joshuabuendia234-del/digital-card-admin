# DIGITAL CARD — Panel Maestro (`digital-card-admin`)

Repositorio independiente del **Panel Maestro de Administración** de DIGITAL CARD sobre Cloudflare Workers, Cloudflare D1 (`env.digital`) y Cloudflare R2 (`env.card`).

## Funcionalidades Incluidas
- **Acceso Maestro Blindado (Google OAuth 2.0)**: El primer correo de Google que inicia sesión queda registrado en D1 como el único Administrador Maestro autorizado. Cookie SSO compartida en `.waltermediastudio.com` para acceso directo a **Mis Campañas** (`https://red.waltermediastudio.com`).
- **Controles Globales Permanentes**:
  1. Logotipo oficial DIGITAL CARD + Banner de respaldo en R2 (con compresión Canvas `< 1 MB` y confirmación modal de borrado).
  2. Botón **Conexión Cloudflare (D1 / R2)** con autoinicialización idempotente sin sobrescribir datos.
  3. Redes sociales y WhatsApp oficial globales.
  4. **Marcador Global de Visitas e Interacciones** + Acceso SSO a Campañas.
  5. **Generador Administrativo**: Tarjetas propias ilimitadas sin NIP y Cortesías fijas de 30 días con QR SVG descargable.
- **6 Pestañas Operativas**:
  1. **Tarjetas Virtuales**
  2. **Tarjeta NFC** (botones de copia rápida directa sin QR `NFC (Página web)` y `NFC (Tarjeta de presentación virtual)`, informe individual de métricas NFC vs enlace/QR, tarifas MXN/USD y NIPs)
  3. **Llavero** (generador de enlaces `/llavero/{token}?origen=nfc`, control contable de cobros en efectivo, NIPs de renovación y métricas NFC)
  4. **Páginas Web**
  5. **2x1 / Paquete Integral** (control de vigencia post-2028 e interruptor de exclusividad, Web 365d + Tarjeta 395d)
  6. **Anuncios** (4 espacios 800×200 px, paquetes 1/3/6/12 meses, aprobación de solicitudes)
- **Gobernanza y Cron Diario (`0 3 * * *`)**: Denuncias, 3 strikes manuales, lista negra léxica sin IA, respaldos soft-delete, pasarelas (PayPal activo + Mercado Pago y Stripe preparados modularmente), auto-pausa de vencidos, purga LFPDPPP a 120 días, limpieza de R2 huérfano y respaldo JSON de D1 en R2.

## Despliegue desde GitHub / Cloudflare
```bash
npm install
npx wrangler d1 execute digital --remote --file=./migrations/0001_unified_schema.sql
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler secret put SESSION_SECRET
npm run deploy
```
