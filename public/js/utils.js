// Utilidades seguras anti-XSS (PROHIBIDO innerHTML) + compresión HTML5 Canvas < 1 MB
window.DCUtils = (() => {
  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "className") node.className = String(v);
      else if (k === "text") node.textContent = String(v);
      else if (k.startsWith("on") && typeof v === "function") {
        node.addEventListener(k.slice(2).toLowerCase(), v);
      } else if (k === "dataset" && typeof v === "object") {
        for (const [dk, dv] of Object.entries(v)) node.dataset[dk] = String(dv);
      } else if (v === true) {
        node.setAttribute(k, "");
      } else {
        node.setAttribute(k, String(v));
      }
    }
    const list = Array.isArray(children) ? children : [children];
    for (const child of list) {
      if (child === null || child === undefined || child === false) continue;
      if (typeof child === "string" || typeof child === "number") {
        node.appendChild(document.createTextNode(String(child)));
      } else {
        node.appendChild(child);
      }
    }
    return node;
  }

  function clearNode(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function toast(message) {
    const box = document.getElementById("toast");
    if (!box) return;
    box.textContent = message;
    box.hidden = false;
    clearTimeout(box._timer);
    box._timer = setTimeout(() => {
      box.hidden = true;
    }, 3600);
  }

  async function api(path, options = {}) {
    const init = {
      method: options.method || "GET",
      credentials: "include",
      headers: options.headers || {},
    };
    if (options.json !== undefined) {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(options.json);
    } else if (options.formData) {
      init.body = options.formData;
    }
    const res = await fetch(path, init);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Error HTTP ${res.status}`);
    }
    return data;
  }

  async function copyText(text, label = "Enlace copiado") {
    try {
      await navigator.clipboard.writeText(text);
      toast(`${label}: ${text}`);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      toast(`${label}: ${text}`);
    }
  }

  // Comprime cualquier imagen en navegador vía HTML5 Canvas (máx 1200x1200 px, estricto < 1 MB)
  async function compressImageCanvas(file, maxSide = 1200, maxBytes = 1000000) {
    const allowed = ["image/jpeg", "image/png", "image/webp"];
    if (!allowed.includes(file.type)) {
      throw new Error("Solo se permiten imágenes JPG, PNG o WebP (prohibido PDF o video).");
    }
    const bitmap = await createImageBitmap(file);
    let { width, height } = bitmap;
    if (width > maxSide || height > maxSide) {
      const ratio = Math.min(maxSide / width, maxSide / height);
      width = Math.round(width * ratio);
      height = Math.round(height * ratio);
    }
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();

    let quality = 0.86;
    let blob = null;
    while (quality >= 0.4) {
      blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/webp", quality));
      if (blob && blob.size < maxBytes) break;
      quality -= 0.1;
    }
    if (!blob || blob.size >= 1048576) {
      throw new Error("No se pudo comprimir la imagen por debajo de 1 MB.");
    }
    return new File([blob], `img-${Date.now()}.webp`, { type: "image/webp" });
  }

  function formatDate(iso) {
    if (!iso) return "—";
    try {
      return new Date(iso).toLocaleDateString("es-MX", { year: "numeric", month: "short", day: "numeric" });
    } catch {
      return iso;
    }
  }

  return { el, clearNode, toast, api, copyText, compressImageCanvas, formatDate };
})();
