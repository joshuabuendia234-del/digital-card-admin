(() => {
  const { el, clearNode, toast, api, copyText, compressImageCanvas, formatDate } = window.DCUtils;

  let STATE = {
    summary: null,
    activeTab: "virtual",
  };

  function openModal(title, contentNodes) {
    document.getElementById("modal-title").textContent = title;
    const body = document.getElementById("modal-body");
    clearNode(body);
    const list = Array.isArray(contentNodes) ? contentNodes : [contentNodes];
    list.forEach((n) => body.appendChild(n));
    document.getElementById("modal-backdrop").hidden = false;
  }

  function closeModal() {
    document.getElementById("modal-backdrop").hidden = true;
  }

  async function boot() {
    document.getElementById("modal-close").addEventListener("click", closeModal);
    document.getElementById("btn-refresh-all").addEventListener("click", () => loadSummary(true));
    document.getElementById("btn-open-generator").addEventListener("click", openGeneratorModal);

    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        STATE.activeTab = btn.dataset.tab;
        renderActiveTab();
      });
    });

    const me = await api("/api/admin/me");
    applyBrandLogos(me.official_logo_key);

    if (!me.authenticated) {
      document.getElementById("login-view").hidden = false;
      document.getElementById("admin-app").hidden = true;
      return;
    }

    document.getElementById("login-view").hidden = true;
    document.getElementById("admin-app").hidden = false;
    bindGlobalControls();
    await loadSummary(false);
  }

  function applyBrandLogos(logoKey) {
    const loginLogo = document.getElementById("login-logo");
    const headerLogo = document.getElementById("header-logo");
    if (logoKey) {
      const src = `/media/${encodeURIComponent(logoKey)}`;
      loginLogo.src = src;
      loginLogo.hidden = false;
      headerLogo.src = src;
      headerLogo.hidden = false;
    } else {
      loginLogo.hidden = true;
      headerLogo.hidden = true;
    }
  }

  function bindGlobalControls() {
    document.getElementById("btn-cf-init").addEventListener("click", async () => {
      try {
        const res = await api("/api/admin/cloudflare/init", { method: "POST" });
        document.getElementById("cf-init-status").textContent =
          `D1 verificado (${res.d1_tables_verified} sentencias) y R2 estructurado (${res.r2_prefixes_verified.length} prefijos).`;
        toast("Conexión Cloudflare (D1 / R2) verificada con éxito.");
        await loadSummary(false);
      } catch (e) {
        toast(e.message);
      }
    });

    document.getElementById("btn-run-cron").addEventListener("click", async () => {
      try {
        const res = await api("/api/admin/cron/run", { method: "POST" });
        toast(`Cron OK — Pausados: ${res.paused_profiles}, Purgas 120d: ${res.purged_blocks_120d}, Respaldo: ${res.backup_r2_key}`);
      } catch (e) {
        toast(e.message);
      }
    });

    document.getElementById("input-official-logo").addEventListener("change", async (ev) => {
      const file = ev.target.files?.[0];
      if (!file) return;
      try {
        const compressed = await compressImageCanvas(file, 1200);
        const fd = new FormData();
        fd.append("target", "official_logo");
        fd.append("file", compressed);
        const res = await api("/api/admin/branding/upload", { method: "POST", formData: fd });
        applyBrandLogos(res.key);
        toast("Logotipo oficial actualizado en Cloudflare R2.");
      } catch (e) {
        toast(e.message);
      }
      ev.target.value = "";
    });

    document.getElementById("btn-delete-official-logo").addEventListener("click", () => {
      openModal("Confirmar eliminación de logotipo", [
        el("p", { text: "¿Estás seguro que desea eliminar el logotipo oficial de DIGITAL CARD en Cloudflare R2?" }),
        el("div", { className: "row-wrap" }, [
          el("button", {
            className: "btn btn-danger",
            type: "button",
            text: "Sí, eliminar logotipo",
            onClick: async () => {
              await api("/api/admin/branding/delete?target=official_logo", { method: "DELETE" });
              applyBrandLogos("");
              closeModal();
              toast("Logotipo oficial eliminado. Se muestra título dorado limpio.");
            },
          }),
          el("button", { className: "btn", type: "button", text: "Cancelar", onClick: closeModal }),
        ]),
      ]);
    });

    document.getElementById("input-fallback-banner").addEventListener("change", async (ev) => {
      const file = ev.target.files?.[0];
      if (!file) return;
      try {
        const compressed = await compressImageCanvas(file, 1200);
        const fd = new FormData();
        fd.append("target", "fallback_banner");
        fd.append("file", compressed);
        const res = await api("/api/admin/branding/upload", { method: "POST", formData: fd });
        const img = document.getElementById("preview-fallback-banner");
        img.src = `/media/${encodeURIComponent(res.key)}`;
        img.hidden = false;
        toast("Banner de respaldo 800×200 guardado en R2.");
      } catch (e) {
        toast(e.message);
      }
      ev.target.value = "";
    });

    document.getElementById("btn-delete-fallback-banner").addEventListener("click", async () => {
      await api("/api/admin/branding/delete?target=fallback_banner", { method: "DELETE" });
      document.getElementById("preview-fallback-banner").hidden = true;
      toast("Banner de respaldo eliminado.");
    });

    document.getElementById("form-global-socials").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      const payload = Object.fromEntries(fd.entries());
      await api("/api/admin/settings/socials", { method: "PUT", json: payload });
      toast("Redes sociales y WhatsApp oficial actualizados.");
    });
  }

  async function loadSummary(notify) {
    const data = await api("/api/admin/bootstrap-summary");
    STATE.summary = data;

    document.getElementById("admin-email-badge").textContent = `Administrador Maestro: ${data.admin.email}`;
    document.getElementById("btn-sso-campaigns").href = data.urls.campaigns_sso;
    applyBrandLogos(data.official_logo_key);

    const fbImg = document.getElementById("preview-fallback-banner");
    if (data.fallback_banner_key) {
      fbImg.src = `/media/${encodeURIComponent(data.fallback_banner_key)}`;
      fbImg.hidden = false;
    } else {
      fbImg.hidden = true;
    }

    const socialForm = document.getElementById("form-global-socials");
    for (const key of ["whatsapp", "facebook", "instagram", "tiktok", "youtube", "x", "linkedin"]) {
      if (socialForm.elements[key]) socialForm.elements[key].value = data.socials?.[key] || "";
    }

    renderScoreboard(data.global_scoreboard, data.counts);
    await renderActiveTab();
    if (notify) toast("Datos actualizados desde Cloudflare D1.");
  }

  function renderScoreboard(score, counts) {
    const box = document.getElementById("global-scoreboard");
    clearNode(box);
    const items = [
      ["Total Global (Web + Tarjetas)", score.total_combined_visits || 0],
      ["Visitas Páginas Web", score.total_web_visits || 0],
      ["Visitas Tarjetas y Llaveros", score.total_card_visits || 0],
      ["Lecturas Físicas NFC (?origen=nfc)", score.total_nfc_taps || 0],
      ["Visitas por Enlace / QR", score.total_link_qr_visits || 0],
      ["Llaveros (Activos / Total)", `${counts.keychains_active || 0} / ${counts.keychains_total || 0}`],
      ["Efectivo Llaveros Cobrado", `$${counts.keychains_cash_mxn || 0} MXN`],
      ["Denuncias Abiertas", counts.open_complaints || 0],
    ];
    items.forEach(([label, value]) => {
      box.appendChild(
        el("div", { className: "stat-box" }, [
          el("span", { className: "stat-label", text: label }),
          el("span", { className: "stat-value", text: String(value) }),
        ])
      );
    });
  }

  // Modal: Generar nueva tarjeta -> (1) Propias ilimitadas | (2) Cortesía 30 días sin NIP + QR
  function openGeneratorModal() {
    const ownForm = el("form", { className: "form-grid" }, [
      el("label", { className: "field", text: "Correo Gmail del titular" }, [
        el("input", { name: "email", type: "email", required: true, placeholder: "cliente@gmail.com" }),
      ]),
      el("label", { className: "field", text: "Nombre legal completo" }, [
        el("input", { name: "legal_full_name", type: "text", required: true, placeholder: "Juan Pérez García" }),
      ]),
      el("label", { className: "field", text: "Alias público / comercial (opcional)" }, [
        el("input", { name: "public_alias", type: "text", placeholder: "Estudio Jurídico Pérez" }),
      ]),
      el("label", { className: "field", text: "Teléfono E.164 (sin código)" }, [
        el("input", { name: "phone_number", type: "text", placeholder: "5512345678" }),
      ]),
      el("label", { className: "field", text: "Modalidad" }, [
        el("select", { name: "modality" }, [
          el("option", { value: "virtual", text: "Tarjeta Virtual (365 días)" }),
          el("option", { value: "nfc", text: "Tarjeta NFC (365 días)" }),
          el("option", { value: "web", text: "Página Web / Mini Sitio (365 días)" }),
          el("option", { value: "bundle_2x1_virtual", text: "Paquete Integral 2x1 (Web 365 + Virtual 395)" }),
          el("option", { value: "bundle_2x1_nfc", text: "Paquete Integral 2x1 (Web 365 + NFC 395)" }),
        ]),
      ]),
      el("label", { className: "field", text: "Vigencia (días, defecto 365)" }, [
        el("input", { name: "custom_days", type: "number", value: "365", min: "1", max: "3650" }),
      ]),
      el("div", { style: "grid-column:1/-1;" }, [
        el("button", { className: "btn btn-gold", type: "submit", text: "Crear Tarjeta Propia (Sin consumir NIP)" }),
      ]),
    ]);

    const ownResult = el("div");
    ownForm.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      try {
        const fd = new FormData(ownForm);
        const res = await api("/api/admin/generate/own", {
          method: "POST",
          json: Object.fromEntries(fd.entries()),
        });
        clearNode(ownResult);
        res.profiles.forEach((p) => {
          ownResult.appendChild(
            el("div", { className: "row-wrap", style: "margin-top:0.5rem;" }, [
              el("span", { className: "badge badge-active", text: p.type }),
              el("code", { text: p.nfc_url }),
              el("button", {
                className: "btn btn-sm",
                type: "button",
                text: "Copiar enlace NFC",
                onClick: () => copyText(p.nfc_url, "URL NFC"),
              }),
            ])
          );
        });
        toast("Tarjeta propia generada correctamente.");
        loadSummary(false);
      } catch (e) {
        toast(e.message);
      }
    });

    const courtesyResult = el("div");
    const courtesyBtn = el("button", {
      className: "btn btn-ok",
      type: "button",
      text: "Generar Invitación Cortesía 30 días (Paquete 2x1 sin NIP + QR)",
      onClick: async () => {
        try {
          const res = await api("/api/admin/generate/courtesy", {
            method: "POST",
            json: { label: "Cortesía Administrativa 30 días" },
          });
          clearNode(courtesyResult);
          courtesyResult.appendChild(
            el("div", { style: "margin-top:0.7rem; display:flex; flex-direction:column; gap:0.5rem;" }, [
              el("code", { text: res.invite_url }),
              el("div", { className: "row-wrap" }, [
                el("button", {
                  className: "btn btn-sm",
                  type: "button",
                  text: "Copiar enlace invitación",
                  onClick: () => copyText(res.invite_url, "Cortesía 30 días"),
                }),
                el("a", {
                  className: "btn btn-sm btn-gold",
                  href: res.qr_endpoint,
                  download: `qr-cortesia-${res.code}.svg`,
                  text: "Descargar QR SVG",
                }),
              ]),
              el("img", { src: res.qr_endpoint, alt: "QR Cortesía", style: "width:180px; border-radius:8px; background:#fff; padding:6px;" }),
            ])
          );
          toast("Enlace de cortesía generado.");
        } catch (e) {
          toast(e.message);
        }
      },
    });

    openModal("Generar nueva tarjeta", [
      el("h4", { style: "color:#d4af37;", text: "1) Tarjetas propias (ilimitadas sin NIP)" }),
      ownForm,
      ownResult,
      el("hr", { style: "border-color:rgba(212,175,55,0.25); margin:0.6rem 0;" }),
      el("h4", { style: "color:#86efac;", text: "2) Tarjetas gratuitas (cortesía fija de 30 días sin NIP)" }),
      courtesyBtn,
      courtesyResult,
    ]);
  }

  async function renderActiveTab() {
    const container = document.getElementById("tab-content");
    clearNode(container);
    container.appendChild(el("p", { style: "color:#a3a3ad;", text: "Cargando información desde Cloudflare D1..." }));

    try {
      if (STATE.activeTab === "llavero") {
        await renderKeychainTab(container);
      } else if (STATE.activeTab === "anuncios") {
        await renderAdsTab(container);
      } else if (STATE.activeTab === "gobernanza") {
        await renderGovernanceTab(container);
      } else {
        await renderProfilesTab(container, STATE.activeTab);
      }
    } catch (e) {
      clearNode(container);
      container.appendChild(el("p", { style: "color:#fca5a5;", text: `Error: ${e.message}` }));
    }
  }

  // Bloque reutilizable de Tarifas MXN/USD + Generador de NIPs + Enlace de cobro PayPal (MP/Stripe futuros)
  function buildCommercialBar(modality, mxnKey, usdKey, nipModalities) {
    const prices = STATE.summary.prices;
    const priceForm = el("form", { className: "row-wrap", style: "margin-bottom:0.8rem;" }, [
      el("label", { className: "field", text: "Tarifa MXN" }, [
        el("input", { name: "mxn", type: "number", value: String(prices[mxnKey] ?? 0), style: "width:110px;" }),
      ]),
      el("label", { className: "field", text: "Tarifa USD (PayPal)" }, [
        el("input", { name: "usd", type: "number", step: "0.01", value: String(prices[usdKey] ?? 0), style: "width:110px;" }),
      ]),
      el("button", { className: "btn btn-gold btn-sm", type: "submit", text: "Guardar Tarifa" }),
    ]);

    priceForm.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const fd = new FormData(priceForm);
      await api("/api/admin/settings/prices", {
        method: "PUT",
        json: { [mxnKey]: Number(fd.get("mxn")), [usdKey]: Number(fd.get("usd")) },
      });
      toast("Tarifas MXN / USD guardadas en D1.");
      loadSummary(false);
    });

    const nipSelect = el(
      "select",
      { style: "width:auto;" },
      nipModalities.map(([val, label]) => el("option", { value: val, text: label }))
    );
    const qtyInput = el("input", { type: "number", value: "1", min: "1", max: "50", style: "width:70px;" });
    const nipOut = el("div", { className: "row-wrap", style: "margin-top:0.5rem;" });

    const genNipBtn = el("button", {
      className: "btn btn-ok btn-sm",
      type: "button",
      text: "Generar NIP (365 días)",
      onClick: async () => {
        const res = await api("/api/admin/nips", {
          method: "POST",
          json: { modality: nipSelect.value, quantity: Number(qtyInput.value || 1) },
        });
        clearNode(nipOut);
        res.codes.forEach((code) => {
          nipOut.appendChild(
            el("button", {
              className: "btn btn-sm",
              type: "button",
              text: `${code} (Copiar)`,
              onClick: () => copyText(code, "NIP"),
            })
          );
        });
        toast(`${res.codes.length} NIP(s) generados.`);
      },
    });

    const payEmail = el("input", { type: "email", placeholder: "Correo cliente para cobro PayPal...", style: "width:230px;" });
    const sendPayBtn = el("button", {
      className: "btn btn-sm btn-gold",
      type: "button",
      text: "Enviar enlace PayPal (D1)",
      onClick: async () => {
        if (!payEmail.value) return toast("Ingresa el correo del cliente.");
        const res = await api("/api/admin/payments/link", {
          method: "POST",
          json: { gateway: "paypal", modality, customer_email: payEmail.value, currency: "USD" },
        });
        await copyText(res.payment_url, "Enlace PayPal");
      },
    });

    return el("div", { className: "card", style: "background:#0a0a0d; margin-bottom:1rem;" }, [
      priceForm,
      el("div", { className: "row-wrap" }, [nipSelect, qtyInput, genNipBtn, payEmail, sendPayBtn]),
      nipOut,
    ]);
  }

  // Pestañas 1 (Virtual), 2 (Tarjeta NFC), 4 (Páginas Web) y 5 (2x1 / Paquete Integral)
  async function renderProfilesTab(container, tab) {
    const [{ items }, nipsRes] = await Promise.all([
      api(`/api/admin/profiles?tab=${encodeURIComponent(tab)}`),
      api("/api/admin/nips"),
    ]);
    clearNode(container);

    const cfgMap = {
      virtual: ["virtual", "virtual_mxn", "virtual_usd", [["virtual", "NIP Tarjeta Virtual (365d)"]]],
      nfc: ["nfc", "nfc_mxn", "nfc_usd", [["nfc", "NIP Tarjeta NFC (365d)"]]],
      web: ["web", "web_mxn", "web_usd", [["web", "NIP Página Web (365d)"]]],
      bundle_2x1: [
        "bundle_2x1_virtual",
        "bundle_2x1_mxn",
        "bundle_2x1_usd",
        [
          ["bundle_2x1_virtual", "NIP 2x1 (Web 365 + Virtual 395)"],
          ["bundle_2x1_nfc", "NIP 2x1 (Web 365 + NFC 395)"],
        ],
      ],
    };
    const [mod, mxnK, usdK, nipOpts] = cfgMap[tab];
    container.appendChild(buildCommercialBar(mod, mxnK, usdK, nipOpts));

    // Control adicional exclusivo para pestaña 5: 2x1 / Paquete Integral (vigencia post-2028 e interruptor de exclusividad)
    if (tab === "bundle_2x1") {
      const p = STATE.summary.prices;
      const exclChk = el("input", { type: "checkbox", checked: p.promo_2x1_exclusive });
      const actChk = el("input", { type: "checkbox", checked: p.promo_2x1_active });
      const untilInput = el("input", { type: "date", value: p.promo_2x1_valid_until || "2029-12-31", style: "width:165px;" });
      container.appendChild(
        el("div", { className: "card", style: "background:#0e0e13; margin-bottom:1rem;" }, [
          el("div", { className: "row-wrap" }, [
            el("label", { className: "row-wrap" }, [actChk, el("span", { text: "Promoción 2x1 Activa" })]),
            el("label", { className: "row-wrap" }, [exclChk, el("span", { text: "Exclusividad Paquete 2x1" })]),
            el("label", { className: "row-wrap" }, [el("span", { text: "Vigente hasta (>2028):" }), untilInput]),
            el("button", {
              className: "btn btn-gold btn-sm",
              type: "button",
              text: "Guardar Reglas 2x1",
              onClick: async () => {
                await api("/api/admin/settings/prices", {
                  method: "PUT",
                  json: {
                    promo_2x1_active: actChk.checked,
                    promo_2x1_exclusive: exclChk.checked,
                    promo_2x1_valid_until: untilInput.value,
                  },
                });
                toast("Reglas de Paquete Integral 2x1 actualizadas.");
                loadSummary(false);
              },
            }),
          ]),
        ])
      );
    }

    // Tabla de clientes/perfiles
    const tbody = el("tbody");
    if (items.length === 0) {
      tbody.appendChild(el("tr", {}, [el("td", { colspan: "7", text: "Sin registros todavía en esta pestaña." })]));
    } else {
      // Agrupamos por usuario para la pestaña NFC para mostrar ambos botones de copia rápida (Web + Tarjeta) si existen
      const byUser = new Map();
      items.forEach((it) => {
        if (!byUser.has(it.user_id)) byUser.set(it.user_id, []);
        byUser.get(it.user_id).push(it);
      });

      items.forEach((item) => {
        const badgeClass =
          item.status === "active"
            ? "badge-active"
            : item.status === "paused"
            ? "badge-paused"
            : "badge-suspended";

        const copyCell = el("div", { className: "row-wrap" });
        if (tab === "nfc") {
          // Pestaña 2. Tarjeta NFC: Botones de Copia Rápida Directa (SIN QR)
          const userPeers = byUser.get(item.user_id) || [];
          const webPeer = userPeers.find((p) => p.profile_type === "web");
          const webNfcUrl = webPeer
            ? webPeer.nfc_url
            : `${STATE.summary.urls.public}/${item.slug}-web?origen=nfc`;

          copyCell.appendChild(
            el("button", {
              className: "btn btn-gold btn-sm",
              type: "button",
              text: "NFC (Página web)",
              onClick: () => copyText(webNfcUrl, "NFC Página Web"),
            })
          );
          copyCell.appendChild(
            el("button", {
              className: "btn btn-ok btn-sm",
              type: "button",
              text: "NFC (Tarjeta de presentación virtual)",
              onClick: () => copyText(item.nfc_url, "NFC Tarjeta Virtual"),
            })
          );
        } else {
          copyCell.appendChild(
            el("a", {
              className: "btn btn-sm",
              href: item.public_url,
              target: "_blank",
              rel: "noopener",
              text: `/${item.slug}`,
            })
          );
          copyCell.appendChild(
            el("a", {
              className: "btn btn-sm",
              href: `/api/admin/qr?url=${encodeURIComponent(item.public_url)}`,
              download: `qr-${item.slug}.svg`,
              text: "QR SVG",
            })
          );
        }

        const waUrl = item.phone_number
          ? `https://wa.me/${item.phone_country_code || "52"}${item.phone_number}`
          : null;

        const actionsCell = el("div", { className: "row-wrap" }, [
          el("button", {
            className: "btn btn-sm",
            type: "button",
            text: "Informe",
            onClick: () => openClientMetricsModal(item),
          }),
          item.soft_delete_count > 0
            ? el("button", {
                className: "btn btn-warn btn-sm",
                type: "button",
                text: `Respaldo (${item.soft_delete_count})`,
                onClick: () => openSoftDeleteBackupsModal(item),
              })
            : null,
          waUrl
            ? el("a", { className: "btn btn-ok btn-sm", href: waUrl, target: "_blank", rel: "noopener", text: "WhatsApp" })
            : null,
          el("button", {
            className: "btn btn-warn btn-sm",
            type: "button",
            text: item.status === "paused" ? "Reactivar" : "Pausar",
            onClick: async () => {
              await api(`/api/admin/profiles/${item.id}/action`, {
                method: "POST",
                json: { action: item.status === "paused" ? "activate" : "pause" },
              });
              toast("Estado actualizado.");
              renderActiveTab();
            },
          }),
          el("button", {
            className: "btn btn-danger btn-sm",
            type: "button",
            text: "Suspender",
            onClick: async () => {
              await api(`/api/admin/profiles/${item.id}/action`, {
                method: "POST",
                json: { action: "suspend" },
              });
              toast("Servicio suspendido.");
              renderActiveTab();
            },
          }),
          el("button", {
            className: "btn btn-danger btn-sm",
            type: "button",
            text: "Eliminar",
            onClick: () => confirmDeleteProfile(item),
          }),
        ]);

        tbody.appendChild(
          el("tr", {}, [
            el("td", {}, [
              el("strong", { text: item.public_alias || item.legal_full_name || "Sin nombre" }),
              el("div", { style: "font-size:0.78rem; color:#a3a3ad;", text: item.email }),
            ]),
            el("td", {}, [
              el("span", { className: `badge ${badgeClass}`, text: item.status }),
              el("div", { style: "font-size:0.75rem; color:#a3a3ad;", text: `${item.profile_type} • Strikes: ${item.strikes_count}/3` }),
            ]),
            el("td", {}, [copyCell]),
            el("td", {}, [
              el("div", { text: `Total: ${item.total_visits}` }),
              el("small", { style: "color:#86efac;", text: `NFC: ${item.nfc_taps} | Enlace/QR: ${item.visits_link_qr}` }),
            ]),
            el("td", { text: formatDate(item.expires_at) }),
            el("td", {}, [actionsCell]),
          ])
        );
      });
    }

    container.appendChild(
      el("div", { className: "table-wrap" }, [
        el("table", {}, [
          el("thead", {}, [
            el("tr", {}, [
              el("th", { text: "Cliente / Titular" }),
              el("th", { text: "Estado / Tipo" }),
              el("th", { text: tab === "nfc" ? "Copia Rápida NFC (Sin QR)" : "URL / QR" }),
              el("th", { text: "Métricas (NFC vs QR)" }),
              el("th", { text: "Vencimiento" }),
              el("th", { text: "Controles Exclusivos" }),
            ]),
          ]),
          tbody,
        ]),
      ])
    );

    // Listado compacto de NIPs recientes
    const relevantNips = (nipsRes.items || []).slice(0, 12);
    if (relevantNips.length > 0) {
      container.appendChild(el("h4", { className: "card-title", style: "margin-top:1.2rem;", text: "NIPs Recientes" }));
      container.appendChild(
        el(
          "div",
          { className: "row-wrap" },
          relevantNips.map((n) =>
            el("button", {
              className: `btn btn-sm ${n.status === "available" ? "btn-ok" : ""}`,
              type: "button",
              text: `${n.code} (${n.modality} — ${n.status})`,
              onClick: () => copyText(n.code, "NIP"),
            })
          )
        )
      );
    }
  }

  function openClientMetricsModal(item) {
    openModal(`Informe Individual de Métricas — ${item.public_alias || item.slug}`, [
      el("div", { className: "scoreboard-grid" }, [
        el("div", { className: "stat-box" }, [
          el("span", { className: "stat-label", text: "Visitas Totales" }),
          el("span", { className: "stat-value", text: String(item.total_visits) }),
        ]),
        el("div", { className: "stat-box" }, [
          el("span", { className: "stat-label", text: "Lecturas Físicas NFC" }),
          el("span", { className: "stat-value", text: String(item.nfc_taps) }),
        ]),
        el("div", { className: "stat-box" }, [
          el("span", { className: "stat-label", text: "Visitas Enlace / QR" }),
          el("span", { className: "stat-value", text: String(item.visits_link_qr) }),
        ]),
        el("div", { className: "stat-box" }, [
          el("span", { className: "stat-label", text: "Descargas vCard" }),
          el("span", { className: "stat-value", text: String(item.vcard_downloads || 0) }),
        ]),
      ]),
      el("p", {
        style: "font-size:0.85rem; color:#a3a3ad;",
        text: `Vencimientos independientes — Web: ${formatDate(item.vencimiento_web)} | Tarjeta: ${formatDate(item.vencimiento_tarjeta)} | NFC: ${formatDate(item.vencimiento_nfc)} | Llavero: ${formatDate(item.vencimiento_llavero)}`,
      }),
    ]);
  }

  async function openSoftDeleteBackupsModal(item) {
    const data = await api(`/api/admin/profiles/${item.id}/backups`);
    const list = el("div", { style: "display:flex; flex-direction:column; gap:0.6rem;" });
    (data.backups || []).forEach((b) => {
      list.appendChild(
        el("div", { className: "card", style: "background:#09090b;" }, [
          el("strong", { text: `${b.backup_reason} — ${formatDate(b.created_at)}` }),
          el("pre", { style: "white-space:pre-wrap; font-size:0.78rem; color:#d4d4d8; margin-top:0.4rem;", text: b.snapshot_json }),
        ])
      );
    });
    (data.deleted_media || []).forEach((m) => {
      if (m.r2_key) {
        list.appendChild(
          el("div", { className: "row-wrap" }, [
            el("img", { src: `/media/${encodeURIComponent(m.r2_key)}`, alt: "Respaldo soft-delete", style: "width:96px; height:96px; object-fit:cover; border-radius:8px;" }),
            el("small", { text: `Tipo: ${m.media_type} | Eliminado: ${formatDate(m.deleted_at)}` }),
          ])
        );
      }
    });
    openModal(`Respaldos Privados Soft-Delete — ${item.slug}`, [list]);
  }

  function confirmDeleteProfile(item) {
    openModal("Eliminación Definitiva (Bloqueo 120 días LFPDPPP)", [
      el("p", {
        text: `¿Eliminar definitivamente "${item.public_alias || item.slug}"? Se generará una huella SHA-256 irreversible bloqueada por 120 días.`,
      }),
      el("div", { className: "row-wrap" }, [
        el("button", {
          className: "btn btn-danger",
          type: "button",
          text: "Eliminar Definitivamente",
          onClick: async () => {
            await api(`/api/admin/profiles/${item.id}/action`, { method: "POST", json: { action: "delete" } });
            closeModal();
            toast("Perfil eliminado y huella bloqueada por 120 días.");
            loadSummary(false);
          },
        }),
        el("button", { className: "btn", type: "button", text: "Cancelar", onClick: closeModal }),
      ]),
    ]);
  }

  // PESTAÑA 3: LLAVERO (Pregrabados, Contabilidad Efectivo, Tarifas MXN/USD y NIPs de Renovación)
  async function renderKeychainTab(container) {
    const data = await api("/api/admin/keychains");
    clearNode(container);

    container.appendChild(
      buildCommercialBar("llavero", "llavero_mxn", "llavero_usd", [["llavero_renewal", "NIP Renovación Llavero (365d)"]])
    );

    // Corte contable de llaveros entregados en efectivo
    const acc = data.accounting || {};
    container.appendChild(
      el("div", { className: "scoreboard-grid", style: "margin-bottom:1rem;" }, [
        el("div", { className: "stat-box" }, [
          el("span", { className: "stat-label", text: "Llaveros Disponibles" }),
          el("span", { className: "stat-value", text: String(acc.disponibles || 0) }),
        ]),
        el("div", { className: "stat-box" }, [
          el("span", { className: "stat-label", text: "Llaveros Activados" }),
          el("span", { className: "stat-value", text: String(acc.activados || 0) }),
        ]),
        el("div", { className: "stat-box" }, [
          el("span", { className: "stat-label", text: "Cobrados en Efectivo" }),
          el("span", { className: "stat-value", text: `${acc.cobrados_efectivo_count || 0} ($${acc.total_efectivo_mxn || 0} MXN)` }),
        ]),
        el("div", { className: "stat-box" }, [
          el("span", { className: "stat-label", text: "Cobrado PayPal" }),
          el("span", { className: "stat-value", text: `$${acc.total_paypal_usd || 0} USD` }),
        ]),
      ])
    );

    // Generador en lote de URLs únicas de llavero listas para grabar con Read-Only Lock
    const qtyInput = el("input", { type: "number", value: "5", min: "1", max: "100", style: "width:90px;" });
    const batchInput = el("input", { type: "text", placeholder: "Nombre del lote (ej. Lote-Expo-Dic)", style: "width:240px;" });
    const genBtn = el("button", {
      className: "btn btn-gold",
      type: "button",
      text: "Generar Lote de Enlaces Llavero NFC",
      onClick: async () => {
        const res = await api("/api/admin/keychains/generate", {
          method: "POST",
          json: { quantity: Number(qtyInput.value || 1), batch_label: batchInput.value },
        });
        toast(`${res.generated.length} enlaces de llavero generados listos para grabar.`);
        renderActiveTab();
      },
    });
    container.appendChild(
      el("div", { className: "row-wrap", style: "margin-bottom:1rem;" }, [qtyInput, batchInput, genBtn])
    );

    const tbody = el("tbody");
    (data.items || []).forEach((k) => {
      const statusBadge =
        k.status === "disponible"
          ? "badge-available"
          : k.status === "activado"
          ? "badge-active"
          : k.status === "en_pausa"
          ? "badge-paused"
          : "badge-suspended";

      tbody.appendChild(
        el("tr", {}, [
          el("td", {}, [
            el("code", { text: k.token }),
            el("div", { style: "font-size:0.75rem; color:#a3a3ad;", text: k.batch_label || "" }),
          ]),
          el("td", {}, [
            el("span", { className: `badge ${statusBadge}`, text: k.status }),
            el("div", { style: "font-size:0.75rem; color:#a3a3ad;", text: k.owner_email || "Sin reclamar" }),
          ]),
          el("td", {}, [
            el("button", {
              className: "btn btn-gold btn-sm",
              type: "button",
              text: "Copiar URL Llavero NFC",
              onClick: () => copyText(k.nfc_url, "URL Llavero NFC"),
            }),
          ]),
          el("td", {}, [
            el("div", { text: `Toques NFC: ${k.total_nfc_taps || 0}` }),
            el("small", { style: "color:#a3a3ad;", text: `Vence: ${formatDate(k.vencimiento_llavero)}` }),
          ]),
          el("td", {}, [
            el("span", { className: "badge", text: k.payment_status }),
            k.payment_status === "pendiente"
              ? el("button", {
                  className: "btn btn-ok btn-sm",
                  type: "button",
                  style: "margin-left:0.4rem;",
                  text: "Marcar Cobrado Efectivo",
                  onClick: async () => {
                    await api(`/api/admin/keychains/${k.token}/cash`, {
                      method: "POST",
                      json: { payment_status: "cobrado_efectivo" },
                    });
                    toast("Cobro en efectivo registrado.");
                    renderActiveTab();
                  },
                })
              : null,
          ]),
          el("td", {}, [
            el("div", { className: "row-wrap" }, [
              el("button", {
                className: "btn btn-warn btn-sm",
                type: "button",
                text: k.status === "en_pausa" ? "Reactivar" : "Pausar",
                onClick: async () => {
                  await api(`/api/admin/keychains/${k.token}/action`, {
                    method: "POST",
                    json: { action: k.status === "en_pausa" ? "activate" : "pause" },
                  });
                  renderActiveTab();
                },
              }),
              el("button", {
                className: "btn btn-danger btn-sm",
                type: "button",
                text: "Suspender",
                onClick: async () => {
                  await api(`/api/admin/keychains/${k.token}/action`, {
                    method: "POST",
                    json: { action: "suspend" },
                  });
                  renderActiveTab();
                },
              }),
              el("button", {
                className: "btn btn-danger btn-sm",
                type: "button",
                text: "Eliminar",
                onClick: async () => {
                  await api(`/api/admin/keychains/${k.token}/action`, {
                    method: "POST",
                    json: { action: "delete" },
                  });
                  renderActiveTab();
                },
              }),
            ]),
          ]),
        ])
      );
    });

    container.appendChild(
      el("div", { className: "table-wrap" }, [
        el("table", {}, [
          el("thead", {}, [
            el("tr", {}, [
              el("th", { text: "Token / Lote" }),
              el("th", { text: "Estado / Titular" }),
              el("th", { text: "URL Pregrabada NDEF" }),
              el("th", { text: "Métricas / Vigencia" }),
              el("th", { text: "Contabilidad" }),
              el("th", { text: "Controles" }),
            ]),
          ]),
          tbody,
        ]),
      ])
    );
  }

  // PESTAÑA 6: ANUNCIOS (4 Espacios 800x200 px)
  async function renderAdsTab(container) {
    const data = await api("/api/admin/ads");
    clearNode(container);

    const grid = el("div", { className: "global-controls-grid" });
    (data.slots || []).forEach((slot) => {
      const form = el("form", { className: "card", style: "background:#0a0a0d; display:flex; flex-direction:column; gap:0.6rem;" }, [
        el("h4", { className: "card-title", text: slot.placement }),
        slot.image_r2_key
          ? el("img", { src: `/media/${encodeURIComponent(slot.image_r2_key)}`, alt: slot.placement, className: "banner-preview" })
          : el("small", { style: "color:#a3a3ad;", text: "Sin patrocinador activo — se mostrará banner de respaldo DIGITAL CARD." }),
        el("label", { className: "field", text: "Patrocinador" }, [
          el("input", { name: "advertiser_name", type: "text", value: slot.advertiser_name || "" }),
        ]),
        el("label", { className: "field", text: "URL destino" }, [
          el("input", { name: "target_url", type: "url", value: slot.target_url || "", placeholder: "https://..." }),
        ]),
        el("div", { className: "row-wrap" }, [
          el("label", { className: "field", text: "Paquete" }, [
            el("select", { name: "package_months" }, [
              el("option", { value: "1", selected: slot.package_months === 1, text: "1 mes" }),
              el("option", { value: "3", selected: slot.package_months === 3, text: "3 meses" }),
              el("option", { value: "6", selected: slot.package_months === 6, text: "6 meses" }),
              el("option", { value: "12", selected: slot.package_months === 12, text: "1 año" }),
            ]),
          ]),
          el("label", { className: "field", text: "Mes/Año Inicio" }, [
            el("input", { name: "start_month_year", type: "text", value: slot.start_month_year || "Ene 2027", style: "width:120px;" }),
          ]),
        ]),
        el("label", { className: "row-wrap" }, [
          el("input", { name: "active", type: "checkbox", checked: Boolean(slot.active) }),
          el("span", { text: "Espacio Activo" }),
        ]),
        el("div", { className: "row-wrap" }, [
          el("button", { className: "btn btn-gold btn-sm", type: "submit", text: "Guardar Espacio" }),
          el("label", { className: "btn btn-sm" }, [
            "Subir Banner 800×200",
            el("input", {
              type: "file",
              accept: "image/webp,image/jpeg,image/png",
              hidden: true,
              onChange: async (ev) => {
                const f = ev.target.files?.[0];
                if (!f) return;
                const comp = await compressImageCanvas(f, 1200);
                const fd = new FormData();
                fd.append("file", comp);
                await api(`/api/admin/ads/${slot.slot_id}/image`, { method: "POST", formData: fd });
                toast("Banner cargado en Cloudflare R2.");
                renderActiveTab();
              },
            }),
          ]),
        ]),
      ]);

      form.addEventListener("submit", async (ev) => {
        ev.preventDefault();
        const fd = new FormData(form);
        await api(`/api/admin/ads/${slot.slot_id}`, {
          method: "PUT",
          json: {
            advertiser_name: fd.get("advertiser_name"),
            target_url: fd.get("target_url"),
            package_months: Number(fd.get("package_months")),
            start_month_year: fd.get("start_month_year"),
            active: form.elements.active.checked,
          },
        });
        toast("Espacio publicitario actualizado.");
        renderActiveTab();
      });

      grid.appendChild(form);
    });

    container.appendChild(grid);

    if ((data.requests || []).length > 0) {
      container.appendChild(el("h4", { className: "card-title", style: "margin-top:1.2rem;", text: "Solicitudes de Anuncios de Clientes" }));
      const reqList = el("div", { style: "display:flex; flex-direction:column; gap:0.5rem;" });
      data.requests.forEach((r) => {
        reqList.appendChild(
          el("div", { className: "card row-wrap", style: "justify-content:space-between; background:#09090b;" }, [
            el("div", {}, [
              el("strong", { text: `${r.email} — ${r.slot_id} (${r.package_months} mes/es desde ${r.start_month_year})` }),
              el("div", { style: "font-size:0.8rem; color:#a3a3ad;", text: `URL: ${r.target_url} | Estado: ${r.status}` }),
            ]),
            r.status === "pending"
              ? el("div", { className: "row-wrap" }, [
                  el("button", {
                    className: "btn btn-ok btn-sm",
                    type: "button",
                    text: "Aprobar",
                    onClick: async () => {
                      await api(`/api/admin/ads/requests/${r.id}/decision`, { method: "POST", json: { decision: "approved" } });
                      renderActiveTab();
                    },
                  }),
                  el("button", {
                    className: "btn btn-danger btn-sm",
                    type: "button",
                    text: "Rechazar",
                    onClick: async () => {
                      await api(`/api/admin/ads/requests/${r.id}/decision`, { method: "POST", json: { decision: "rejected" } });
                      renderActiveTab();
                    },
                  }),
                ])
              : null,
          ])
        );
      });
      container.appendChild(reqList);
    }
  }

  // GOBERNANZA, PASARELAS (PayPal activo / MP & Stripe futuros), DENUNCIAS, 3 STRIKES, LISTA NEGRA Y LEGALES
  async function renderGovernanceTab(container) {
    const [complaintsRes, profRes] = await Promise.all([
      api("/api/admin/complaints"),
      api("/api/admin/profanity"),
    ]);
    clearNode(container);

    // 1. Configuración de Pasarelas de Pago (Estándar Red Promotor)
    const gw = STATE.summary.gateways;
    const gwForm = el("form", { className: "card form-grid", style: "background:#0a0a0d; margin-bottom:1rem;" }, [
      el("h4", { className: "card-title", style: "grid-column:1/-1; margin:0;", text: "Pasarelas de Pago (Red Promotor: PayPal Activo / Mercado Pago y Stripe Futuros)" }),
      el("label", { className: "field", text: "Usuario PayPal.me" }, [
        el("input", { name: "paypal_me_handle", type: "text", value: gw.paypal_me_handle || "" }),
      ]),
      el("label", { className: "field", text: "Correo PayPal Negocio" }, [
        el("input", { name: "paypal_business_email", type: "email", value: gw.paypal_business_email || "" }),
      ]),
      el("label", { className: "field", style: "grid-column:1/-1;", text: "Leyenda conversión divisa PayPal (USD)" }, [
        el("textarea", { name: "paypal_currency_note", rows: "2", text: gw.paypal_currency_note || "" }),
      ]),
      el("label", { className: "row-wrap" }, [
        el("input", { name: "paypal_active", type: "checkbox", checked: Boolean(gw.paypal_active) }),
        el("span", { text: "PayPal Activo" }),
      ]),
      el("label", { className: "row-wrap" }, [
        el("input", { name: "mercadopago_enabled", type: "checkbox", checked: Boolean(gw.mercadopago_enabled) }),
        el("span", { text: "Mercado Pago (Integración Futura MX)" }),
      ]),
      el("label", { className: "row-wrap" }, [
        el("input", { name: "stripe_enabled", type: "checkbox", checked: Boolean(gw.stripe_enabled) }),
        el("span", { text: "Stripe (Integración Futura Tarjetas)" }),
      ]),
      el("div", { style: "grid-column:1/-1;" }, [
        el("button", { className: "btn btn-gold btn-sm", type: "submit", text: "Guardar Configuración Pasarelas" }),
      ]),
    ]);
    gwForm.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const fd = new FormData(gwForm);
      await api("/api/admin/settings/gateways", {
        method: "PUT",
        json: {
          paypal_me_handle: fd.get("paypal_me_handle"),
          paypal_business_email: fd.get("paypal_business_email"),
          paypal_currency_note: fd.get("paypal_currency_note"),
          paypal_active: gwForm.elements.paypal_active.checked,
          mercadopago_enabled: gwForm.elements.mercadopago_enabled.checked,
          stripe_enabled: gwForm.elements.stripe_enabled.checked,
        },
      });
      toast("Pasarelas de pago guardadas.");
      loadSummary(false);
    });
    container.appendChild(gwForm);

    // 2. Bandeja de Denuncias y Strikes Manuales (Sin suspensión automática)
    container.appendChild(el("h4", { className: "card-title", text: "Bandeja de Quejas y Denuncias (Validación Manual — 3 Strikes)" }));
    const compBox = el("div", { style: "display:flex; flex-direction:column; gap:0.6rem; margin-bottom:1.2rem;" });
    if ((complaintsRes.items || []).length === 0) {
      compBox.appendChild(el("p", { style: "color:#a3a3ad;", text: "No hay denuncias registradas." }));
    } else {
      complaintsRes.items.forEach((c) => {
        compBox.appendChild(
          el("div", { className: "card", style: "background:#09090b;" }, [
            el("div", { className: "row-wrap", style: "justify-content:space-between;" }, [
              el("strong", { text: `/${c.slug} (${c.owner_email}) — Motivo: ${c.reason}` }),
              el("span", { className: "badge", text: `${c.status} | Strikes: ${c.strikes_count}/3` }),
            ]),
            el("p", { style: "margin:0.4rem 0; color:#d4d4d8;", text: c.details }),
            el("div", { className: "row-wrap" }, [
              el("button", {
                className: "btn btn-sm",
                type: "button",
                text: "Descartar",
                onClick: async () => {
                  await api(`/api/admin/complaints/${c.id}/resolve`, { method: "POST", json: { status: "dismissed" } });
                  renderActiveTab();
                },
              }),
              el("button", {
                className: "btn btn-warn btn-sm",
                type: "button",
                text: "+1 Strike Grave",
                onClick: async () => {
                  await api(`/api/admin/complaints/${c.id}/resolve`, { method: "POST", json: { status: "strike_applied", admin_notes: "Strike validado por administrador" } });
                  toast("Strike aplicado manualmente.");
                  renderActiveTab();
                },
              }),
              el("button", {
                className: "btn btn-danger btn-sm",
                type: "button",
                text: "Interruptor Maestro: Suspender Cuenta",
                onClick: async () => {
                  await api(`/api/admin/users/${c.user_id}/strike`, { method: "POST", json: { suspend: true, reason: c.reason } });
                  toast("Cuenta suspendida por el Administrador Maestro.");
                  renderActiveTab();
                },
              }),
            ]),
          ])
        );
      });
    }
    container.appendChild(compBox);

    // 3. Consola de Lista Negra Léxica (Filtro Síncrono Sin IA)
    container.appendChild(el("h4", { className: "card-title", text: "Lista Negra de Palabras (Filtro Síncrono Sin IA en D1)" }));
    const wordInput = el("input", { type: "text", placeholder: "Agregar palabra o grosería regional...", style: "width:260px;" });
    const addWordBtn = el("button", {
      className: "btn btn-gold btn-sm",
      type: "button",
      text: "Agregar a lista negra",
      onClick: async () => {
        if (!wordInput.value.trim()) return;
        await api("/api/admin/profanity", { method: "POST", json: { word: wordInput.value } });
        wordInput.value = "";
        renderActiveTab();
      },
    });
    container.appendChild(el("div", { className: "row-wrap", style: "margin-bottom:0.6rem;" }, [wordInput, addWordBtn]));
    container.appendChild(
      el(
        "div",
        { className: "row-wrap", style: "margin-bottom:1.2rem;" },
        (profRes.items || []).map((w) =>
          el("button", {
            className: "btn btn-sm",
            type: "button",
            text: `${w.word} ×`,
            onClick: async () => {
              await api(`/api/admin/profanity/${encodeURIComponent(w.word)}`, { method: "DELETE" });
              renderActiveTab();
            },
          })
        )
      )
    );

    // 4. Editor de Textos Legales (4 Casillas Obligatorias + Publicidad)
    const lt = STATE.summary.legal_texts || {};
    const legalForm = el("form", { className: "card", style: "background:#0a0a0d; display:flex; flex-direction:column; gap:0.7rem;" }, [
      el("h4", { className: "card-title", text: "Editor de Textos Legales (4 Casillas Obligatorias y Publicidad)" }),
      el("label", { className: "field", text: "1) Términos de Servicio y Condiciones de Suscripción" }, [
        el("textarea", { name: "terms_service", rows: "3", text: lt.terms_service || "" }),
      ]),
      el("label", { className: "field", text: "2) Política de Retención y Respaldo (Soft-Delete / 120 días)" }, [
        el("textarea", { name: "retention_backup", rows: "3", text: lt.retention_backup || "" }),
      ]),
      el("label", { className: "field", text: "3) Aviso de Privacidad (LFPDPPP)" }, [
        el("textarea", { name: "privacy_lfpdppp", rows: "3", text: lt.privacy_lfpdppp || "" }),
      ]),
      el("label", { className: "field", text: "4) Uso Lícito y Deslinde Total de Responsabilidad" }, [
        el("textarea", { name: "lawful_use_disclaimer", rows: "4", text: lt.lawful_use_disclaimer || "" }),
      ]),
      el("label", { className: "field", text: "Términos y Condiciones de Publicidad (Anuncios 800×200)" }, [
        el("textarea", { name: "ads_terms", rows: "2", text: lt.ads_terms || "" }),
      ]),
      el("div", {}, [el("button", { className: "btn btn-gold btn-sm", type: "submit", text: "Guardar Textos Legales" })]),
    ]);
    legalForm.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const fd = new FormData(legalForm);
      await api("/api/admin/settings/content", {
        method: "PUT",
        json: { legal_texts: Object.fromEntries(fd.entries()) },
      });
      toast("Textos legales actualizados en Cloudflare D1.");
      loadSummary(false);
    });
    container.appendChild(legalForm);
  }

  boot().catch((e) => toast(e.message));
})();
