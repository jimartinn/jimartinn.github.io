/* ==========================================================================
   APP PRINCIPAL — SITIO ACADÉMICO DR. JUAN IGNACIO MARTÍN NEIRA
   Combina caché automático (GitHub Actions) + sincronización en vivo OpenAlex
   + contenido editorial editable en data/manual_extra.json
   ========================================================================== */

const ORCID_ID = "0000-0001-9754-1177";

const state = {
  allPubs: [],
  filteredPubs: [],
  metrics: null,
  activeFilter: "all",
  searchQuery: "",
  sortBy: "year_desc",
  manualData: null,
  quartilesMap: {},
  activeVcmTab: "charlas"
};

function showToast(msg) {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(window.__toastTimer);
  window.__toastTimer = setTimeout(() => el.classList.remove("show"), 2800);
}

function normalizeTitle(t) {
  return (t || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]/g, "");
}

function classifyLines(title, keywords = []) {
  const text = `${title} ${keywords.join(" ")}`.toLowerCase();
  const lines = [];
  if (/(deport|sport|fútbol|futbol|football|lesion|injur|atlet|olymp|mundial|world cup|roja|pdec|coquimbo|serena|soccer)/i.test(text)) {
    lines.push("PDEC");
  }
  if (/(cienc|scien|divulg|salud|health|medic|clim|astronom|explora|chilesaurus|desinform|disinform|covid|vacun|lenguaje claro)/i.test(text)) {
    lines.push("Comunicación Científica");
  }
  if (/(tiktok|instagram|red|social media|digital|streaming|videojueg|game|ia|ai|inteligencia artificial|runway|tv|televisi|plataform|audience|audiencia)/i.test(text)) {
    lines.push("Ecosistemas Digitales");
  }
  if (lines.length === 0) lines.push("Comunicación Científica");
  return lines;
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
    ? pub.authors.join(", ")
    : "Martín-Neira, J. I.";
  const year = pub.year ? `(${pub.year})` : "(s.f.)";
  const venue = pub.venue ? ` ${pub.venue}.` : "";
  const url = pub.url ? ` ${pub.url}` : "";
  return `${authors} ${year}. ${pub.title}.${venue}${url}`;
}

async function fetchJsonSafe(path) {
  try {
    const res = await fetch(path, { cache: "no-store" });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function fetchLiveFromOpenAlex() {
  const authorRes = await fetch(`https://api.openalex.org/authors/https://orcid.org/${ORCID_ID}`);
  if (!authorRes.ok) throw new Error("No se pudo consultar el autor en OpenAlex");
  const author = await authorRes.json();

  const worksUrl = `https://api.openalex.org/works?filter=author.orcid:https://orcid.org/${ORCID_ID}&per-page=100&sort=publication_year:desc`;
  const worksRes = await fetch(worksUrl);
  if (!worksRes.ok) throw new Error("No se pudieron consultar las publicaciones en OpenAlex");
  const worksJson = await worksRes.json();

  const works = (worksJson.results || []).map(w => {
    const venue = w.primary_location?.source?.display_name || "Publicación académica";
    const doi = w.doi || w.primary_location?.landing_page_url || "";
    const authors = (w.authorships || []).map(a => a.author?.display_name).filter(Boolean);
    const keywords = (w.topics || w.concepts || [])
      .slice(0, 5)
      .map(t => t.display_name)
      .filter(Boolean);

    const typeMap = {
      "article": "Artículo",
      "book-chapter": "Capítulo de libro",
      "book": "Libro",
      "preprint": "Preprint",
      "report": "Informe"
    };
    const pubType = typeMap[w.type] || "Artículo";
    const qInfo = lookupQuartile(venue);

    return {
      title: w.display_name || w.title || "Sin título",
      year: w.publication_year || null,
      venue,
      authors,
      citations: w.cited_by_count || 0,
      type: pubType,
      indexation: qInfo?.indexation || (pubType === "Artículo" ? "Indexado (OpenAlex)" : pubType),
      quartile: qInfo?.quartile || "",
      url: doi,
      keywords,
      lines: classifyLines(w.display_name || "", keywords),
      source: "OpenAlex (en vivo)"
    };
  });

  return {
    updated_at: new Date().toISOString(),
    source_label: "En vivo · ORCID + OpenAlex",
    author_summary: {
      works_count: author.works_count || works.length,
      cited_by_count: author.cited_by_count || works.reduce((s, p) => s + p.citations, 0),
      h_index: author.summary_stats?.h_index ?? null,
      i10_index: author.summary_stats?.i10_index ?? null
    },
    publications: works
  };
}

function mergePublications(autoPubs, manualPubs) {
  const map = new Map();

  autoPubs.forEach(p => {
    const key = p.url && p.url.includes("doi.org")
      ? p.url.toLowerCase().trim()
      : normalizeTitle(p.title);
    const qInfo = lookupQuartile(p.venue);
    map.set(key, {
      ...p,
      indexation: p.indexation || qInfo?.indexation || p.type || "Artículo",
      quartile: p.quartile || qInfo?.quartile || "",
      lines: (p.lines && p.lines.length) ? p.lines : classifyLines(p.title, p.keywords || [])
    });
  });

  (manualPubs || []).forEach(m => {
    const key = m.url && m.url.includes("doi.org")
      ? m.url.toLowerCase().trim()
      : normalizeTitle(m.title);
    if (map.has(key)) {
      const existing = map.get(key);
      map.set(key, {
        ...existing,
        ...m,
        citations: Math.max(Number(existing.citations || 0), Number(m.citations || 0)),
        lines: m.lines && m.lines.length ? m.lines : existing.lines
      });
    } else {
      map.set(key, {
        citations: 0,
        authors: ["Juan Ignacio Martín Neira"],
        keywords: [],
        ...m,
        lines: m.lines && m.lines.length ? m.lines : classifyLines(m.title, m.keywords || [])
      });
    }
  });

  return Array.from(map.values()).sort((a, b) => (b.year || 0) - (a.year || 0));
}

function updateKPIs(metrics, authorSummary, sourceLabel, updatedAt) {
  const totalPubs = metrics.totalPubs;
  const totalCites = Math.max(metrics.totalCites, Number(authorSummary?.cited_by_count || 0));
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
    setTxt("syncStatusDate", `Actualizado: ${fmt} · ORCID ${ORCID_ID}`);
  }
}

function renderPubsTable() {
  const tbody = document.getElementById("pubsTableBody");
  if (!tbody) return;

  const q = normalizeTitle(state.searchQuery);
  let list = state.allPubs.filter(p => {
    // Filtro de categoría/línea
    if (state.activeFilter !== "all") {
      const matchLine = (p.lines || []).includes(state.activeFilter);
      const matchType = (p.type || "").toLowerCase() === state.activeFilter.toLowerCase();
      if (!matchLine && !matchType) return false;
    }
    // Búsqueda de texto
    if (q) {
      const hay = normalizeTitle(`${p.title} ${p.venue} ${p.year} ${(p.authors || []).join(" ")}`);
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (state.sortBy === "year_desc") {
    list.sort((a, b) => (b.year || 0) - (a.year || 0) || (b.citations || 0) - (a.citations || 0));
  } else if (state.sortBy === "cites_desc") {
    list.sort((a, b) => (b.citations || 0) - (a.citations || 0) || (b.year || 0) - (a.year || 0));
  } else if (state.sortBy === "title_asc") {
    list.sort((a, b) => (a.title || "").localeCompare(b.title || "", "es"));
  }

  state.filteredPubs = list;

  const countLabel = document.getElementById("pubCountLabel");
  if (countLabel) {
    countLabel.textContent = `Mostrando ${list.length} de ${state.allPubs.length} publicaciones`;
  }

  const resetBtn = document.getElementById("btnResetFilters");
  if (resetBtn) {
    resetBtn.style.display = (state.activeFilter !== "all" || state.searchQuery) ? "inline" : "none";
  }

  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="loading-cell">No se encontraron publicaciones con esos filtros.</td></tr>`;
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
          <span class="badge-index">${p.indexation || p.type || "Artículo"}</span>
          ${quartileHtml}
        </td>
        <td><span class="cite-count">${p.citations ?? 0}</span></td>
        <td>
          <div class="pub-actions">
            ${linkBtn}
            <button type="button" class="action-btn btn-apa" data-idx="${idx}" title="Copiar referencia en formato APA">
              <i class="ph ph-quotes"></i> APA
            </button>
          </div>
        </td>
      </tr>
    `;
  }).join("");

  tbody.querySelectorAll(".btn-apa").forEach(btn => {
    btn.addEventListener("click", () => {
      const pub = state.filteredPubs[Number(btn.dataset.idx)];
      if (!pub) return;
      navigator.clipboard.writeText(formatAPA(pub))
        .then(() => showToast("Referencia APA copiada al portapapeles"))
        .catch(() => showToast("No se pudo copiar automáticamente"));
    });
  });
}

function renderManualSections(data) {
  if (!data) return;

  // Correo de contacto
  if (data.contacto?.email) {
    const emailEl = document.getElementById("contactEmailDisplay");
    if (emailEl) {
      emailEl.innerHTML = `<a href="mailto:${data.contacto.email}" style="color:#6EE7B7; text-decoration:underline;">${data.contacto.email}</a>`;
    }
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

  // Docencia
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

  // Redes colaborativas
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

  box.innerHTML = items.map(item => `
    <article class="editorial-card">
      <div class="card-meta-row">
        <span class="status-badge status-press">${item.tipo}</span>
        <span class="card-year">${item.fecha}</span>
      </div>
      <h3>${item.titulo}</h3>
      <p>${item.detalle}</p>
      ${item.url ? `<a href="${item.url}" target="_blank" rel="noopener" class="card-footer-link">Ver registro <i class="ph ph-arrow-up-right"></i></a>` : ""}
    </article>
  `).join("");
}

async function hydrateData(forceLive = false) {
  const [manualData, quartilesData, autoCache] = await Promise.all([
    fetchJsonSafe("data/manual_extra.json"),
    fetchJsonSafe("data/cuartiles_revistas.json"),
    forceLive ? Promise.resolve(null) : fetchJsonSafe("data/publicaciones_auto.json")
  ]);

  state.manualData = manualData;
  state.quartilesMap = quartilesData || {};
  renderManualSections(manualData);

  let autoData = autoCache;
  const shouldFetchLive = forceLive || !autoCache || !Array.isArray(autoCache.publications) || autoCache.publications.length === 0 || autoCache.needs_initial_sync;

  if (shouldFetchLive) {
    try {
      const liveBtn = document.getElementById("btnLiveSync");
      if (liveBtn) liveBtn.disabled = true;
      autoData = await fetchLiveFromOpenAlex();
      if (forceLive) showToast("Publicaciones sincronizadas en vivo desde ORCID + OpenAlex");
    } catch (err) {
      console.warn("Aviso al sincronizar en vivo:", err);
      if (forceLive) showToast("No se pudo conectar con OpenAlex; usando datos locales.");
    } finally {
      const liveBtn = document.getElementById("btnLiveSync");
      if (liveBtn) liveBtn.disabled = false;
    }
  }

  const autoPubs = autoData?.publications || [];
  const manualPubs = manualData?.publicaciones_adicionales || [];
  state.allPubs = mergePublications(autoPubs, manualPubs);
  state.metrics = window.Bibliometria.computeBibliometrics(state.allPubs);

  updateKPIs(
    state.metrics,
    autoData?.author_summary,
    autoData?.source_label || "Catálogo local + manual",
    autoData?.updated_at
  );

  window.Bibliometria.renderAll(state.metrics);
  renderPubsTable();
}

function setupInteractions() {
  // Año en el footer
  const y = document.getElementById("currentYear");
  if (y) y.textContent = new Date().getFullYear();

  // Menú móvil
  const navToggle = document.getElementById("navToggle");
  const siteNav = document.getElementById("siteNav");
  if (navToggle && siteNav) {
    navToggle.addEventListener("click", () => {
      const open = siteNav.classList.toggle("open");
      navToggle.setAttribute("aria-expanded", String(open));
    });
    siteNav.querySelectorAll("a").forEach(a => {
      a.addEventListener("click", () => siteNav.classList.remove("open"));
    });
  }

  // Pestañas del Observatorio Bibliométrico
  document.querySelectorAll(".viz-tab").forEach(tab => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".viz-tab").forEach(t => {
        t.classList.remove("active");
        t.setAttribute("aria-selected", "false");
      });
      document.querySelectorAll(".viz-panel").forEach(p => p.classList.remove("active"));

      tab.classList.add("active");
      tab.setAttribute("aria-selected", "true");
      const target = document.getElementById(`viz-${tab.dataset.viz}`);
      if (target) target.classList.add("active");

      // Reajustar gráficos Plotly al volverse visibles
      setTimeout(() => {
        window.dispatchEvent(new Event("resize"));
      }, 60);
    });
  });

  // Selector Top TreeMap
  const treemapSel = document.getElementById("treemapTop");
  if (treemapSel) {
    treemapSel.addEventListener("change", () => {
      if (state.metrics) {
        window.Bibliometria.renderTreemap(state.metrics, Number(treemapSel.value));
      }
    });
  }

  // Filtros de publicaciones
  document.querySelectorAll("#pubFilters .filter-pill").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#pubFilters .filter-pill").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      state.activeFilter = btn.dataset.filter;
      renderPubsTable();
    });
  });

  // Botón directo desde sección PDEC
  const btnFilterPdec = document.getElementById("btnFilterPdec");
  if (btnFilterPdec) {
    btnFilterPdec.addEventListener("click", () => {
      const pdecBtn = document.querySelector('#pubFilters .filter-pill[data-filter="PDEC"]');
      if (pdecBtn) pdecBtn.click();
      document.getElementById("publicaciones")?.scrollIntoView({ behavior: "smooth" });
    });
  }

  // Buscador y orden
  const searchInput = document.getElementById("pubSearch");
  if (searchInput) {
    searchInput.addEventListener("input", e => {
      state.searchQuery = e.target.value;
      renderPubsTable();
    });
  }

  const sortSel = document.getElementById("pubSort");
  if (sortSel) {
    sortSel.addEventListener("change", e => {
      state.sortBy = e.target.value;
      renderPubsTable();
    });
  }

  const resetBtn = document.getElementById("btnResetFilters");
  if (resetBtn) {
    resetBtn.addEventListener("click", () => {
      state.activeFilter = "all";
      state.searchQuery = "";
      if (searchInput) searchInput.value = "";
      document.querySelectorAll("#pubFilters .filter-pill").forEach(b => b.classList.remove("active"));
      document.querySelector('#pubFilters .filter-pill[data-filter="all"]')?.classList.add("active");
      renderPubsTable();
    });
  }

  // Botón de sincronización en vivo
  const liveBtn = document.getElementById("btnLiveSync");
  if (liveBtn) {
    liveBtn.addEventListener("click", () => hydrateData(true));
  }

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

  // Pestañas VcM
  document.querySelectorAll(".vcm-tab").forEach(tab => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".vcm-tab").forEach(t => t.classList.remove("active"));
      tab.classList.add("active");
      renderVcmTab(tab.dataset.vcm);
    });
  });
}

document.addEventListener("DOMContentLoaded", () => {
  setupInteractions();
  hydrateData(false);
});
