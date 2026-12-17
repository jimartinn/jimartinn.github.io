/* ==========================================================================
   OBSERVATORIO BIBLIOMÉTRICO INTERACTIVO (Plotly.js)
   Renderiza: Producción Anual + Citas, Conceptos Frecuentes, Red de Coautoría,
   Mapa Temático Estratégico y Word TreeMap.
   ========================================================================== */

const STOPWORDS = new Set([
  "de","la","el","en","y","a","los","las","del","un","una","para","por","con","su","sus","al","como","sobre","entre",
  "desde","hacia","mas","más","se","que","o","u","e","es","son","esta","este","estos","estas","the","of","and","in",
  "to","for","on","with","as","from","by","at","an","be","is","are","its","their","this","that","through","study",
  "analysis","análisis","estudio","caso","case","chile","chilena","chileno","chilenos","approach","enfoque","revista",
  "article","using","new","una","uno","dos","tres","sin","tras","durante","mediante","how","what","when","where","why"
]);

function normalizeText(str) {
  return (str || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function isSelfAuthor(name) {
  const n = normalizeText(name);
  return (n.includes("martin") && n.includes("neira")) || (n.includes("juan") && n.includes("martin"));
}

function extractKeywordsFromPubs(pubs) {
  const freq = {};
  const cooccur = {};

  pubs.forEach(p => {
    const terms = new Set();
    // 1. Conceptos/tópicos explícitos si vienen de OpenAlex
    if (Array.isArray(p.keywords) && p.keywords.length > 0) {
      p.keywords.forEach(k => {
        const clean = k.trim();
        if (clean.length > 2 && !STOPWORDS.has(normalizeText(clean))) {
          terms.add(clean);
        }
      });
    }
    // 2. Palabras significativas del título
    const words = (p.title || "")
      .replace(/[^\p{L}\s-]/gu, " ")
      .split(/\s+/)
      .filter(w => w.length > 3 && !STOPWORDS.has(normalizeText(w)));

    words.forEach(w => {
      const cap = w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
      terms.add(cap);
    });

    const arr = Array.from(terms).slice(0, 10);
    arr.forEach(t => {
      freq[t] = (freq[t] || 0) + 1;
      if (!cooccur[t]) cooccur[t] = {};
      arr.forEach(t2 => {
        if (t !== t2) {
          cooccur[t][t2] = (cooccur[t][t2] || 0) + 1;
        }
      });
    });
  });

  const sorted = Object.entries(freq)
    .sort((a, b) => b[1] - a[1]);

  return { freq, cooccur, sorted };
}

function computeBibliometrics(pubs) {
  const validYearPubs = pubs.filter(p => p.year && !isNaN(Number(p.year)));
  const byYear = {};
  validYearPubs.forEach(p => {
    const y = Number(p.year);
    if (!byYear[y]) byYear[y] = { count: 0, cites: 0 };
    byYear[y].count += 1;
    byYear[y].cites += Number(p.citations || 0);
  });

  const years = Object.keys(byYear).map(Number).sort((a, b) => a - b);
  const annualCounts = years.map(y => byYear[y].count);
  const annualAvgCites = years.map(y => +(byYear[y].cites / byYear[y].count).toFixed(1));

  // Red de coautoría
  const coauthorMap = {};
  pubs.forEach(p => {
    const authors = Array.isArray(p.authors) ? p.authors : [];
    authors.forEach(a => {
      if (!a || isSelfAuthor(a)) return;
      const key = a.trim();
      if (!coauthorMap[key]) {
        coauthorMap[key] = { name: key, weight: 0, papers: [] };
      }
      coauthorMap[key].weight += 1;
      coauthorMap[key].papers.push(`${p.year || ""} · ${p.title}`);
    });
  });

  const coauthors = Object.values(coauthorMap).sort((a, b) => b.weight - a.weight);

  // Citas e índice h
  const citesArr = pubs.map(p => Number(p.citations || 0)).sort((a, b) => b - a);
  const totalCites = citesArr.reduce((s, v) => s + v, 0);
  let hIndex = 0;
  citesArr.forEach((c, i) => {
    if (c >= i + 1) hIndex = i + 1;
  });

  const kw = extractKeywordsFromPubs(pubs);

  return {
    totalPubs: pubs.length,
    totalCites,
    avgCites: pubs.length ? +(totalCites / pubs.length).toFixed(1) : 0,
    hIndex,
    years,
    annualCounts,
    annualAvgCites,
    coauthors,
    keywords: kw
  };
}

function renderAnnualChart(metrics) {
  const el = document.getElementById("chartAnnual");
  if (!el || typeof Plotly === "undefined") return;

  if (!metrics.years.length) {
    el.innerHTML = "<p class='chart-caption'>Sin registros anuales disponibles.</p>";
    return;
  }

  const badge = document.getElementById("badgeYears");
  if (badge) {
    badge.textContent = `${metrics.years[0]}–${metrics.years[metrics.years.length - 1]}`;
  }

  const traceBars = {
    x: metrics.years.map(String),
    y: metrics.annualCounts,
    type: "bar",
    name: "N° de Publicaciones",
    marker: { color: "#0F1E36", line: { width: 0 } },
    hovertemplate: "<b>%{x}</b><br>Publicaciones: %{y}<extra></extra>"
  };

  const traceLine = {
    x: metrics.years.map(String),
    y: metrics.annualAvgCites,
    type: "scatter",
    mode: "lines+markers",
    yaxis: "y2",
    name: "Citas promedio",
    line: { color: "#D92B3A", width: 2.8 },
    marker: { color: "#D92B3A", size: 8, line: { color: "#fff", width: 1.5 } },
    hovertemplate: "<b>%{x}</b><br>Citas promedio: %{y}<extra></extra>"
  };

  const layout = {
    margin: { l: 48, r: 52, t: 36, b: 44 },
    paper_bgcolor: "transparent",
    plot_bgcolor: "transparent",
    font: { family: "Inter, sans-serif", size: 12, color: "#334155" },
    legend: { orientation: "h", y: 1.13, x: 0.5, xanchor: "center" },
    xaxis: { title: "Año de publicación", type: "category", showgrid: false },
    yaxis: { title: "Publicaciones", rangemode: "tozero", dtick: 1, gridcolor: "#E2E8F0" },
    yaxis2: {
      title: "Citas promedio",
      overlaying: "y",
      side: "right",
      rangemode: "tozero",
      showgrid: false,
      titlefont: { color: "#D92B3A" },
      tickfont: { color: "#D92B3A" }
    }
  };

  Plotly.newPlot(el, [traceBars, traceLine], layout, { responsive: true, displayModeBar: false });
}

function renderTopicsBar(metrics) {
  const el = document.getElementById("chartTopicsBar");
  if (!el || typeof Plotly === "undefined") return;

  const top12 = metrics.keywords.sorted.slice(0, 12).reverse();
  if (!top12.length) {
    el.innerHTML = "<p class='chart-caption'>Sin conceptos detectados.</p>";
    return;
  }

  const trace = {
    type: "bar",
    orientation: "h",
    x: top12.map(d => d[1]),
    y: top12.map(d => d[0]),
    text: top12.map(d => String(d[1])),
    textposition: "outside",
    marker: {
      color: top12.map((_, idx) => idx >= top12.length - 3 ? "#008F6B" : "#334E68")
    },
    hovertemplate: "<b>%{y}</b><br>Frecuencia: %{x} publicaciones<extra></extra>"
  };

  const layout = {
    margin: { l: 138, r: 34, t: 16, b: 40 },
    paper_bgcolor: "transparent",
    plot_bgcolor: "transparent",
    font: { family: "Inter, sans-serif", size: 12, color: "#334155" },
    xaxis: { title: "Frecuencia en publicaciones", rangemode: "tozero", gridcolor: "#E2E8F0" },
    yaxis: { automargin: true }
  };

  Plotly.newPlot(el, [trace], layout, { responsive: true, displayModeBar: false });
}

function renderCoauthorNetwork(metrics) {
  const el = document.getElementById("chartNetwork");
  if (!el || typeof Plotly === "undefined") return;

  const list = metrics.coauthors.slice(0, 22);
  const badge = document.getElementById("badgeCoauthors");
  if (badge) {
    badge.textContent = `${metrics.coauthors.length} coautores distintos`;
  }

  if (!list.length) {
    el.innerHTML = "<p class='chart-caption'>Aún no se detectan coautores en los registros cargados.</p>";
    return;
  }

  const edgeTraces = [];
  const nodeX = [0];
  const nodeY = [0];
  const nodeText = ["Juan Ignacio Martín Neira"];
  const nodeHover = [`<b>Dr. Juan Ignacio Martín Neira</b><br>${metrics.totalPubs} publicaciones registradas`];
  const nodeSize = [30];
  const nodeColor = ["#0F1E36"];
  const nodeLineColor = ["#10B981"];

  const n = list.length;
  list.forEach((c, i) => {
    const angle = (2 * Math.PI * i) / n - Math.PI / 2;
    const radius = 1.0 + (i % 2 === 0 ? 0.08 : -0.1);
    const x = radius * Math.cos(angle);
    const y = radius * Math.sin(angle);

    edgeTraces.push({
      x: [0, x],
      y: [0, y],
      mode: "lines",
      line: {
        width: Math.min(1.5 + c.weight * 1.4, 7),
        color: c.weight > 1 ? "rgba(0, 143, 107, 0.55)" : "rgba(100, 116, 139, 0.35)"
      },
      hoverinfo: "none",
      showlegend: false
    });

    nodeX.push(x);
    nodeY.push(y);
    nodeText.push(c.name.length > 24 ? c.name.slice(0, 22) + "…" : c.name);
    const paperPreview = c.papers.slice(0, 4).map(t => "• " + t).join("<br>");
    nodeHover.push(`<b>${c.name}</b><br>${c.weight} publicación(es) en conjunto<br><br>${paperPreview}`);
    nodeSize.push(Math.min(13 + c.weight * 3.5, 24));
    nodeColor.push(c.weight > 1 ? "#008F6B" : "#64748B");
    nodeLineColor.push("#FFFFFF");
  });

  const nodesTrace = {
    x: nodeX,
    y: nodeY,
    mode: "markers+text",
    type: "scatter",
    text: nodeText,
    textposition: "top center",
    textfont: { size: 11, color: "#1E293B", family: "Inter, sans-serif" },
    hovertext: nodeHover,
    hoverinfo: "text",
    marker: {
      size: nodeSize,
      color: nodeColor,
      line: { width: 2.5, color: nodeLineColor }
    },
    showlegend: false
  };

  const layout = {
    margin: { l: 20, r: 20, t: 20, b: 20 },
    paper_bgcolor: "transparent",
    plot_bgcolor: "transparent",
    xaxis: { visible: false, range: [-1.6, 1.6] },
    yaxis: { visible: false, range: [-1.45, 1.45], scaleanchor: "x" },
    hovermode: "closest"
  };

  Plotly.newPlot(el, [...edgeTraces, nodesTrace], layout, { responsive: true, displayModeBar: false });
}

function renderStrategicMap(metrics) {
  const el = document.getElementById("chartStrategic");
  if (!el || typeof Plotly === "undefined") return;

  const topTerms = metrics.keywords.sorted.slice(0, 10);
  if (!topTerms.length) {
    el.innerHTML = "<p class='chart-caption'>Sin datos suficientes para el mapa estratégico.</p>";
    return;
  }

  const { cooccur } = metrics.keywords;
  const pts = topTerms.map(([term, count]) => {
    const links = cooccur[term] || {};
    const degree = Object.keys(links).length;
    const sumWeights = Object.values(links).reduce((a, b) => a + b, 0);
    const centrality = degree;
    const density = degree > 0 ? +(sumWeights / degree).toFixed(2) : count * 0.5;
    return { term, count, centrality, density };
  });

  const midX = pts.reduce((s, p) => s + p.centrality, 0) / pts.length;
  const midY = pts.reduce((s, p) => s + p.density, 0) / pts.length;

  const colors = ["#0F1E36", "#008F6B", "#D92B3A", "#2563EB", "#D97706", "#7C3AED", "#0891B2", "#475569", "#059669", "#BE123C"];

  const trace = {
    x: pts.map(p => p.centrality),
    y: pts.map(p => p.density),
    text: pts.map(p => p.term),
    mode: "markers+text",
    textposition: "middle center",
    textfont: { size: 11, color: "#0F172A", family: "Inter, sans-serif" },
    hovertemplate: "<b>%{text}</b><br>Centralidad: %{x}<br>Densidad: %{y}<extra></extra>",
    marker: {
      size: pts.map(p => Math.min(26 + p.count * 7, 62)),
      color: pts.map((_, i) => colors[i % colors.length]),
      opacity: 0.25,
      line: {
        width: 2,
        color: pts.map((_, i) => colors[i % colors.length])
      }
    }
  };

  const layout = {
    margin: { l: 52, r: 22, t: 20, b: 48 },
    paper_bgcolor: "transparent",
    plot_bgcolor: "transparent",
    font: { family: "Inter, sans-serif", size: 11, color: "#475569" },
    xaxis: { title: "Relevancia — Centralidad", showgrid: false, zeroline: false },
    yaxis: { title: "Desarrollo — Densidad", showgrid: false, zeroline: false },
    shapes: [
      { type: "line", x0: midX, x1: midX, y0: 0, y1: 1, yref: "paper", line: { dash: "dash", color: "#94A3B8", width: 1.4 } },
      { type: "line", x0: 0, x1: 1, xref: "paper", y0: midY, y1: midY, line: { dash: "dash", color: "#94A3B8", width: 1.4 } }
    ],
    annotations: [
      { x: 0.02, y: 0.98, xref: "paper", yref: "paper", text: "<b>Temas de Nicho</b>", showarrow: false, font: { size: 10, color: "#64748B" } },
      { x: 0.98, y: 0.98, xref: "paper", yref: "paper", xanchor: "right", text: "<b>Temas Motores</b>", showarrow: false, font: { size: 10, color: "#008F6B" } },
      { x: 0.02, y: 0.02, xref: "paper", yref: "paper", text: "<b>Emergentes / Declive</b>", showarrow: false, font: { size: 10, color: "#64748B" } },
      { x: 0.98, y: 0.02, xref: "paper", yref: "paper", xanchor: "right", text: "<b>Temas Básicos</b>", showarrow: false, font: { size: 10, color: "#0F1E36" } }
    ]
  };

  Plotly.newPlot(el, [trace], layout, { responsive: true, displayModeBar: false });
}

function renderTreemap(metrics, topN = 25) {
  const el = document.getElementById("chartTreemap");
  if (!el || typeof Plotly === "undefined") return;

  const items = metrics.keywords.sorted.slice(0, topN);
  if (!items.length) {
    el.innerHTML = "<p class='chart-caption'>Sin conceptos para el TreeMap.</p>";
    return;
  }

  const total = items.reduce((s, d) => s + d[1], 0);
  const palette = ["#0F1E36", "#008F6B", "#D92B3A", "#1E40AF", "#0F766E", "#B45309", "#334155", "#6D28D9", "#0369A1", "#BE123C"];

  const trace = {
    type: "treemap",
    labels: items.map(d => d[0]),
    parents: items.map(() => ""),
    values: items.map(d => d[1]),
    text: items.map(d => `${d[1]} (${((d[1] / total) * 100).toFixed(1)}%)`),
    textinfo: "label+text",
    marker: {
      colors: items.map((_, i) => palette[i % palette.length]),
      line: { width: 1.5, color: "#FFFFFF" }
    },
    hovertemplate: "<b>%{label}</b><br>Apariciones: %{value}<extra></extra>"
  };

  const layout = {
    margin: { l: 6, r: 6, t: 6, b: 6 },
    paper_bgcolor: "transparent",
    font: { family: "Inter, sans-serif", size: 12 }
  };

  Plotly.newPlot(el, [trace], layout, { responsive: true, displayModeBar: false });
}

window.Bibliometria = {
  computeBibliometrics,
  renderAll(metrics) {
    renderAnnualChart(metrics);
    renderTopicsBar(metrics);
    renderCoauthorNetwork(metrics);
    renderStrategicMap(metrics);
    const sel = document.getElementById("treemapTop");
    renderTreemap(metrics, sel ? Number(sel.value) : 25);
  },
  renderTreemap
};
