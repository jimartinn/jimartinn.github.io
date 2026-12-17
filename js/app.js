/* ==========================================================================
   APP PRINCIPAL — SITIO ACADÉMICO DR. JUAN IGNACIO MARTIN NEIRA
   - Navegación por pestañas sin scroll largo (#inicio, #pdec, #publicaciones, etc.)
   - Publicaciones divididas en 2 bloques: Papers PDEC y Otros Papers
   - Docencia con sección de Clases y Recursos Abiertos
   - Charlas con visualización embebida de Genially / YouTube
   - Métricas sincronizadas desde data/publicaciones_auto.json (Google Scholar)
   ========================================================================== */

const SCHOLAR_ID = "F5uwipkAAAAJ";
const VALID_PAGES = new Set(["inicio", "pdec", "publicaciones", "proyectos", "docencia", "vinculacion", "biografia"]);

const state = {
  currentPage: "inicio",
  allPubs: [],
  pdecPubs: [],
  otrosPubs: [],
  metrics: null,
  divisionMode: "both", // both | pdec | otros
  searchQuery: "",
  sortBy: "year_desc",
  manualData: null,
  quartilesMap: {},
  activeVcmTab: "charlas",
  chartsRendered: false
};

function showToast(msg) {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(window.__toastTimer);
  window.__toastTimer = setTimeout(() => el.classList.remove("show"), 2800);
}

function cleanSelfName(name) {
  return (name || "").replace(/Mart[íi]n/gi, "Martin");
}

function normalizeTitle(t) {
  return (t || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]/g, "");
}

function isPdecPaper(pub, manualOverrides = {}) {
  const norm = normalizeTitle(pub.title);
  const forcePdec = (manualOverrides.forzar_pdec || []).map(normalizeTitle);
  const forceOtros = (manualOverrides.forzar_otros || []).map(normalizeTitle);

  if (forcePdec.some(k => k && norm.includes(k))) return true;
  if (forceOtros.some(k => k && norm.includes(k))) return false;
  if (Array.isArray(pub.lines) && pub.lines.includes("PDEC")) return true;

  const text = `${pub.title || ""} ${pub.venue || ""} ${(pub.keywords || []).join(" ")}`.toLowerCase();
  return /(deport|sport|fútbol|futbol|football|lesion|injur|atlet|olymp|olímpic|olimpic|mundial|world cup|roja|pdec|coquimbo|serena|soccer|seleccion|selección|generación dorada|generacion dorada|hinch|fan|estadio|fifa|tenis|hockey|básquet|basquet|voleibol)/i.test(text);
}

function classifyLines(pub, manualOverrides = {}) {
  const text = `${pub.title || ""} ${pub.venue || ""} ${(pub.keywords || []).join(" ")}`.toLowerCase();
  const lines = [];
  if (isPdecPaper(pub, manualOverrides)) {
    lines.push("PDEC");
  }
  if (/(cienc|scien|divulg|salud|health|medic|clim|astronom|explora|chilesaurus|desinform|disinform|covid|vacun|lenguaje claro)/i.test(text)) {
    lines.push("Comunicación Científica");
  }
  if (/(tiktok|instagram|red|social media|digital|streaming|videojueg|game|inteligencia artificial|runway|tv|televisi|plataform|audience|audiencia)/i.test(text)) {
    lines.push("Ecosistemas Digitales");
  }
  return lines.length ? lines : ["Comunicación Científica"];
}

function lookupQuartile(venue) {
  if (!venue) return null;
  const norm = venue.toLowerCase().trim();
  for (const [k, v] of Object.entries(state.quartilesMap)) {
    if (norm.includes(k.toLowerCase()) || k.toLowerCase().includes(norm)) {
      return v;
    }
  }
  return null;
}

function formatAPA(pub) {
  const authors = (pub.authors && pub.authors.length)
    ? pub.authors.map(cleanSelfName).join(", ")
    : "Martin-Neira, J. I.";
  const year = pub.year ? `(${pub.year})` : "(s.f.)";
  const venue = pub.venue ? ` ${pub.venue}.` : "";
  const url = pub.url ? ` ${pub.url}` : "";
  return `${authors} ${year}. ${pub.title}.${venue}${url}`;
}

function buildEmbedUrl(rawUrl) {
  if (!rawUrl || !rawUrl.trim()) return null;
  const url = rawUrl.trim();

  // Genially directo (view.genially.com o view.genial.ly)
  if (/genial\.ly|genially\.com/i.test(url)) {
    return url;
  }
  // YouTube
  const ytMatch = url.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/)([A-Za-z0-9_-]{11})/);
  if (ytMatch) {
    return `https://www.youtube.com/embed/${ytMatch[1]}`;
  }
  // Google Slides / Drive preview
  if (/docs\.google\.com\/presentation/i.test(url)) {
    return url.replace(/\/(edit|view).*$/, "/embed?start=false&loop=false&delayms=5000");
  }
  if (/drive\.google\.com\/file\/d\/([^/]+)/i.test(url)) {
    const m = url.match(/drive\.google\.com\/file\/d\/([^/]+)/i);
    return `https://drive.google.com/file/d/${m[1]}/preview`;
  }
  return null;
}

async function fetchJsonSafe(path) {
  try {
    const bust = `${path}?t=${Date.now()}`;
    const res = await fetch(bust, { cache: "no-store" });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

/* ==========================================================================
   NAVEGACIÓN POR PESTAÑAS (SIN SCROLL LARGO)
   ========================================================================== */
function switchPage(pageId, pushHash = true) {
  const target = VALID_PAGES.has(pageId) ? pageId : "inicio";
  state.currentPage = target;

  document.querySelectorAll(".page-view").forEach(view => {
    view.classList.toggle("active", view.dataset.page === target);
  });

  document.querySelectorAll(".site-nav .nav-link").forEach(link => {
    link.classList.toggle("active", link.dataset.pageLink === target);
  });

  // Cerrar menú móvil si estaba abierto
  const nav = document.getElementById("siteNav");
  const toggle = document.getElementById("navToggle");
  if (nav) nav.classList.remove("open");
  if (toggle) toggle.setAttribute("aria-expanded", "false");

  if (pushHash && window.location.hash !== `#${target}`) {
    history.replaceState(null, "", `#${target}`);
  }

  window.scrollTo({ top: 0, behavior: "instant" });

  // Reajustar gráficos Plotly si está visible el observatorio
  if (target === "publicaciones" && state.metrics) {
    const obsPanel = document.getElementById("pubview-observatorio");
    if (obsPanel && obsPanel.classList.contains("active")) {
      renderOrResizeCharts();
    }
  }
}

function renderOrResizeCharts() {
  if (!state.metrics) return;
  if (!state.chartsRendered) {
    window.Bibliometria.renderAll(state.metrics);
    state.chartsRendered = true;
  } else {
    setTimeout(() => window.dispatchEvent(new Event("resize")), 60);
  }
}

/* ==========================================================================
   PUBLICACIONES EN DOS DIVISIONES (PDEC vs OTROS PAPERS)
   ========================================================================== */
function mergePublications(autoPubs, manualPubs, manualOverrides) {
  const map = new Map();

  autoPubs.forEach(p => {
    const key = normalizeTitle(p.title);
    const qInfo = lookupQuartile(p.venue);
    const item = {
      ...p,
      authors: (p.authors || ["Juan Ignacio Martin Neira"]).map(cleanSelfName),
      indexation: p.indexation || qInfo?.indexation || p.type || "Google Scholar",
      quartile: p.quartile || qInfo?.quartile || ""
    };
    item.isPdec = isPdecPaper(item, manualOverrides);
    item.lines = classifyLines(item, manualOverrides);
    map.set(key, item);
  });

  (manualPubs || []).forEach(m => {
    const key = normalizeTitle(m.title);
    if (map.has(key)) {
      const existing = map.get(key);
      const merged = {
        ...existing,
        ...m,
        authors: (m.authors || existing.authors || ["Juan Ignacio Martin Neira"]).map(cleanSelfName),
        citations: Math.max(Number(existing.citations || 0), Number(m.citations || 0))
      };
      merged.isPdec = isPdecPaper(merged, manualOverrides);
      merged.lines = (m.lines && m.lines.length) ? m.lines : classifyLines(merged, manualOverrides);
      map.set(key, merged);
    } else {
      const item = {
        citations: 0,
        authors: ["Juan Ignacio Martin Neira"],
        keywords: [],
        ...m
      };
      item.authors = item.authors.map(cleanSelfName);
      item.isPdec = isPdecPaper(item, manualOverrides);
      item.lines = (m.lines && m.lines.length) ? m.lines : classifyLines(item, manualOverrides);
      map.set(key, item);
    }
  });

  // Excluir elementos marcados explícitamente como divulgación/VcM
  const excludeList = (manualOverrides.excluir_de_publicaciones || []).map(normalizeTitle);

  return Array.from(map.values())
    .filter(p => !excludeList.some(ex => ex && normalizeTitle(p.title).includes(ex)))
    .sort((a, b) => (b.year || 0) - (a.year || 0));
}

function sortAndFilterList(list) {
  const q = normalizeTitle(state.searchQuery);
  const filtered = list.filter(p => {
    if (!q) return true;
    const hay = normalizeTitle(`${p.title} ${p.venue} ${p.year} ${(p.authors || []).join(" ")}`);
    return hay.includes(q);
  });

  if (state.sortBy === "year_desc") {
    filtered.sort((a, b) => (b.year || 0) - (a.year || 0) || (b.citations || 0) - (a.citations || 0));
  } else if (state.sortBy === "cites_desc") {
    filtered.sort((a, b) => (b.citations || 0) - (a.citations || 0) || (b.year || 0) - (a.year || 0));
  } else if (state.sortBy === "title_asc") {
    filtered.sort((a, b) => (a.title || "").localeCompare(b.title || "", "es"));
  }
  return filtered;
}

function renderPubRows(tbodyId, list, emptyMsg) {
  const tbody = document.getElementById(tbodyId);
  if (!tbody) return;

  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="loading-cell">${emptyMsg}</td></tr>`;
    return;
  }

  tbody.innerHTML = list.map((p, idx) => {
    const tagsHtml = (p.lines || []).map(l =>
      `<span class="tag-chip ${l === "PDEC" ? "tag-pdec" : ""}">${l}</span>`
    ).join("");

    const quartileHtml = p.quartile ? `<br><span class="badge-quartile">${p.quartile}</span>` : "";
    const linkBtn = p.url
      ? `<a href="${p.url}" target="_blank" rel="noopener" class="action-btn">Ver <i class="ph ph-arrow-up-right"></i></a>`
      : "";

    return `
      <tr>
        <td>
          <span class="pub-title">${p.title}</span>
          <span class="pub-authors">${(p.authors || []).join(", ")}</span>
          <div class="pub-tags">${tagsHtml}</div>
        </td>
        <td>${p.venue || "—"}</td>
        <td><strong>${p.year || "—"}</strong></td>
        <td>
          <span class="badge-index">${p.indexation || p.type || "Google Scholar"}</span>
          ${quartileHtml}
        </td>
        <td><span class="cite-count">${p.citations ?? 0}</span></td>
        <td>
          <div class="pub-actions">
            ${linkBtn}
            <button type="button" class="action-btn btn-apa" data-tbody="${tbodyId}" data-idx="${idx}" title="Copiar referencia en formato APA">
              <i class="ph ph-quotes"></i> APA
            </button>
          </div>
        </td>
      </tr>
    `;
  }).join("");

  tbody.querySelectorAll(".btn-apa").forEach(btn => {
    btn.addEventListener("click", () => {
      const pub = list[Number(btn.dataset.idx)];
      if (!pub) return;
      navigator.clipboard.writeText(formatAPA(pub))
        .then(() => showToast("Referencia APA copiada al portapapeles"))
        .catch(() => showToast("No se pudo copiar automáticamente"));
    });
  });
}

function renderPubDivisions() {
  const pdecFiltered = sortAndFilterList(state.pdecPubs);
  const otrosFiltered = sortAndFilterList(state.otrosPubs);

  const setTxt = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
  };

  setTxt("countBadgePdec", state.pdecPubs.length);
  setTxt("countBadgeOtros", state.otrosPubs.length);
  setTxt("pdecTableCount", `${pdecFiltered.length} publicación(es)`);
  setTxt("otrosTableCount", `${otrosFiltered.length} publicación(es)`);

  renderPubRows("pubsTablePdec", pdecFiltered, "No se encontraron papers PDEC con esa búsqueda.");
  renderPubRows("pubsTableOtros", otrosFiltered, "No se encontraron otros papers con esa búsqueda.");

  const boxPdec = document.getElementById("divisionBoxPdec");
  const boxOtros = document.getElementById("divisionBoxOtros");
  if (boxPdec) boxPdec.style.display = (state.divisionMode === "both" || state.divisionMode === "pdec") ? "block" : "none";
  if (boxOtros) boxOtros.style.display = (state.divisionMode === "both" || state.divisionMode === "otros") ? "block" : "none";
}

function updateKPIs(metrics, authorSummary, sourceLabel, updatedAt) {
  const totalPubs = metrics.totalPubs;
  const totalCites = authorSummary?.cited_by_count != null
    ? Number(authorSummary.cited_by_count)
    : metrics.totalCites;
  const hIndex = authorSummary?.h_index != null ? authorSummary.h_index : metrics.hIndex;
  const coauthorsCount = metrics.coauthors.length;

  const setTxt = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
  };

  setTxt("heroPubs", totalPubs);
  setTxt("heroCites", totalCites);
  setTxt("heroHindex", hIndex);
  setTxt("heroCoauthors", coauthorsCount);
  setTxt("heroSyncBadge", sourceLabel);

  setTxt("kpiTotalPubs", totalPubs);
  setTxt("kpiSplitMeta", `${state.pdecPubs.length} PDEC · ${state.otrosPubs.length} otros papers`);
  setTxt("kpiTotalCites", totalCites);
  setTxt("kpiAvgCites", `Promedio: ${metrics.avgCites} citas/publicación`);
  setTxt("kpiHindex", hIndex);
  setTxt("kpiI10", authorSummary?.i10_index != null ? `Índice i10: ${authorSummary.i10_index}` : "Impacto académico");
  setTxt("kpiCoauthors", coauthorsCount);

  setTxt("syncStatusTitle", sourceLabel);
  if (updatedAt) {
    const d = new Date(updatedAt);
    const fmt = isNaN(d.getTime())
      ? updatedAt
      : d.toLocaleDateString("es-CL", { day: "2-digit", month: "short", year: "numeric" });
    setTxt("syncStatusDate", `Actualizado: ${fmt} · Google Scholar (${SCHOLAR_ID})`);
  }
}

/* ==========================================================================
   RENDER DE SECCIONES EDITORIALES (PROYECTOS, DOCENCIA, CLASES, CHARLAS, VCM)
   ========================================================================== */
function renderManualSections(data) {
  if (!data) return;

  // Correo y redes sociales adicionales
  const email = data.contacto?.email || "jmartin@uandes.cl";
  const homeEmailPill = document.getElementById("homeEmailPill");
  if (homeEmailPill) {
    homeEmailPill.href = `mailto:${email}`;
    homeEmailPill.innerHTML = `<i class="ph ph-envelope-simple"></i> ${email}`;
  }
  const bioEmailBtn = document.getElementById("bioEmailBtn");
  const bioEmailText = document.getElementById("bioEmailText");
  if (bioEmailBtn) bioEmailBtn.href = `mailto:${email}`;
  if (bioEmailText) bioEmailText.textContent = email;

  // Redes sociales extra en el Home (Instagram, X, TikTok, etc. si el usuario las llena)
  const homeSocial = document.getElementById("homeSocialLinks");
  if (homeSocial && Array.isArray(data.contacto?.redes_sociales)) {
    homeSocial.querySelectorAll(".extra-social-pill").forEach(el => el.remove());
    data.contacto.redes_sociales.forEach(rs => {
      if (!rs.url || !rs.nombre) return;
      const a = document.createElement("a");
      a.href = rs.url;
      a.target = "_blank";
      a.rel = "noopener";
      a.className = "profile-pill extra-social-pill";
      a.innerHTML = `<span class="pill-dot social"></span> ${rs.nombre}`;
      homeSocial.insertBefore(a, homeEmailPill);
    });
  }

  // Proyectos
  const projBox = document.getElementById("projectsContainer");
  if (projBox && Array.isArray(data.proyectos)) {
    projBox.innerHTML = data.proyectos.map(pr => `
      <article class="editorial-card">
        <div class="card-meta-row">
          <span class="status-badge ${pr.estado === "En curso" ? "status-active" : "status-historic"}">${pr.estado}</span>
          <span class="card-year">${pr.periodo}</span>
        </div>
        <h3>${pr.titulo}</h3>
        <p>${pr.descripcion}</p>
        ${pr.institucion ? `<span class="card-year"><i class="ph ph-buildings"></i> ${pr.institucion}</span>` : ""}
      </article>
    `).join("");
  }

  // Docencia — Cursos
  const teachBox = document.getElementById("teachingContainer");
  if (teachBox && Array.isArray(data.docencia)) {
    teachBox.innerHTML = data.docencia.map(d => `
      <article class="editorial-card">
        <div class="card-meta-row">
          <span class="status-badge ${d.nivel === "Postgrado" ? "status-press" : "status-active"}">${d.nivel}</span>
          <span class="card-year">${d.institucion}</span>
        </div>
        <h3>${d.curso}</h3>
        <p>${d.descripcion}</p>
      </article>
    `).join("");
  }

  // Docencia — Clases y Recursos Abiertos (con soporte Genially / PDF / Video)
  const classesBox = document.getElementById("classesContainer");
  if (classesBox && Array.isArray(data.clases_destacadas)) {
    classesBox.innerHTML = data.clases_destacadas.map(cl => {
      const embedUrl = buildEmbedUrl(cl.embed_url || cl.url);
      const mediaHtml = embedUrl
        ? `<div class="embed-frame-wrap">
             <iframe src="${embedUrl}" title="${cl.titulo}" loading="lazy" allowfullscreen="true" allow="fullscreen"></iframe>
           </div>`
        : (!cl.url
          ? `<div class="embed-placeholder">
               <i class="ph ph-presentation-chart"></i>
               <span>Espacio listo para tu clase: pega el enlace de <strong>Genially</strong> o <strong>PDF</strong> en <code>clases_destacadas</code> dentro de <code>data/manual_extra.json</code>.</span>
             </div>`
          : "");

      const linkBtn = cl.url
        ? `<a href="${cl.url}" target="_blank" rel="noopener" class="btn btn-secondary btn-sm">
             <i class="ph ph-arrow-square-out"></i> Abrir material de clase
           </a>`
        : "";

      return `
        <article class="editorial-card">
          <div class="card-meta-row">
            <span class="status-badge status-active">${cl.curso || "Clase abierta"}</span>
            <span class="card-year">${cl.fecha || ""}</span>
          </div>
          <h3>${cl.titulo}</h3>
          <p>${cl.descripcion || ""}</p>
          ${mediaHtml}
          <div class="card-footer-actions">
            ${linkBtn}
            ${cl.formato ? `<span class="card-year"><i class="ph ph-file-text"></i> ${cl.formato}</span>` : ""}
          </div>
        </article>
      `;
    }).join("");
  }

  // Redes colaborativas (en Biografía)
  const partBox = document.getElementById("partnersContainer");
  if (partBox && Array.isArray(data.redes_colaborativas)) {
    partBox.innerHTML = data.redes_colaborativas.map(r => `
      <div class="partner-item">
        <strong>${r.nombre}</strong>
        <span>${r.rol}</span>
      </div>
    `).join("");
  }

  renderVcmTab(state.activeVcmTab);
}

function renderVcmTab(tabKey) {
  state.activeVcmTab = tabKey;
  const box = document.getElementById("vcmContainer");
  const items = state.manualData?.vinculacion?.[tabKey] || [];
  if (!box) return;

  if (tabKey === "charlas") {
    box.className = "embed-cards-grid";
    box.innerHTML = items.map(item => {
      const embedUrl = buildEmbedUrl(item.genially_url || item.embed_url || item.url);
      const embedBlock = embedUrl
        ? `<div class="embed-frame-wrap">
             <iframe src="${embedUrl}" title="${item.titulo}" loading="lazy" allowfullscreen="true" allow="fullscreen"></iframe>
           </div>`
        : `<div class="embed-placeholder">
             <i class="ph ph-presentation"></i>
             <span>Pega tu enlace de <strong>Genially</strong> en <code>genially_url</code> (en <code>data/manual_extra.json</code>) para que la presentación se vea interactiva aquí mismo.</span>
           </div>`;

      const openUrl = item.genially_url || item.embed_url || item.url;
      return `
        <article class="editorial-card">
          <div class="card-meta-row">
            <span class="status-badge status-press">${item.tipo}</span>
            <span class="card-year">${item.fecha}</span>
          </div>
          <h3>${item.titulo}</h3>
          <p>${item.detalle}</p>
          ${embedBlock}
          <div class="card-footer-actions">
            ${openUrl ? `<a href="${openUrl}" target="_blank" rel="noopener" class="card-footer-link">Abrir presentación en pantalla completa <i class="ph ph-arrow-up-right"></i></a>` : ""}
          </div>
        </article>
      `;
    }).join("");
    return;
  }

  box.className = "vcm-grid";
  box.innerHTML = items.map(item => `
    <article class="editorial-card">
      <div class="card-meta-row">
        <span class="status-badge status-press">${item.tipo}</span>
        <span class="card-year">${item.fecha}</span>
      </div>
      <h3>${item.titulo}</h3>
      <p>${item.detalle}</p>
      <div class="card-footer-actions">
        ${item.url ? `<a href="${item.url}" target="_blank" rel="noopener" class="card-footer-link">Ver publicación / enlace <i class="ph ph-arrow-up-right"></i></a>` : ""}
      </div>
    </article>
  `).join("");
}

/* ==========================================================================
   CARGA DE DATOS
   ========================================================================== */
async function hydrateData(notify = false) {
  const [manualData, quartilesData, autoData] = await Promise.all([
    fetchJsonSafe("data/manual_extra.json"),
    fetchJsonSafe("data/cuartiles_revistas.json"),
    fetchJsonSafe("data/publicaciones_auto.json")
  ]);

  state.manualData = manualData;
  state.quartilesMap = quartilesData || {};
  renderManualSections(manualData);

  const autoPubs = Array.isArray(autoData?.publications) ? autoData.publications : [];
  const manualPubs = manualData?.publicaciones_adicionales || [];
  const manualOverrides = manualData?.clasificacion_papers || {};

  state.allPubs = mergePublications(autoPubs, manualPubs, manualOverrides);
  state.pdecPubs = state.allPubs.filter(p => p.isPdec);
  state.otrosPubs = state.allPubs.filter(p => !p.isPdec);
  state.metrics = window.Bibliometria.computeBibliometrics(state.allPubs);
  state.chartsRendered = false;

  const label = autoPubs.length > 0
    ? (autoData?.source_label || "Auto-actualizado · Google Scholar")
    : "Pendiente: ejecuta el workflow en Actions";

  updateKPIs(
    state.metrics,
    autoData?.author_summary,
    label,
    autoData?.updated_at
  );

  renderPubDivisions();

  if (state.currentPage === "publicaciones") {
    const obsPanel = document.getElementById("pubview-observatorio");
    if (obsPanel && obsPanel.classList.contains("active")) {
      renderOrResizeCharts();
    }
  }

  if (notify) {
    showToast("Métricas de Google Scholar actualizadas");
  }
}

/* ==========================================================================
   EVENTOS E INTERACCIONES
   ========================================================================== */
function setupInteractions() {
  const y = document.getElementById("currentYear");
  if (y) y.textContent = new Date().getFullYear();

  // Enlaces de navegación entre pestañas (en header, home y cruces internos)
  document.addEventListener("click", e => {
    const link = e.target.closest("[data-page-link]");
    if (!link) return;
    e.preventDefault();
    switchPage(link.dataset.pageLink, true);
  });

  window.addEventListener("hashchange", () => {
    const hash = window.location.hash.replace("#", "").trim();
    if (VALID_PAGES.has(hash)) {
      switchPage(hash, false);
    }
  });

  // Menú móvil
  const navToggle = document.getElementById("navToggle");
  const siteNav = document.getElementById("siteNav");
  if (navToggle && siteNav) {
    navToggle.addEventListener("click", () => {
      const open = siteNav.classList.toggle("open");
      navToggle.setAttribute("aria-expanded", String(open));
    });
  }

  // Botón en pestaña PDEC -> abre Publicaciones filtrado en solo Papers PDEC
  const btnGoPdecPapers = document.getElementById("btnGoPdecPapers");
  if (btnGoPdecPapers) {
    btnGoPdecPapers.addEventListener("click", () => {
      state.divisionMode = "pdec";
      document.querySelectorAll("#divisionSwitcher .filter-pill").forEach(b => {
        b.classList.toggle("active", b.dataset.division === "pdec");
      });
      // Asegurar sub-vista Catálogo activa
      document.querySelectorAll("[data-pubview]").forEach(t => {
        const isCat = t.dataset.pubview === "catalogo";
        t.classList.toggle("active", isCat);
        t.setAttribute("aria-selected", String(isCat));
      });
      document.getElementById("pubview-catalogo")?.classList.add("active");
      document.getElementById("pubview-observatorio")?.classList.remove("active");
      renderPubDivisions();
      switchPage("publicaciones", true);
    });
  }

  // Sub-pestañas en Publicaciones (Catálogo vs Observatorio)
  document.querySelectorAll("[data-pubview]").forEach(tab => {
    tab.addEventListener("click", () => {
      const target = tab.dataset.pubview;
      document.querySelectorAll("[data-pubview]").forEach(t => {
        t.classList.toggle("active", t === tab);
        t.setAttribute("aria-selected", String(t === tab));
      });
      document.querySelectorAll(".pubview-panel").forEach(p => {
        p.classList.toggle("active", p.id === `pubview-${target}`);
      });
      if (target === "observatorio") {
        setTimeout(() => renderOrResizeCharts(), 40);
      }
    });
  });

  // Selector de divisiones (Ambas / Solo PDEC / Solo Otros)
  document.querySelectorAll("#divisionSwitcher .filter-pill").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#divisionSwitcher .filter-pill").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      state.divisionMode = btn.dataset.division;
      renderPubDivisions();
    });
  });

  // Buscador y orden en Publicaciones
  const searchInput = document.getElementById("pubSearch");
  if (searchInput) {
    searchInput.addEventListener("input", e => {
      state.searchQuery = e.target.value;
      renderPubDivisions();
    });
  }

  const sortSel = document.getElementById("pubSort");
  if (sortSel) {
    sortSel.addEventListener("change", e => {
      state.sortBy = e.target.value;
      renderPubDivisions();
    });
  }

  // Botón recargar métricas
  const reloadBtn = document.getElementById("btnReloadMetrics");
  if (reloadBtn) {
    reloadBtn.addEventListener("click", () => hydrateData(true));
  }

  // Pestañas internas del Observatorio Plotly
  document.querySelectorAll(".viz-tab").forEach(tab => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".viz-tab").forEach(t => {
        t.classList.toggle("active", t === tab);
        t.setAttribute("aria-selected", String(t === tab));
      });
      document.querySelectorAll(".viz-panel").forEach(p => {
        p.classList.toggle("active", p.id === `viz-${tab.dataset.viz}`);
      });
      setTimeout(() => window.dispatchEvent(new Event("resize")), 60);
    });
  });

  const treemapSel = document.getElementById("treemapTop");
  if (treemapSel) {
    treemapSel.addEventListener("change", () => {
      if (state.metrics) {
        window.Bibliometria.renderTreemap(state.metrics, Number(treemapSel.value));
      }
    });
  }

  // Sub-pestañas en Docencia (Cursos vs Clases abiertas)
  document.querySelectorAll("[data-docview]").forEach(tab => {
    tab.addEventListener("click", () => {
      const target = tab.dataset.docview;
      document.querySelectorAll("[data-docview]").forEach(t => {
        t.classList.toggle("active", t === tab);
        t.setAttribute("aria-selected", String(t === tab));
      });
      document.querySelectorAll(".docview-panel").forEach(p => {
        p.classList.toggle("active", p.id === `docview-${target}`);
      });
    });
  });

  // Pestañas VcM
  document.querySelectorAll(".vcm-tab").forEach(tab => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".vcm-tab").forEach(t => t.classList.remove("active"));
      tab.classList.add("active");
      renderVcmTab(tab.dataset.vcm);
    });
  });

  // Switcher de biografía + copiar
  document.querySelectorAll(".bio-tab").forEach(tab => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".bio-tab").forEach(t => t.classList.remove("active"));
      tab.classList.add("active");
      const isShort = tab.dataset.bio === "short";
      document.getElementById("bioShort").style.display = isShort ? "block" : "none";
      document.getElementById("bioLong").style.display = isShort ? "none" : "block";
    });
  });

  const btnCopyBio = document.getElementById("btnCopyBio");
  if (btnCopyBio) {
    btnCopyBio.addEventListener("click", () => {
      const visible = document.getElementById("bioShort").style.display !== "none"
        ? document.getElementById("bioShort").innerText
        : document.getElementById("bioLong").innerText;
      navigator.clipboard.writeText(visible.trim())
        .then(() => showToast("Reseña biográfica copiada"))
        .catch(() => showToast("No se pudo copiar automáticamente"));
    });
  }

  const btnCopyEmail = document.getElementById("btnCopyEmail");
  if (btnCopyEmail) {
    btnCopyEmail.addEventListener("click", () => {
      const email = state.manualData?.contacto?.email || "jmartin@uandes.cl";
      navigator.clipboard.writeText(email)
        .then(() => showToast(`Correo copiado: ${email}`))
        .catch(() => showToast("No se pudo copiar automáticamente"));
    });
  }

  // Abrir la pestaña indicada por el hash inicial si existe
  const initialHash = window.location.hash.replace("#", "").trim();
  switchPage(VALID_PAGES.has(initialHash) ? initialHash : "inicio", false);
}

document.addEventListener("DOMContentLoaded", () => {
  setupInteractions();
  hydrateData(false);
});
