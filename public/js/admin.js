(() => {
  const { el, clearNode, toast, api, copyText, compressImageCanvas, formatDate } = window.DCUtils;

  const MX_STATES = [
    "Aguascalientes", "Baja California", "Baja California Sur", "Campeche", "Chiapas",
    "Chihuahua", "Ciudad de México", "Coahuila", "Colima", "Durango", "Estado de México",
    "Guanajuato", "Guerrero", "Hidalgo", "Jalisco", "Michoacán", "Morelos", "Nayarit",
    "Nuevo León", "Oaxaca", "Puebla", "Querétaro", "Quintana Roo", "San Luis Potosí",
    "Sinaloa", "Sonora", "Tabasco", "Tamaulipas", "Tlaxcala", "Veracruz", "Yucatán", "Zacatecas",
  ];

  let STATE = {
    summary: null,
    activeTab: "virtual",
  };

  function openModal(title, contentNodes) {
    document.getElementById("modal-title").textContent = title;
    const body = document.getElementById("modal-body");
    clearNode(body);
    (Array.isArray(contentNodes) ? contentNodes : [contentNodes]).forEach((n) => body.appendChild(n));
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

    const renderWaState = (waNumber) => {
      const inp = document.getElementById("input-admin-whatsapp");
      const btn = document.getElementById("btn-submit-admin-wa");
      const bar = document.getElementById("admin-whatsapp-saved-bar");
      const st = document.getElementById("admin-whatsapp-status");
      if (waNumber) {
        inp.value = waNumber;
        inp.readOnly = true;
        btn.textContent = "Guardado ✓";
        st.textContent = `WhatsApp activo: +${waNumber}`;
        bar.hidden = false;
      } else {
        inp.value = "";
        inp.readOnly = false;
        btn.textContent = "Subir";
        st.textContent = "";
        bar.hidden = true;
      }
    };
    window.__renderAdminWaState = renderWaState;

    document.getElementById("btn-change-admin-wa").addEventListener("click", () => {
      const inp = document.getElementById("input-admin-whatsapp");
      const btn = document.getElementById("btn-submit-admin-wa");
      inp.readOnly = false;
      btn.textContent = "Subir cambio";
      inp.focus();
      inp.select();
    });

    document.getElementById("btn-delete-admin-wa").addEventListener("click", async () => {
      await api("/api/admin/settings/whatsapp", { method: "PUT", json: { whatsapp: "" } });
      renderWaState("");
      toast("Número de WhatsApp eliminado.");
    });

    document.getElementById("form-admin-whatsapp").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const val = document.getElementById("input-admin-whatsapp").value;
      const res = await api("/api/admin/settings/whatsapp", { method: "PUT", json: { whatsapp: val } });
      renderWaState(res.whatsapp || "");
      if (res.whatsapp) {
        toast(`Celular WhatsApp guardado (+${res.whatsapp}).`);
      } else {
        toast("Número de WhatsApp borrado.");
      }
    });

    document.getElementById("form-global-socials").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      const payload = Object.fromEntries(fd.entries());
      await api("/api/admin/settings/socials", { method: "PUT", json: payload });
      toast("Redes sociales oficiales guardadas.");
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

    const savedWa = data.socials?.whatsapp || "";
    if (typeof window.__renderAdminWaState === "function") {
      window.__renderAdminWaState(savedWa);
    }

    const socialForm = document.getElementById("form-global-socials");
    for (const key of ["facebook", "instagram", "tiktok", "youtube", "x", "linkedin"]) {
      if (socialForm.elements[key]) socialForm.elements[key].value = data.socials?.[key] || "";
    }

    renderScoreboard(data.global_scoreboard, data.counts, data.modo_monetizacion);
    await renderActiveTab();
    if (notify) toast("Datos actualizados desde Cloudflare D1.");
  }

  function renderScoreboard(score, counts, modoDir) {
    const box = document.getElementById("global-scoreboard");
    clearNode(box);
    const items = [
      ["Total Global (Web + Tarjetas)", score.total_combined_visits || 0],
      ["Visitas Páginas Web", score.total_web_visits || 0],
      ["Visitas Tarjetas Virtuales", score.total_card_visits || 0],
      ["Descargas vCard", score.total_vcards || 0],
      ["Directorio (Modo Actual)", modoDir === "pago" ? "Suscripción / Pago" : "Gratuito"],
      ["Perfiles Externos Directorio", counts.external_count || 0],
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

  // Modal: Generar nueva tarjeta -> (1) Propias ilimitadas | (2) Prueba Gratuita 40 días sin NIP + QR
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
      el("label", { className: "field", text: "Modalidad (Enlace y QR)" }, [
        el("select", { name: "modality" }, [
          el("option", { value: "virtual", text: "Tarjeta Virtual (365 días)" }),
          el("option", { value: "web", text: "Página Web / Mini Sitio (365 días)" }),
          el("option", { value: "bundle_2x1_virtual", text: "Paquete Integral 2x1 (Web 365 + Virtual 395)" }),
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
              el("code", { text: p.public_url }),
              el("button", {
                className: "btn btn-sm",
                type: "button",
                text: "Copiar enlace",
                onClick: () => copyText(p.public_url, "Enlace público"),
              }),
              el("a", {
                className: "btn btn-sm btn-gold",
                href: p.qr_url,
                download: `qr-${p.slug}.svg`,
                text: "QR SVG",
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
      text: "Generar Invitación Prueba Gratuita 40 días (Sin NIP + QR)",
      onClick: async () => {
        try {
          const res = await api("/api/admin/generate/courtesy", {
            method: "POST",
            json: { label: "Prueba Gratuita 40 días (Paquete 2x1 / Virtual / Web)" },
          });
          clearNode(courtesyResult);
          courtesyResult.appendChild(
            el("div", { style: "margin-top:0.7rem; display:flex; flex-direction:column; gap:0.5rem;" }, [
              el("code", { text: res.invite_url }),
              el("div", { className: "row-wrap" }, [
                el("button", {
                  className: "btn btn-sm",
                  type: "button",
                  text: "Copiar enlace 40 días",
                  onClick: () => copyText(res.invite_url, "Prueba Gratuita 40 días"),
                }),
                el("a", {
                  className: "btn btn-sm btn-gold",
                  href: res.qr_endpoint,
                  download: `qr-cortesia-40d-${res.code}.svg`,
                  text: "Descargar QR SVG",
                }),
              ]),
              el("img", { src: res.qr_endpoint, alt: "QR Cortesía 40 días", style: "width:180px; border-radius:8px; background:#fff; padding:6px;" }),
            ])
          );
          toast("Enlace de prueba gratuita de 40 días generado.");
        } catch (e) {
          toast(e.message);
        }
      },
    });

    openModal("Generar nueva tarjeta (Enlaces y QR)", [
      el("h4", { style: "color:#d4af37;", text: "1) Tarjetas propias (ilimitadas sin NIP)" }),
      ownForm,
      ownResult,
      el("hr", { style: "border-color:rgba(212,175,55,0.25); margin:0.6rem 0;" }),
      el("h4", { style: "color:#86efac;", text: "2) Prueba gratuita / cortesía fija de 40 días sin NIP" }),
      courtesyBtn,
      courtesyResult,
    ]);
  }

  async function renderActiveTab() {
    const container = document.getElementById("tab-content");
    clearNode(container);
    container.appendChild(el("p", { style: "color:#a3a3ad;", text: "Cargando información desde Cloudflare D1..." }));

    try {
      if (STATE.activeTab === "directorio") {
        await renderDirectoryTab(container);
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

    return el("div", { className: "card", style: "background:#0a0a0d; margin-bottom:1rem;" }, [
      priceForm,
      el("div", { className: "row-wrap" }, [nipSelect, qtyInput, genNipBtn]),
      nipOut,
    ]);
  }

  // Pestañas 1 (Virtual), 2 (Páginas Web) y 3 (2x1 / Paquete Integral)
  async function renderProfilesTab(container, tab) {
    const [{ items }, nipsRes] = await Promise.all([
      api(`/api/admin/profiles?tab=${encodeURIComponent(tab)}`),
      api("/api/admin/nips"),
    ]);
    clearNode(container);

    const cfgMap = {
      virtual: ["virtual", "virtual_mxn", "virtual_usd", [["virtual", "NIP Tarjeta Virtual (365d)"]]],
      web: ["web", "web_mxn", "web_usd", [["web", "NIP Página Web (365d)"]]],
      bundle_2x1: [
        "bundle_2x1_virtual",
        "bundle_2x1_mxn",
        "bundle_2x1_usd",
        [["bundle_2x1_virtual", "NIP 2x1 (Web 365 + Virtual 395)"]],
      ],
    };
    const [mod, mxnK, usdK, nipOpts] = cfgMap[tab];
    container.appendChild(buildCommercialBar(mod, mxnK, usdK, nipOpts));

    if (tab === "bundle_2x1") {
      const p = STATE.summary.prices;
      const exclChk = el("input", { type: "checkbox", checked: p.promo_2x1_exclusive });
      const actChk = el("input", { type: "checkbox", checked: p.promo_2x1_active });
      const promo5dChk = el("input", { type: "checkbox", checked: p.promo_5d_discount_20_enabled !== false });
      const untilInput = el("input", { type: "date", value: p.promo_2x1_valid_until || "2029-12-31", style: "width:165px;" });
      container.appendChild(
        el("div", { className: "card", style: "background:#0e0e13; margin-bottom:1rem;" }, [
          el("div", { className: "row-wrap" }, [
            el("label", { className: "row-wrap" }, [actChk, el("span", { text: "Promoción 2x1 Activa" })]),
            el("label", { className: "row-wrap" }, [exclChk, el("span", { text: "Exclusividad Paquete 2x1" })]),
            el("label", { className: "row-wrap" }, [el("span", { text: "Vigente hasta:" }), untilInput]),
            el("label", { className: "row-wrap", style: "color:#f8e28c;" }, [
              promo5dChk,
              el("span", { text: "Promoción 20% descuento 2x1 (Primeros 5 días de prueba gratuita de 40 días)" }),
            ]),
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
                    promo_5d_discount_20_enabled: promo5dChk.checked,
                  },
                });
                toast("Reglas de Paquete Integral 2x1 y promoción 20% (5 días) actualizadas.");
                loadSummary(false);
              },
            }),
          ]),
        ])
      );
    }

    const tbody = el("tbody");
    if (items.length === 0) {
      tbody.appendChild(el("tr", {}, [el("td", { colspan: "6", text: "Sin registros todavía en esta pestaña." })]));
    } else {
      items.forEach((item) => {
        const badgeClass =
          item.status === "active"
            ? "badge-active"
            : item.status === "paused"
            ? "badge-paused"
            : "badge-suspended";

        const waUrl = item.phone_number
          ? `https://wa.me/${item.phone_country_code || "52"}${item.phone_number}`
          : null;

        tbody.appendChild(
          el("tr", {}, [
            el("td", {}, [
              el("strong", { text: item.public_alias || item.legal_full_name || "Sin nombre" }),
              el("div", { style: "font-size:0.78rem; color:#a3a3ad;", text: item.email }),
            ]),
            el("td", {}, [
              el("span", { className: `badge ${badgeClass}`, text: item.status }),
              el("div", {
                style: "font-size:0.75rem; color:#a3a3ad;",
                text: `${item.profile_type}${item.is_courtesy ? " (Prueba 40d)" : ""} • Strikes: ${item.strikes_count}/3`,
              }),
            ]),
            el("td", {}, [
              el("div", { className: "row-wrap" }, [
                el("a", { className: "btn btn-sm", href: item.public_url, target: "_blank", rel: "noopener", text: `/${item.slug}` }),
                el("button", { className: "btn btn-sm", type: "button", text: "Copiar", onClick: () => copyText(item.public_url, "Enlace") }),
                el("a", { className: "btn btn-sm btn-gold", href: `/api/admin/qr?url=${encodeURIComponent(item.public_url)}`, download: `qr-${item.slug}.svg`, text: "QR SVG" }),
              ]),
            ]),
            el("td", {}, [
              el("div", { text: `Visitas: ${item.total_visits}` }),
              el("small", { style: "color:#a3a3ad;", text: `vCard: ${item.vcard_downloads || 0}` }),
            ]),
            el("td", { text: formatDate(item.expires_at) }),
            el("td", {}, [
              el("div", { className: "row-wrap" }, [
                item.soft_delete_count > 0
                  ? el("button", { className: "btn btn-warn btn-sm", type: "button", text: `Respaldo (${item.soft_delete_count})`, onClick: () => openSoftDeleteBackupsModal(item) })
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
                    renderActiveTab();
                  },
                }),
                el("button", {
                  className: "btn btn-danger btn-sm",
                  type: "button",
                  text: "Suspender",
                  onClick: async () => {
                    await api(`/api/admin/profiles/${item.id}/action`, { method: "POST", json: { action: "suspend" } });
                    renderActiveTab();
                  },
                }),
                el("button", { className: "btn btn-danger btn-sm", type: "button", text: "Eliminar", onClick: () => confirmDeleteProfile(item) }),
              ]),
            ]),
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
              el("th", { text: "Enlace y Código QR" }),
              el("th", { text: "Métricas" }),
              el("th", { text: "Vencimiento" }),
              el("th", { text: "Controles" }),
            ]),
          ]),
          tbody,
        ]),
      ])
    );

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

  // PESTAÑA 4: DIRECTORIO (Monetización Global, Perfiles Internos, Alta Rápida Externos y 4 Banners por Categoría)
  async function renderDirectoryTab(container) {
    const data = await api("/api/admin/directory");
    clearNode(container);

    // 1. Control global de monetización (Gratuito vs Suscripción / Pago) sin borrar configuraciones individuales
    const modoSel = el("select", { style: "max-width:340px;" }, [
      el("option", { value: "gratuito", selected: data.config.modo_monetizacion !== "pago", text: "Modo Gratuito (clientes internos con estrellas activas aparecen automáticamente)" }),
      el("option", { value: "pago", selected: data.config.modo_monetizacion === "pago", text: "Modo Suscripción / Pago (solo perfiles con directorio_activo = 1 y vigencia activa)" }),
    ]);

    container.appendChild(
      el("div", { className: "card", style: "background:#0a0a0d; margin-bottom:1rem;" }, [
        el("h3", { className: "card-title", text: "Control Global de Monetización del Directorio (/directorio)" }),
        el("p", { style: "font-size:0.84rem; color:#a3a3ad; margin-bottom:0.7rem;", text: "Alternar entre Modo Gratuito y Modo Pago conserva intactas todas las vigencias y configuraciones individuales." }),
        el("div", { className: "row-wrap" }, [
          modoSel,
          el("button", {
            className: "btn btn-gold",
            type: "button",
            text: "Guardar Modo",
            onClick: async () => {
              await api("/api/admin/directory/config", { method: "PUT", json: { modo_monetizacion: modoSel.value } });
              toast(`Modo del Directorio actualizado a: ${modoSel.value.toUpperCase()}`);
              loadSummary(false);
            },
          }),
          el("a", { className: "btn btn-sm", href: `${STATE.summary.urls.public}/directorio`, target: "_blank", rel: "noopener", text: "Abrir /directorio" }),
        ]),
      ])
    );

    // 2. Alta rápida de clientes externos
    const extForm = el("form", { className: "card form-grid", style: "background:#0a0a0d; margin-bottom:1rem;" }, [
      el("h3", { className: "card-title", style: "grid-column:1/-1; margin:0;", text: "Alta Rápida de Cliente Externo en /directorio" }),
      el("label", { className: "field", text: "Nombre comercial *" }, [
        el("input", { name: "nombre_comercial", type: "text", required: true, placeholder: "Ej. Mariachi Sol de México" }),
      ]),
      el("label", { className: "field", text: "Categoría *" }, [
        el("select", { name: "categoria", required: true }, [
          el("option", { value: "Música y Entretenimiento", text: "Música y Entretenimiento" }),
          el("option", { value: "Profesionistas y Oficios", text: "Profesionistas y Oficios" }),
          el("option", { value: "Otro", text: "Otro" }),
        ]),
      ]),
      el("label", { className: "field", text: "Subcategoría (Filtro rápido)" }, [
        el("select", { name: "subcategoria" }, [
          el("option", { value: "", text: "-- Opcional --" }),
          el("option", { value: "Música", text: "Música" }),
          el("option", { value: "Entretenimiento", text: "Entretenimiento" }),
          el("option", { value: "Profesionistas", text: "Profesionistas" }),
          el("option", { value: "Oficios", text: "Oficios" }),
        ]),
      ]),
      el("label", { className: "field", text: "Especialidad / Oficio" }, [
        el("input", { name: "especialidad", type: "text", placeholder: "Ej. Grupos y Bandas, Electricista, Médico..." }),
      ]),
      el("label", { className: "field", text: "Estado de origen" }, [
        el("select", { name: "estado_origen" }, [
          el("option", { value: "", text: "-- Seleccionar Estado --" }),
          ...MX_STATES.map((st) => el("option", { value: st, text: st })),
        ]),
      ]),
      el("label", { className: "field", text: "Municipio (opcional — sin colonia)" }, [
        el("input", { name: "municipio", type: "text", placeholder: "Ej. Guadalajara" }),
      ]),
      el("label", { className: "field", text: "URL Externa (Sitio / Red del cliente) *" }, [
        el("input", { name: "url_externa", type: "url", required: true, placeholder: "https://ejemplo.com" }),
      ]),
      el("label", { className: "field", text: "WhatsApp del proveedor (opcional, sin +)" }, [
        el("input", { name: "whatsapp_number", type: "text", placeholder: "5512345678" }),
      ]),
      el("label", { className: "field", text: "Vigencia en Directorio" }, [
        el("input", { name: "vigencia_directorio", type: "date", value: new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10) }),
      ]),
      el("label", { className: "field", text: "Foto o Logo (<1 MB)" }, [
        el("input", { name: "photo_file", type: "file", accept: "image/webp,image/jpeg,image/png" }),
      ]),
      el("label", { className: "field", style: "grid-column:1/-1;", text: "Descripción breve (máx. 160 caracteres)" }, [
        el("input", { name: "descripcion", type: "text", maxlength: "160", placeholder: "Resumen breve de los servicios que ofrece..." }),
      ]),
      el("label", { className: "row-wrap" }, [
        el("input", { name: "destacado", type: "checkbox" }),
        el("span", { text: "Perfil Destacado (aparece primero)" }),
      ]),
      el("div", { style: "grid-column:1/-1;" }, [
        el("button", { className: "btn btn-gold", type: "submit", text: "Guardar Cliente Externo" }),
      ]),
    ]);

    extForm.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      try {
        const fd = new FormData();
        for (const k of ["nombre_comercial", "categoria", "subcategoria", "especialidad", "estado_origen", "municipio", "url_externa", "whatsapp_number", "vigencia_directorio", "descripcion"]) {
          fd.append(k, extForm.elements[k].value);
        }
        fd.append("destacado", extForm.elements.destacado.checked ? "1" : "0");
        const rawFile = extForm.elements.photo_file.files?.[0];
        if (rawFile) {
          const comp = await compressImageCanvas(rawFile, 1200);
          fd.append("file", comp);
        }
        await api("/api/admin/directory/external", { method: "POST", formData: fd });
        toast("Cliente externo agregado al Directorio Público.");
        renderActiveTab();
      } catch (e) {
        toast(e.message);
      }
    });
    container.appendChild(extForm);

    // 3. Gestión de perfiles internos y externos en el Directorio (búsqueda + edición en línea)
    const searchInput = el("input", { type: "text", placeholder: "Buscar por nombre, correo, categoría, estado o municipio...", style: "max-width:420px; margin-bottom:0.7rem;" });
    const tableWrap = el("div", { className: "table-wrap" });

    const renderDirRows = (query) => {
      clearNode(tableWrap);
      const q = (query || "").toLowerCase();
      const filtered = (data.profiles || []).filter((p) => {
        if (!q) return true;
        return `${p.public_alias || ""} ${p.legal_full_name || ""} ${p.email || ""} ${p.categoria || ""} ${p.estado_origen || ""} ${p.municipio || ""}`.toLowerCase().includes(q);
      });

      const tbody = el("tbody");
      filtered.forEach((p) => {
        const catSel = el("select", {}, [
          "Música y Entretenimiento",
          "Profesionistas y Oficios",
          "Otro",
        ].map((c) => el("option", { value: c, selected: p.categoria === c, text: c })));

        const subSel = el("select", {}, [
          ["", "--"],
          ["Música", "Música"],
          ["Entretenimiento", "Entretenimiento"],
          ["Profesionistas", "Profesionistas"],
          ["Oficios", "Oficios"],
        ].map(([v, t]) => el("option", { value: v, selected: (p.subcategoria || "") === v, text: t })));

        const espInp = el("input", { type: "text", value: p.especialidad || "", placeholder: "Especialidad/Oficio", style: "min-width:120px;" });
        const estSel = el("select", {}, [
          el("option", { value: "", text: "-- Estado --" }),
          ...MX_STATES.map((st) => el("option", { value: st, selected: p.estado_origen === st, text: st })),
        ]);
        const munInp = el("input", { type: "text", value: p.municipio || "", placeholder: "Municipio", style: "min-width:110px;" });
        const vigInp = el("input", { type: "date", value: (p.vigencia_directorio || "").slice(0, 10), style: "min-width:135px;" });
        const actChk = el("input", { type: "checkbox", checked: Number(p.directorio_activo) === 1 });
        const destChk = el("input", { type: "checkbox", checked: Number(p.destacado) === 1 });

        tbody.appendChild(
          el("tr", {}, [
            el("td", {}, [
              el("strong", { text: p.public_alias || p.legal_full_name || p.slug }),
              el("div", { style: "font-size:0.75rem; color:#a3a3ad;", text: `${p.tipo_perfil.toUpperCase()} • ${p.profile_type} • Estrellas: ${p.reviews_enabled ? "Sí" : "No"}` }),
            ]),
            el("td", {}, [catSel, el("div", { style: "margin-top:0.3rem;" }, [subSel]), el("div", { style: "margin-top:0.3rem;" }, [espInp])]),
            el("td", {}, [estSel, el("div", { style: "margin-top:0.3rem;" }, [munInp])]),
            el("td", {}, [
              el("label", { className: "row-wrap" }, [actChk, el("span", { text: "Activo" })]),
              el("label", { className: "row-wrap" }, [destChk, el("span", { text: "Destacado" })]),
              el("div", { style: "margin-top:0.3rem;" }, [vigInp]),
            ]),
            el("td", {}, [
              el("div", { className: "row-wrap" }, [
                el("button", {
                  className: "btn btn-gold btn-sm",
                  type: "button",
                  text: "Guardar",
                  onClick: async () => {
                    await api(`/api/admin/directory/profiles/${p.id}`, {
                      method: "PUT",
                      json: {
                        categoria: catSel.value,
                        subcategoria: subSel.value,
                        especialidad: espInp.value,
                        estado_origen: estSel.value,
                        municipio: munInp.value,
                        vigencia_directorio: vigInp.value,
                        directorio_activo: actChk.checked,
                        destacado: destChk.checked,
                      },
                    });
                    toast("Perfil actualizado en el Directorio.");
                  },
                }),
                p.tipo_perfil === "externo"
                  ? el("button", {
                      className: "btn btn-danger btn-sm",
                      type: "button",
                      text: "Eliminar",
                      onClick: async () => {
                        await api(`/api/admin/directory/external/${p.id}`, { method: "DELETE" });
                        toast("Cliente externo eliminado.");
                        renderActiveTab();
                      },
                    })
                  : null,
              ]),
            ]),
          ])
        );
      });

      tableWrap.appendChild(
        el("table", {}, [
          el("thead", {}, [
            el("tr", {}, [
              el("th", { text: "Perfil / Tipo" }),
              el("th", { text: "Categoría / Subcat. / Especialidad" }),
              el("th", { text: "Estado / Municipio" }),
              el("th", { text: "Visibilidad / Vigencia" }),
              el("th", { text: "Acción" }),
            ]),
          ]),
          tbody,
        ])
      );
    };

    searchInput.addEventListener("input", () => renderDirRows(searchInput.value));
    renderDirRows("");

    container.appendChild(
      el("div", { className: "card", style: "background:#0a0a0d; margin-bottom:1rem;" }, [
        el("h3", { className: "card-title", text: "Gestión de Perfiles Internos y Externos en /directorio" }),
        searchInput,
        tableWrap,
      ])
    );

    // 4. Banners publicitarios (800x200 px) independientes por categoría de Directorio
    container.appendChild(el("h3", { className: "card-title", text: "Banners Publicitarios de /directorio (800×200 px por Categoría)" }));
    const bannerGrid = el("div", { className: "global-controls-grid" });
    (data.banners || []).forEach((b) => {
      const form = el("form", { className: "card", style: "background:#0a0a0d; display:flex; flex-direction:column; gap:0.55rem;" }, [
        el("h4", { className: "card-title", style: "margin:0;", text: `Banner: ${b.categoria}` }),
        b.imagen_url
          ? el("img", { src: b.imagen_url, alt: b.categoria, className: "banner-preview" })
          : el("small", { style: "color:#a3a3ad;", text: "Sin imagen cargada aún." }),
        el("label", { className: "field", text: "URL destino" }, [
          el("input", { name: "enlace_destino", type: "url", value: b.enlace_destino || "", placeholder: "https://..." }),
        ]),
        el("label", { className: "field", text: "Vigencia (YYYY-MM-DD)" }, [
          el("input", { name: "vigencia", type: "date", value: (b.vigencia || "").slice(0, 10) }),
        ]),
        el("label", { className: "field", text: "Modo de respaldo al vencer o inactivo" }, [
          el("select", { name: "modo_respaldo" }, [
            el("option", { value: "digital_card", selected: b.modo_respaldo !== "oculto", text: "digital_card (Mostrar banner institucional DIGITAL CARD)" }),
            el("option", { value: "oculto", selected: b.modo_respaldo === "oculto", text: "oculto (Colapsar espacio sin dejar huecos)" }),
          ]),
        ]),
        el("label", { className: "row-wrap" }, [
          el("input", { name: "activo", type: "checkbox", checked: Number(b.activo) === 1 }),
          el("span", { text: "Banner Activo" }),
        ]),
        el("div", { className: "row-wrap" }, [
          el("button", { className: "btn btn-gold btn-sm", type: "submit", text: "Guardar Banner" }),
          el("label", { className: "btn btn-sm" }, [
            "Subir 800×200 (<1 MB)",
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
                await api(`/api/admin/directory/banners/${encodeURIComponent(b.categoria)}/image`, { method: "POST", formData: fd });
                toast(`Imagen de banner ${b.categoria} guardada.`);
                renderActiveTab();
              },
            }),
          ]),
        ]),
      ]);

      form.addEventListener("submit", async (ev) => {
        ev.preventDefault();
        const fd = new FormData(form);
        await api(`/api/admin/directory/banners/${encodeURIComponent(b.categoria)}`, {
          method: "PUT",
          json: {
            enlace_destino: fd.get("enlace_destino"),
            vigencia: fd.get("vigencia"),
            modo_respaldo: fd.get("modo_respaldo"),
            activo: form.elements.activo.checked,
          },
        });
        toast(`Banner ${b.categoria} actualizado.`);
      });

      bannerGrid.appendChild(form);
    });
    container.appendChild(bannerGrid);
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

  // PESTAÑA 5: ANUNCIOS GENERALES (4 Espacios 800x200 px)
  async function renderAdsTab(container) {
    const data = await api("/api/admin/ads");
    clearNode(container);

    const grid = el("div", { className: "global-controls-grid" });
    (data.slots || []).forEach((slot) => {
      const form = el("form", { className: "card", style: "background:#0a0a0d; display:flex; flex-direction:column; gap:0.6rem;" }, [
        el("h4", { className: "card-title", text: slot.placement }),
        slot.image_r2_key
          ? el("img", { src: `/media/${encodeURIComponent(slot.image_r2_key)}`, alt: slot.placement, className: "banner-preview" })
          : el("small", { style: "color:#a3a3ad;", text: "Sin patrocinador activo." }),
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
  }

  // PESTAÑA 6: GOBERNANZA, PASARELAS (PayPal / Mercado Pago / Stripe con visibilidad condicional), DENUNCIAS Y LEGALES
  async function renderGovernanceTab(container) {
    const [complaintsRes, profRes] = await Promise.all([
      api("/api/admin/complaints"),
      api("/api/admin/profanity"),
    ]);
    clearNode(container);

    const gw = STATE.summary.gateways;
    const gwForm = el("form", { className: "card form-grid", style: "background:#0a0a0d; margin-bottom:1rem;" }, [
      el("h4", { className: "card-title", style: "grid-column:1/-1; margin:0;", text: "Pasarelas de Pago de la Plataforma (Ocultas en portada/cliente si están desactivadas o vacías)" }),
      el("label", { className: "field", text: "Usuario PayPal.me" }, [
        el("input", { name: "paypal_me_handle", type: "text", value: gw.paypal_me_handle || "", placeholder: "ej. waltermediastudio" }),
      ]),
      el("label", { className: "field", text: "Correo PayPal Negocio" }, [
        el("input", { name: "paypal_business_email", type: "email", value: gw.paypal_business_email || "" }),
      ]),
      el("label", { className: "field", text: "Enlace de cobro Mercado Pago (MX)" }, [
        el("input", { name: "mercadopago_link", type: "url", value: gw.mercadopago_link || "", placeholder: "https://mpago.la/..." }),
      ]),
      el("label", { className: "field", text: "Enlace de cobro Stripe (Internacional)" }, [
        el("input", { name: "stripe_link", type: "url", value: gw.stripe_link || "", placeholder: "https://buy.stripe.com/..." }),
      ]),
      el("label", { className: "field", style: "grid-column:1/-1;", text: "Leyenda conversión divisa PayPal (USD)" }, [
        el("textarea", { name: "paypal_currency_note", rows: "2", text: gw.paypal_currency_note || "" }),
      ]),
      el("label", { className: "row-wrap" }, [
        el("input", { name: "paypal_active", type: "checkbox", checked: Boolean(gw.paypal_active) }),
        el("span", { text: "Activar PayPal" }),
      ]),
      el("label", { className: "row-wrap" }, [
        el("input", { name: "mercadopago_enabled", type: "checkbox", checked: Boolean(gw.mercadopago_enabled) }),
        el("span", { text: "Activar Mercado Pago" }),
      ]),
      el("label", { className: "row-wrap" }, [
        el("input", { name: "stripe_enabled", type: "checkbox", checked: Boolean(gw.stripe_enabled) }),
        el("span", { text: "Activar Stripe" }),
      ]),
      el("div", { style: "grid-column:1/-1;" }, [
        el("button", { className: "btn btn-gold", type: "submit", text: "Guardar" }),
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
          mercadopago_link: fd.get("mercadopago_link"),
          stripe_link: fd.get("stripe_link"),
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
              el("button", { className: "btn btn-sm", type: "button", text: "Descartar", onClick: async () => { await api(`/api/admin/complaints/${c.id}/resolve`, { method: "POST", json: { status: "dismissed" } }); renderActiveTab(); } }),
              el("button", { className: "btn btn-warn btn-sm", type: "button", text: "+1 Strike Grave", onClick: async () => { await api(`/api/admin/complaints/${c.id}/resolve`, { method: "POST", json: { status: "strike_applied", admin_notes: "Strike validado por administrador" } }); toast("Strike aplicado manualmente."); renderActiveTab(); } }),
              el("button", { className: "btn btn-danger btn-sm", type: "button", text: "Suspender Cuenta", onClick: async () => { await api(`/api/admin/users/${c.user_id}/strike`, { method: "POST", json: { suspend: true, reason: c.reason } }); toast("Cuenta suspendida."); renderActiveTab(); } }),
            ]),
          ])
        );
      });
    }
    container.appendChild(compBox);

    container.appendChild(el("h4", { className: "card-title", text: "Lista Negra de Palabras (Filtro Síncrono Sin IA en D1)" }));
    const wordInput = el("input", { type: "text", placeholder: "Agregar palabra o grosería regional...", style: "width:260px;" });
    const addWordBtn = el("button", {
      className: "btn btn-gold btn-sm",
      type: "button",
      text: "Agregar",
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

    const lt = STATE.summary.legal_texts || {};
    const legalForm = el("form", { className: "card", style: "background:#0a0a0d; display:flex; flex-direction:column; gap:0.7rem;" }, [
      el("h4", { className: "card-title", text: "Editor de Textos Legales (4 Casillas Obligatorias y Publicidad)" }),
      el("label", { className: "field", text: "1) Términos de Servicio y Condiciones de Suscripción" }, [el("textarea", { name: "terms_service", rows: "3", text: lt.terms_service || "" })]),
      el("label", { className: "field", text: "2) Política de Retención y Respaldo" }, [el("textarea", { name: "retention_backup", rows: "3", text: lt.retention_backup || "" })]),
      el("label", { className: "field", text: "3) Aviso de Privacidad (LFPDPPP)" }, [el("textarea", { name: "privacy_lfpdppp", rows: "3", text: lt.privacy_lfpdppp || "" })]),
      el("label", { className: "field", text: "4) Uso Lícito y Deslinde Total de Responsabilidad" }, [el("textarea", { name: "lawful_use_disclaimer", rows: "4", text: lt.lawful_use_disclaimer || "" })]),
      el("label", { className: "field", text: "Términos y Condiciones de Publicidad" }, [el("textarea", { name: "ads_terms", rows: "2", text: lt.ads_terms || "" })]),
      el("div", {}, [el("button", { className: "btn btn-gold btn-sm", type: "submit", text: "Guardar Textos Legales" })]),
    ]);
    legalForm.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const fd = new FormData(legalForm);
      await api("/api/admin/settings/content", { method: "PUT", json: { legal_texts: Object.fromEntries(fd.entries()) } });
      toast("Textos legales actualizados en Cloudflare D1.");
      loadSummary(false);
    });
    container.appendChild(legalForm);
  }

  boot().catch((e) => toast(e.message));
})();
