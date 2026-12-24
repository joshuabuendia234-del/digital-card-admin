import type { Modality, PaymentGatewayConfig, PlatformPrices } from "../types";
import { nowIso, safeJsonParse } from "./utils";

export const DEFAULT_PRICES: PlatformPrices = {
  virtual_mxn: 70,
  virtual_usd: 5,
  web_mxn: 150,
  web_usd: 10,
  bundle_2x1_mxn: 100,
  bundle_2x1_usd: 7,
  promo_2x1_exclusive: true,
  promo_2x1_active: true,
  promo_2x1_valid_until: "2029-12-31",
  promo_5d_discount_20_enabled: true,
};

// Ocultas por defecto en portada y flujo de cliente hasta que el administrador las configure y active explícitamente
export const DEFAULT_GATEWAYS: PaymentGatewayConfig = {
  paypal_active: false,
  paypal_me_handle: "",
  paypal_business_email: "",
  paypal_currency_note:
    "Los pagos internacionales se procesan en USD a través de PayPal. La conversión desde tu moneda local es aplicada automáticamente por PayPal o tu banco emisor.",
  mercadopago_enabled: false,
  mercadopago_link: "",
  mercadopago_status: "future_ready",
  stripe_enabled: false,
  stripe_link: "",
  stripe_status: "future_ready",
};

export async function getPlatformPrices(db: D1Database): Promise<PlatformPrices> {
  const row = await db
    .prepare("SELECT value FROM platform_settings WHERE key = 'prices_json'")
    .first<{ value: string }>();
  return { ...DEFAULT_PRICES, ...safeJsonParse<Partial<PlatformPrices>>(row?.value, {}) };
}

export async function getGatewayConfig(db: D1Database): Promise<PaymentGatewayConfig> {
  const row = await db
    .prepare("SELECT value FROM platform_settings WHERE key = 'payment_gateways_json'")
    .first<{ value: string }>();
  return { ...DEFAULT_GATEWAYS, ...safeJsonParse<Partial<PaymentGatewayConfig>>(row?.value, {}) };
}

export function resolvePriceForModality(
  prices: PlatformPrices,
  modality: Modality
): { mxn: number; usd: number; label: string } {
  switch (modality) {
    case "virtual":
      return { mxn: prices.virtual_mxn, usd: prices.virtual_usd, label: "Tarjeta Virtual (365 días)" };
    case "web":
      return { mxn: prices.web_mxn, usd: prices.web_usd, label: "Página Web / Mini Sitio Web (365 días)" };
    case "bundle_2x1_virtual":
      return {
        mxn: prices.bundle_2x1_mxn,
        usd: prices.bundle_2x1_usd,
        label: "Paquete Integral 2x1 (Página Web 365 días + Tarjeta Virtual 395 días)",
      };
    default:
      return { mxn: 0, usd: 0, label: "Prueba Gratuita 40 días" };
  }
}

export interface GeneratedPaymentLink {
  id: string;
  gateway: "paypal" | "mercadopago" | "stripe";
  payment_url: string;
  amount_mxn: number;
  amount_usd: number;
  currency: "USD" | "MXN";
  email_sent: boolean;
  email_preview: string;
}

export async function createDynamicPaymentLink(
  env: Env,
  params: {
    gateway: "paypal" | "mercadopago" | "stripe";
    modality: Modality;
    customerEmail: string;
    currency?: "USD" | "MXN";
    createdBy: string;
  }
): Promise<GeneratedPaymentLink> {
  const prices = await getPlatformPrices(env.digital);
  const cfg = await getGatewayConfig(env.digital);
  const priceInfo = resolvePriceForModality(prices, params.modality);
  const currency = params.currency || (params.gateway === "mercadopago" ? "MXN" : "USD");

  if (params.gateway === "paypal" && (!cfg.paypal_active || !cfg.paypal_me_handle)) {
    throw new Error("PayPal no está configurado o activo en el Panel Maestro.");
  }
  if (params.gateway === "mercadopago" && (!cfg.mercadopago_enabled || !cfg.mercadopago_link)) {
    throw new Error("Mercado Pago no está configurado o activo en el Panel Maestro.");
  }
  if (params.gateway === "stripe" && (!cfg.stripe_enabled || !cfg.stripe_link)) {
    throw new Error("Stripe no está configurado o activo en el Panel Maestro.");
  }

  const amountStr = currency === "USD" ? priceInfo.usd.toFixed(2) : String(priceInfo.mxn);
  const handle = (cfg.paypal_me_handle || "").replace(/[^a-zA-Z0-9._-]/g, "");
  const paymentUrl =
    params.gateway === "paypal"
      ? `https://www.paypal.com/paypalme/${handle}/${amountStr}${currency}`
      : params.gateway === "mercadopago"
      ? cfg.mercadopago_link
      : cfg.stripe_link;

  const id = crypto.randomUUID();
  const now = nowIso();

  await env.digital
    .prepare(
      `INSERT INTO payment_links (id, gateway, modality, customer_email, amount_mxn, amount_usd, currency, payment_url, status, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'sent', ?, ?)`
    )
    .bind(
      id,
      params.gateway,
      params.modality,
      params.customerEmail.trim().toLowerCase(),
      priceInfo.mxn,
      priceInfo.usd,
      currency,
      paymentUrl,
      params.createdBy,
      now
    )
    .run();

  const emailPreview = `Hola, aquí tienes tu enlace oficial de pago (${params.gateway.toUpperCase()}) de DIGITAL CARD para ${priceInfo.label}: ${paymentUrl} — Monto: ${amountStr} ${currency}.`;

  let emailSent = false;
  if (env.RESEND_API_KEY) {
    try {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.RESEND_API_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: "DIGITAL CARD <pagos@waltermediastudio.com>",
          to: [params.customerEmail.trim().toLowerCase()],
          subject: `Enlace de pago DIGITAL CARD — ${priceInfo.label}`,
          text: emailPreview,
        }),
      });
      emailSent = res.ok;
    } catch {
      emailSent = false;
    }
  }

  return {
    id,
    gateway: params.gateway,
    payment_url: paymentUrl,
    amount_mxn: priceInfo.mxn,
    amount_usd: priceInfo.usd,
    currency,
    email_sent: emailSent,
    email_preview: emailPreview,
  };
}
