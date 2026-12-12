import {
  US_STATES,
  STATE_BY_ABBR,
  projectAlbersUsa,
  invertAlbersUsa,
  milesToSvgRadius,
  haversineMiles,
} from './data/us-map.js';
import {
  MARKETS as BASE_MARKETS,
  PHOTO_ASSETS,
  CATEGORIES,
  REGIONS,
  US_PLACES,
} from './data/markets.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const BASE_VB = { x: 0, y: 0, w: 975, h: 618 };

// ==========================================================================
// Application State
// ==========================================================================
const state = {
  markets: [],
  viewBox: { ...BASE_VB },
  animFrame: null,

  // User location & selection
  userPoint: null, // { lat, lon, x, y, label, stateAbbr }
  radiusMiles: 150,
  selectedState: null, // e.g. 'CA'
  selectedMarketId: null,

  // Filters
  dayFilter: 'all', // 'all' | 'Saturday' | 'Sunday'
  categoryFilter: 'all',
  snapOnly: false,
  cropQuery: '',

  // Saved Weekend Shopping Plan (array of { marketId, farmerId })
  savedFarmers: [],

  // Editorial spotlight rotation offset
  spotlightOffset: 0,

  // Map drag tracking
  isDragging: false,
  dragMoved: false,
  dragStartClient: null,
  dragStartVB: null,

  // Search autocomplete keyboard index
  searchMatches: [],
  searchActiveIdx: -1,
};

// ==========================================================================
// DOM References
// ==========================================================================
const dom = {
  svg: document.getElementById('us-map-svg'),
  mapViewport: document.getElementById('map-viewport'),
  statesLayer: document.getElementById('states-layer'),
  labelsLayer: document.getElementById('labels-layer'),
  userLayer: document.getElementById('user-layer'),
  pinsLayer: document.getElementById('pins-layer'),
  tooltip: document.getElementById('map-tooltip'),
  tooltipTitle: document.getElementById('tooltip-title'),
  tooltipMeta: document.getElementById('tooltip-meta'),

  mapPinIndicator: document.getElementById('map-pin-indicator'),
  mapStatusText: document.getElementById('map-status-text'),
  radiusBar: document.getElementById('radius-bar'),
  resetPointBtn: document.getElementById('reset-point-btn'),

  explorerKicker: document.getElementById('explorer-kicker'),
  explorerTitle: document.getElementById('explorer-title'),
  explorerSub: document.getElementById('explorer-sub'),
  explorerBody: document.getElementById('explorer-body'),
  categoryPills: document.getElementById('category-pills'),
  snapOnlyCheckbox: document.getElementById('snap-only-checkbox'),
  regionJumpSelect: document.getElementById('region-jump-select'),

  searchInput: document.getElementById('location-search-input'),
  searchClearBtn: document.getElementById('search-clear-btn'),
  searchDropdown: document.getElementById('search-dropdown'),
  useLocationBtn: document.getElementById('use-location-btn'),

  zoomInBtn: document.getElementById('zoom-in-btn'),
  zoomOutBtn: document.getElementById('zoom-out-btn'),
  zoomResetBtn: document.getElementById('zoom-reset-btn'),

  metricMarkets: document.getElementById('metric-markets'),
  metricFarmers: document.getElementById('metric-farmers'),

  spotlightGrid: document.getElementById('spotlight-grid'),
  shuffleSpotlightBtn: document.getElementById('shuffle-spotlight-btn'),

  farmerModalBackdrop: document.getElementById('farmer-modal-backdrop'),
  farmerModalCard: document.getElementById('farmer-modal-card'),

  addFarmerBackdrop: document.getElementById('add-farmer-backdrop'),
  openAddFarmerBtn: document.getElementById('open-add-farmer-btn'),
  closeAddFarmerBtn: document.getElementById('close-add-farmer-btn'),
  cancelAddFarmerBtn: document.getElementById('cancel-add-farmer-btn'),
  addFarmerForm: document.getElementById('add-farmer-form'),
  inputMarketCity: document.getElementById('input-market-city'),

  basketBackdrop: document.getElementById('basket-drawer-backdrop'),
  openBasketBtn: document.getElementById('open-basket-btn'),
  closeBasketBtn: document.getElementById('close-basket-btn'),
  basketDrawerBody: document.getElementById('basket-drawer-body'),
  basketCount: document.getElementById('basket-count'),

  brandHomeLink: document.getElementById('brand-home-link'),
  toast: document.getElementById('toast'),
};

// ==========================================================================
// Persistence Helpers
// ==========================================================================
function loadPersistedData() {
  // Deep copy base markets and project each onto Albers USA SVG coords
  const markets = BASE_MARKETS.map((m) => {
    const pt = projectAlbersUsa(m.lon, m.lat) || [487.5, 305];
    return {
      ...m,
      svgX: pt[0],
      svgY: pt[1],
      farmers: m.farmers.map((f) => ({ ...f })),
    };
  });

  // Merge user-submitted farmers from localStorage
  try {
    const custom = JSON.parse(localStorage.getItem('fm_custom_farmers_v1') || '[]');
    for (const entry of custom) {
      const target = markets.find((m) => m.id === entry.marketId);
      if (target && !target.farmers.some((f) => f.id === entry.farmer.id)) {
        target.farmers.unshift(entry.farmer);
        target.totalGrowers += 1;
      }
    }
  } catch {
    // ignore storage errors
  }

  state.markets = markets;

  try {
    const saved = JSON.parse(localStorage.getItem('fm_saved_farmers_v1') || '[]');
    if (Array.isArray(saved)) state.savedFarmers = saved;
  } catch {
    state.savedFarmers = [];
  }
}

function saveBasketToStorage() {
  try {
    localStorage.setItem('fm_saved_farmers_v1', JSON.stringify(state.savedFarmers));
  } catch {
    // ignore storage errors
  }
}

// ==========================================================================
// Utilities
// ==========================================================================
function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatCoords(lat, lon) {
  const ns = lat >= 0 ? 'N' : 'S';
  const ew = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(2)}°${ns}, ${Math.abs(lon).toFixed(2)}°${ew}`;
}

function getZoomLevel() {
  return BASE_VB.w / state.viewBox.w;
}

function showToast(message) {
  dom.toast.textContent = message;
  dom.toast.classList.add('visible');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => dom.toast.classList.remove('visible'), 2800);
}

function nearestKnownPlace(lat, lon, fallbackStateAbbr = null) {
  let best = null;
  let bestDist = Infinity;
  for (const p of US_PLACES) {
    const d = haversineMiles(lat, lon, p.lat, p.lon);
    if (d < bestDist) {
      bestDist = d;
      best = p;
    }
  }
  if (best && bestDist < 38) {
    return best.label;
  }
  if (fallbackStateAbbr && STATE_BY_ABBR[fallbackStateAbbr]) {
    const st = STATE_BY_ABBR[fallbackStateAbbr];
    return best && bestDist < 140
      ? `${st.name} (near ${best.label.split(',')[0]})`
      : st.name;
  }
  return best ? `Near ${best.label}` : 'Selected U.S. Location';
}

function getFilteredFarmersForMarket(market) {
  return market.farmers.filter((f) => {
    if (state.dayFilter !== 'all' && !f.days.includes(state.dayFilter)) return false;
    if (state.categoryFilter !== 'all' && f.category !== state.categoryFilter) return false;
    if (state.cropQuery) {
      const q = state.cropQuery.toLowerCase();
      const hay = `${f.farmerName} ${f.farmName} ${f.originTown} ${f.bringing.join(' ')} ${f.practices.join(' ')} ${f.fieldNote}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function marketMatchesFilters(market) {
  if (state.dayFilter !== 'all' && !market.days.includes(state.dayFilter)) return false;
  if (state.snapOnly && !market.snapEbt) return false;
  if (state.categoryFilter !== 'all' || state.cropQuery) {
    return getFilteredFarmersForMarket(market).length > 0;
  }
  return true;
}

function getMarketsWithDistances() {
  return state.markets
    .filter(marketMatchesFilters)
    .map((m) => {
      const dist = state.userPoint
        ? haversineMiles(state.userPoint.lat, state.userPoint.lon, m.lat, m.lon)
        : null;
      return { market: m, distance: dist };
    })
    .sort((a, b) => {
      if (a.distance !== null && b.distance !== null) return a.distance - b.distance;
      return b.market.totalGrowers - a.market.totalGrowers;
    });
}

function isFarmerSaved(marketId, farmerId) {
  return state.savedFarmers.some((s) => s.marketId === marketId && s.farmerId === farmerId);
}

function toggleSaveFarmer(marketId, farmerId) {
  const idx = state.savedFarmers.findIndex((s) => s.marketId === marketId && s.farmerId === farmerId);
  const market = state.markets.find((m) => m.id === marketId);
  const farmer = market?.farmers.find((f) => f.id === farmerId);

  if (idx >= 0) {
    state.savedFarmers.splice(idx, 1);
    showToast(`Removed ${farmer?.farmName || 'farmer'} from Weekend List`);
  } else {
    state.savedFarmers.push({ marketId, farmerId });
    showToast(`Added ${farmer?.farmName || 'farmer'} to your Weekend List`);
  }
  saveBasketToStorage();
  updateBasketBadge();
  renderExplorer();
  if (dom.basketBackdrop.classList.contains('open')) {
    renderBasketDrawer();
  }
}

// ==========================================================================
// SVG Map Camera (Smooth Animated Pan & Zoom)
// ==========================================================================
function applyViewBox(vb) {
  state.viewBox = { ...vb };
  dom.svg.setAttribute(
    'viewBox',
    `${vb.x.toFixed(2)} ${vb.y.toFixed(2)} ${vb.w.toFixed(2)} ${vb.h.toFixed(2)}`
  );
  updateMarkerScales();
}

function clampViewBox(vb) {
  const minW = 140;
  const maxW = BASE_VB.w;
  const w = Math.max(minW, Math.min(maxW, vb.w));
  const h = w * (BASE_VB.h / BASE_VB.w);
  const padX = w < BASE_VB.w ? 28 : 0;
  const padY = h < BASE_VB.h ? 22 : 0;
  const x = Math.max(-padX, Math.min(BASE_VB.w - w + padX, vb.x));
  const y = Math.max(-padY, Math.min(BASE_VB.h - h + padY, vb.y));
  return { x, y, w, h };
}

function animateViewBox(targetVB, duration = 420) {
  hideTooltip();
  if (state.animFrame) cancelAnimationFrame(state.animFrame);
  const clamped = clampViewBox(targetVB);
  const start = { ...state.viewBox };
  const t0 = performance.now();

  const step = (now) => {
    const p = Math.min(1, (now - t0) / duration);
    const ease = 1 - Math.pow(1 - p, 3);
    applyViewBox({
      x: start.x + (clamped.x - start.x) * ease,
      y: start.y + (clamped.y - start.y) * ease,
      w: start.w + (clamped.w - start.w) * ease,
      h: start.h + (clamped.h - start.h) * ease,
    });
    if (p < 1) {
      state.animFrame = requestAnimationFrame(step);
    } else {
      state.animFrame = null;
    }
  };
  state.animFrame = requestAnimationFrame(step);
}

function focusMapOnPoint(svgX, svgY, zoomFactor = 2.2) {
  const w = BASE_VB.w / zoomFactor;
  const h = BASE_VB.h / zoomFactor;
  animateViewBox({ x: svgX - w / 2, y: svgY - h / 2, w, h });
}

function focusMapOnState(abbr) {
  const st = STATE_BY_ABBR[abbr];
  if (!st) return;
  const [x0, y0, x1, y1] = st.bbox;
  const bw = Math.max(85, (x1 - x0) * 1.9);
  const bh = Math.max(60, (y1 - y0) * 1.9);
  const aspect = BASE_VB.w / BASE_VB.h;
  let w = bw;
  let h = bh;
  if (w / h > aspect) {
    h = w / aspect;
  } else {
    w = h * aspect;
  }
  w = Math.min(BASE_VB.w * 0.72, Math.max(210, w));
  h = w / aspect;
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  animateViewBox({ x: cx - w / 2, y: cy - h / 2, w, h });
}

function zoomBy(factor, anchorSvgX = null, anchorSvgY = null) {
  const cur = state.viewBox;
  const ax = anchorSvgX ?? cur.x + cur.w / 2;
  const ay = anchorSvgY ?? cur.y + cur.h / 2;
  const nextW = cur.w / factor;
  const nextH = cur.h / factor;
  const rx = (ax - cur.x) / cur.w;
  const ry = (ay - cur.y) / cur.h;
  animateViewBox({ x: ax - rx * nextW, y: ay - ry * nextH, w: nextW, h: nextH }, 220);
}

function clientToSvgPoint(clientX, clientY) {
  const pt = dom.svg.createSVGPoint();
  pt.x = clientX;
  pt.y = clientY;
  const ctm = dom.svg.getScreenCTM();
  if (!ctm) return { x: 487.5, y: 305 };
  const transformed = pt.matrixTransform(ctm.inverse());
  return { x: transformed.x, y: transformed.y };
}

// ==========================================================================
// Rendering the United States Map
// ==========================================================================
function buildStaticStates() {
  const stateMarketCounts = {};
  for (const m of state.markets) {
    stateMarketCounts[m.state] = (stateMarketCounts[m.state] || 0) + 1;
  }

  dom.statesLayer.innerHTML = '';
  dom.labelsLayer.innerHTML = '';

  const smallStates = new Set(['RI', 'DE', 'DC', 'CT', 'NJ', 'MA', 'MD', 'VT', 'NH']);

  for (const st of US_STATES) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', st.d);
    path.setAttribute('data-state', st.abbr);
    path.setAttribute('class', `state-path${stateMarketCounts[st.abbr] ? ' has-markets' : ''}`);
    path.setAttribute('aria-label', st.name);

    path.addEventListener('mouseenter', (ev) => showStateTooltip(ev, st));
    path.addEventListener('mousemove', (ev) => positionTooltip(ev));
    path.addEventListener('mouseleave', hideTooltip);

    dom.statesLayer.appendChild(path);

    if (st.abbr !== 'DC') {
      const lbl = document.createElementNS(SVG_NS, 'text');
      lbl.setAttribute('x', st.lx);
      lbl.setAttribute('y', st.ly);
      lbl.setAttribute('data-state-label', st.abbr);
      lbl.setAttribute('class', 'state-label');
      if (smallStates.has(st.abbr)) {
        lbl.setAttribute('font-size', '7.6');
      }
      lbl.textContent = st.abbr;
      dom.labelsLayer.appendChild(lbl);
    }
  }
}

function updateStateHighlights() {
  const activeAbbr = state.selectedState || state.userPoint?.stateAbbr || null;
  dom.statesLayer.querySelectorAll('.state-path').forEach((el) => {
    el.classList.toggle('selected', el.dataset.state === activeAbbr);
  });
  dom.labelsLayer.querySelectorAll('.state-label').forEach((el) => {
    el.classList.toggle('selected', el.dataset.stateLabel === activeAbbr);
  });
}

function renderUserLocationOnMap() {
  dom.userLayer.innerHTML = '';
  if (!state.userPoint) return;

  const { x, y, stateAbbr, lat } = state.userPoint;

  // Draw geometrically accurate driving-radius circle (unless All U.S.)
  if (state.radiusMiles < 5000) {
    const r = milesToSvgRadius(state.radiusMiles, stateAbbr, lat);
    const circle = document.createElementNS(SVG_NS, 'circle');
    circle.setAttribute('cx', x);
    circle.setAttribute('cy', y);
    circle.setAttribute('r', r.toFixed(2));
    circle.setAttribute('class', 'user-radius-circle');
    dom.userLayer.appendChild(circle);
  }

  // Animated beacon + terracotta pin
  const g = document.createElementNS(SVG_NS, 'g');
  g.setAttribute('class', 'user-pin-group');
  g.setAttribute('transform', `translate(${x.toFixed(2)}, ${y.toFixed(2)})`);

  const pulse = document.createElementNS(SVG_NS, 'circle');
  pulse.setAttribute('r', '10');
  pulse.setAttribute('class', 'user-pin-pulse');

  const outer = document.createElementNS(SVG_NS, 'circle');
  outer.setAttribute('r', '6.5');
  outer.setAttribute('fill', '#BD4D2A');
  outer.setAttribute('stroke', '#FCFBF7');
  outer.setAttribute('stroke-width', '2.2');

  const inner = document.createElementNS(SVG_NS, 'circle');
  inner.setAttribute('r', '2.2');
  inner.setAttribute('fill', '#FCFBF7');

  g.append(pulse, outer, inner);
  dom.userLayer.appendChild(g);
}

function renderMarketPins() {
  dom.pinsLayer.innerHTML = '';
  const visibleEntries = getMarketsWithDistances();
  const visibleMap = new Map(visibleEntries.map((e) => [e.market.id, e]));

  for (const m of state.markets) {
    const entry = visibleMap.get(m.id);
    if (!entry) continue;

    const isSelected = state.selectedMarketId === m.id;
    const isOutsideRadius =
      state.userPoint && state.radiusMiles < 5000 && entry.distance > state.radiusMiles;

    const g = document.createElementNS(SVG_NS, 'g');
    g.setAttribute('class', `market-pin${isSelected ? ' selected' : ''}${isOutsideRadius && !isSelected ? ' dimmed' : ''}`);
    g.setAttribute('data-market-id', m.id);
    g.setAttribute('transform', `translate(${m.svgX.toFixed(2)}, ${m.svgY.toFixed(2)})`);
    g.setAttribute('tabindex', '0');
    g.setAttribute('role', 'button');
    g.setAttribute('aria-label', `${m.name}, ${m.city}, ${m.state}`);

    const halo = document.createElementNS(SVG_NS, 'circle');
    halo.setAttribute('r', isSelected ? '13' : '9.5');
    halo.setAttribute('class', 'market-pin-halo');

    const dot = document.createElementNS(SVG_NS, 'circle');
    dot.setAttribute('r', isSelected ? '6.6' : '5.2');
    dot.setAttribute('class', 'market-pin-dot');

    const inner = document.createElementNS(SVG_NS, 'circle');
    inner.setAttribute('r', isSelected ? '2.2' : '1.7');
    inner.setAttribute('class', 'market-pin-inner');

    g.append(halo, dot, inner);

    const lbl = document.createElementNS(SVG_NS, 'text');
    lbl.setAttribute('x', '0');
    lbl.setAttribute('y', '-10');
    lbl.setAttribute('text-anchor', 'middle');
    lbl.setAttribute('class', 'market-pin-label');
    lbl.textContent = m.city;
    g.appendChild(lbl);

    g.addEventListener('mouseenter', (ev) => showMarketTooltip(ev, m, entry.distance));
    g.addEventListener('mousemove', (ev) => positionTooltip(ev));
    g.addEventListener('mouseleave', hideTooltip);

    g.addEventListener('click', (ev) => {
      ev.stopPropagation();
      selectMarket(m.id, true);
    });

    g.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        selectMarket(m.id, true);
      }
    });

    dom.pinsLayer.appendChild(g);
  }

  updateMarkerScales();
}

function updateMarkerScales() {
  const z = getZoomLevel();
  const inv = 1 / Math.pow(z, 0.52);
  const showAllCityLabels = z >= 1.85;

  dom.labelsLayer.style.opacity = showAllCityLabels ? '0.24' : '1';

  dom.pinsLayer.querySelectorAll('.market-pin').forEach((g) => {
    const id = g.dataset.marketId;
    const m = state.markets.find((x) => x.id === id);
    if (m) {
      g.setAttribute('transform', `translate(${m.svgX.toFixed(2)}, ${m.svgY.toFixed(2)}) scale(${inv.toFixed(3)})`);
      const lbl = g.querySelector('.market-pin-label');
      if (lbl) {
        lbl.style.display = showAllCityLabels || id === state.selectedMarketId ? '' : 'none';
      }
    }
  });

  const userPin = dom.userLayer.querySelector('.user-pin-group');
  if (userPin && state.userPoint) {
    userPin.setAttribute(
      'transform',
      `translate(${state.userPoint.x.toFixed(2)}, ${state.userPoint.y.toFixed(2)}) scale(${inv.toFixed(3)})`
    );
  }
}

// ==========================================================================
// Tooltips
// ==========================================================================
function showStateTooltip(ev, st) {
  const marketsInState = state.markets.filter((m) => m.state === st.abbr && marketMatchesFilters(m));
  const growerSum = marketsInState.reduce((acc, m) => acc + m.totalGrowers, 0);

  dom.tooltipTitle.textContent = st.name;
  if (marketsInState.length > 0) {
    dom.tooltipMeta.textContent = `${marketsInState.length} weekend market${marketsInState.length > 1 ? 's' : ''} · ${growerSum}+ real growers · Click anywhere to pin`;
  } else {
    dom.tooltipMeta.textContent = `Click anywhere in ${st.name} to find the closest weekend farmers near you`;
  }
  dom.tooltip.classList.add('visible');
  dom.tooltip.setAttribute('aria-hidden', 'false');
  positionTooltip(ev);
}

function showMarketTooltip(ev, market, distance) {
  dom.tooltipTitle.textContent = market.name;
  const distPart = distance !== null ? `${Math.round(distance)} mi away · ` : '';
  dom.tooltipMeta.textContent = `${distPart}${market.city}, ${market.state} · ${market.hours} · ${market.totalGrowers} real growers`;
  dom.tooltip.classList.add('visible');
  dom.tooltip.setAttribute('aria-hidden', 'false');
  positionTooltip(ev);
}

function positionTooltip(ev) {
  const rect = dom.mapViewport.getBoundingClientRect();
  const x = Math.max(120, Math.min(rect.width - 120, ev.clientX - rect.left));
  const y = Math.max(54, ev.clientY - rect.top - 10);
  dom.tooltip.style.left = `${x}px`;
  dom.tooltip.style.top = `${y}px`;
}

function hideTooltip() {
  dom.tooltip.classList.remove('visible');
  dom.tooltip.setAttribute('aria-hidden', 'true');
}

// ==========================================================================
// Core Location & Selection Actions
// ==========================================================================
function dropUserLocation(lat, lon, customLabel = null, stateAbbr = null, zoom = 2.05) {
  const pt = projectAlbersUsa(lon, lat);
  if (!pt) {
    showToast('Please choose a location within the United States.');
    return;
  }

  const label = customLabel || nearestKnownPlace(lat, lon, stateAbbr);
  state.userPoint = { lat, lon, x: pt[0], y: pt[1], label, stateAbbr };
  state.selectedState = stateAbbr;
  state.selectedMarketId = null;

  // Update map banner & radius bar
  dom.mapPinIndicator.classList.remove('idle');
  dom.mapStatusText.innerHTML = `<strong>${escapeHtml(label)}</strong> <span class="map-status-coords">${formatCoords(lat, lon)}</span>`;
  dom.radiusBar.classList.add('visible');

  updateStateHighlights();
  renderUserLocationOnMap();
  renderMarketPins();
  renderExplorer();

  // Zoom smoothly (keep Alaska/Hawaii framing readable)
  if (stateAbbr === 'AK' || stateAbbr === 'HI') {
    focusMapOnPoint(pt[0], pt[1], 2.5);
  } else {
    focusMapOnPoint(pt[0], pt[1], zoom);
  }
}

function selectStateOnly(abbr) {
  const st = STATE_BY_ABBR[abbr];
  if (!st) return;
  const pt = projectAlbersUsa(st.lon, st.lat) || [st.lx, st.ly];
  state.userPoint = {
    lat: st.lat,
    lon: st.lon,
    x: pt[0],
    y: pt[1],
    label: st.name,
    stateAbbr: abbr,
  };
  state.selectedState = abbr;
  state.selectedMarketId = null;
  state.radiusMiles = 300;
  syncRadiusChipUI();

  dom.mapPinIndicator.classList.remove('idle');
  dom.mapStatusText.innerHTML = `<strong>Exploring ${escapeHtml(st.name)}</strong> <span class="map-status-coords">Click any spot to refine</span>`;
  dom.radiusBar.classList.add('visible');

  updateStateHighlights();
  renderUserLocationOnMap();
  renderMarketPins();
  renderExplorer();
  focusMapOnState(abbr);
}

function selectMarket(marketId, zoomToMarket = false) {
  const market = state.markets.find((m) => m.id === marketId);
  if (!market) return;

  state.selectedMarketId = marketId;
  state.selectedState = market.state;

  updateStateHighlights();
  renderMarketPins();
  renderExplorer();

  if (zoomToMarket) {
    focusMapOnPoint(market.svgX, market.svgY, Math.max(getZoomLevel(), 2.35));
  }
}

function resetMapToFullUS() {
  state.userPoint = null;
  state.selectedState = null;
  state.selectedMarketId = null;
  state.cropQuery = '';
  dom.searchInput.value = '';
  dom.searchClearBtn.classList.remove('visible');
  dom.regionJumpSelect.value = '';

  dom.mapPinIndicator.classList.add('idle');
  dom.mapStatusText.innerHTML =
    '<strong>Click anywhere on the U.S. map</strong> to drop your location &amp; discover nearby weekend farmers.';
  dom.radiusBar.classList.remove('visible');

  updateStateHighlights();
  renderUserLocationOnMap();
  renderMarketPins();
  renderExplorer();
  animateViewBox(BASE_VB, 450);
}

function syncRadiusChipUI() {
  dom.radiusBar.querySelectorAll('.radius-chip').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.radius) === state.radiusMiles);
  });
}

// ==========================================================================
// Rendering the Right-Hand Explorer Panel
// ==========================================================================
function renderExplorer() {
  if (state.selectedMarketId) {
    const market = state.markets.find((m) => m.id === state.selectedMarketId);
    if (market) {
      renderMarketDetailView(market);
      return;
    }
  }
  renderMarketsListView();
}

function renderMarketsListView() {
  const entries = getMarketsWithDistances();

  // Separate inside-radius vs closest fallback when user dropped a point
  let shownEntries = entries;
  let expandedFallback = false;

  if (state.userPoint && state.radiusMiles < 5000) {
    const within = entries.filter((e) => e.distance <= state.radiusMiles);
    if (within.length > 0) {
      shownEntries = within;
    } else {
      shownEntries = entries.slice(0, 6);
      expandedFallback = true;
    }
  }

  // Update Explorer Header copy
  if (state.userPoint) {
    dom.explorerKicker.textContent = expandedFallback
      ? `Closest Weekend Markets to Your Point`
      : `Within ${state.radiusMiles >= 5000 ? 'the U.S.' : `${state.radiusMiles} Miles`}`;
    dom.explorerTitle.textContent = `Shop Near ${state.userPoint.label}`;
    const growerCount = shownEntries.reduce((sum, e) => sum + e.market.totalGrowers, 0);
    dom.explorerSub.textContent = expandedFallback
      ? `No markets inside ${state.radiusMiles} mi—showing the ${shownEntries.length} closest producer-only weekend markets (${growerCount}+ growers).`
      : `${shownEntries.length} verified weekend market${shownEntries.length === 1 ? '' : 's'} with ${growerCount}+ real farmers attending Sat–Sun.`;
  } else if (state.cropQuery) {
    dom.explorerKicker.textContent = `Harvest Search · "${state.cropQuery}"`;
    dom.explorerTitle.textContent = `Farmers Bringing "${state.cropQuery}"`;
    dom.explorerSub.textContent = `${shownEntries.length} weekend markets match your seasonal search.`;
  } else {
    dom.explorerKicker.textContent = 'Nationwide Weekend Atlas';
    dom.explorerTitle.textContent = 'Where You Can Shop This Weekend';
    dom.explorerSub.textContent =
      'Click your location on the U.S. map to rank markets by distance—or browse featured grower-only plazas below.';
  }

  if (shownEntries.length === 0) {
    dom.explorerBody.innerHTML = `
      <div class="empty-state">
        <h4>No markets match those filters</h4>
        <p>Try switching to All Weekend or clearing a harvest category filter to see more real farmers.</p>
        <button id="clear-filters-inline-btn" class="btn-secondary" type="button">Reset Filters</button>
      </div>
    `;
    document.getElementById('clear-filters-inline-btn')?.addEventListener('click', () => {
      state.dayFilter = 'all';
      state.categoryFilter = 'all';
      state.snapOnly = false;
      state.cropQuery = '';
      dom.snapOnlyCheckbox.checked = false;
      dom.searchInput.value = '';
      syncFilterUI();
      renderMarketPins();
      renderExplorer();
    });
    return;
  }

  const fragment = document.createDocumentFragment();

  if (expandedFallback) {
    const notice = document.createElement('div');
    notice.style.cssText =
      'padding: 10px 12px; border-radius: 10px; background: var(--terracotta-soft); color: var(--terracotta); font-size: 0.79rem; font-weight: 600; display: flex; justify-content: space-between; align-items: center; gap: 8px;';
    notice.innerHTML = `
      <span>Showing nearest regional markets outside ${state.radiusMiles} mi.</span>
      <button type="button" class="radius-chip" style="border-color: var(--terracotta); color: var(--terracotta);" id="expand-radius-btn">Expand to 300 mi</button>
    `;
    notice.querySelector('#expand-radius-btn').addEventListener('click', () => {
      state.radiusMiles = 300;
      syncRadiusChipUI();
      renderUserLocationOnMap();
      renderMarketPins();
      renderExplorer();
    });
    fragment.appendChild(notice);
  }

  for (const { market, distance } of shownEntries) {
    const matchingFarmers = getFilteredFarmersForMarket(market);
    const farmersToPreview = (matchingFarmers.length ? matchingFarmers : market.farmers).slice(0, 3);

    const card = document.createElement('article');
    card.className = `market-card${state.selectedMarketId === market.id ? ' active' : ''}`;
    card.setAttribute('tabindex', '0');

    const distBadge =
      distance !== null
        ? `<span class="distance-tag">${distance < 1 ? '< 1' : Math.round(distance)} mi away</span>`
        : `<span class="distance-tag state-badge">${escapeHtml(market.city)}, ${escapeHtml(market.state)}</span>`;

    const avatarsHtml = farmersToPreview
      .map(
        (f) =>
          `<img src="${PHOTO_ASSETS[f.photo] || PHOTO_ASSETS.greens}" alt="${escapeHtml(f.farmerName)}" loading="lazy" />`
      )
      .join('');

    const cropPreview = farmersToPreview
      .flatMap((f) => f.bringing.slice(0, 2))
      .slice(0, 4)
      .map((item) => `<span class="harvest-chip">${escapeHtml(item)}</span>`)
      .join('');

    card.innerHTML = `
      <div class="market-card-top">
        <h3 class="market-card-name">${escapeHtml(market.name)}</h3>
        ${distBadge}
      </div>
      <div class="market-card-meta">
        <span>${escapeHtml(market.city)}, ${escapeHtml(market.state)}</span>
        <span>&middot;</span>
        <span>${escapeHtml(market.hours)}</span>
      </div>
      <div class="harvest-chips" style="margin-bottom: 10px;">${cropPreview}</div>
      <div class="market-farmer-preview">
        <div style="display:flex; align-items:center;">
          <div class="avatar-stack">${avatarsHtml}</div>
          <span class="farmer-count-label">${market.totalGrowers} verified farmers</span>
        </div>
        <span class="market-card-cta">Meet growers &rarr;</span>
      </div>
    `;

    card.addEventListener('click', () => selectMarket(market.id, true));
    card.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        selectMarket(market.id, true);
      }
    });

    fragment.appendChild(card);
  }

  dom.explorerBody.innerHTML = '';
  dom.explorerBody.appendChild(fragment);
  dom.explorerBody.scrollTop = 0;
}

function renderMarketDetailView(market) {
  const dist = state.userPoint
    ? haversineMiles(state.userPoint.lat, state.userPoint.lon, market.lat, market.lon)
    : null;
  const farmers = getFilteredFarmersForMarket(market);
  const displayFarmers = farmers.length > 0 ? farmers : market.farmers;

  dom.explorerKicker.textContent = `${market.city}, ${market.state}${dist !== null ? ` · ${Math.round(dist)} mi from your point` : ''}`;
  dom.explorerTitle.textContent = market.name;
  dom.explorerSub.textContent = `${market.hours} · ${market.setting}`;

  const wrapper = document.createElement('div');

  wrapper.innerHTML = `
    <div class="detail-back-bar">
      <button id="back-to-markets-btn" class="btn-back" type="button">&larr; All nearby markets</button>
      <span class="distance-tag state-badge">${market.totalGrowers} Real Growers</span>
    </div>

    <div class="market-detail-hero">
      <div class="market-detail-banner">
        <img src="${PHOTO_ASSETS.market}" alt="${escapeHtml(market.name)}" />
        <div class="banner-overlay-badges">
          <span class="verified-seal">&#10003; 100% Producer-Only</span>
          ${market.snapEbt ? '<span class="snap-seal">SNAP / EBT &amp; Match</span>' : ''}
        </div>
      </div>
      <div class="market-detail-info">
        <p class="market-detail-address"><strong>${escapeHtml(market.address)}</strong> &middot; ${escapeHtml(market.city)}, ${escapeHtml(market.state)} ${escapeHtml(market.zip)}</p>
        <p class="market-detail-vibe">${escapeHtml(market.vibe)}</p>
        <div class="market-schedule-row">
          <span class="info-tag">${escapeHtml(market.hours)}</span>
          <span class="info-tag">${escapeHtml(market.setting)}</span>
        </div>
      </div>
    </div>

    <div class="roster-heading">
      <h4>Real Farmers Attending This Weekend</h4>
      <span>Showing ${displayFarmers.length} featured</span>
    </div>
  `;

  wrapper.querySelector('#back-to-markets-btn').addEventListener('click', () => {
    state.selectedMarketId = null;
    renderMarketPins();
    renderExplorer();
  });

  const rosterList = document.createElement('div');
  rosterList.style.cssText = 'display:flex; flex-direction:column; gap:11px;';

  for (const farmer of displayFarmers) {
    const saved = isFarmerSaved(market.id, farmer.id);
    const fCard = document.createElement('article');
    fCard.className = 'farmer-row-card';
    fCard.innerHTML = `
      <div class="farmer-row-head">
        <img class="farmer-thumb" src="${PHOTO_ASSETS[farmer.photo] || PHOTO_ASSETS.greens}" alt="${escapeHtml(farmer.farmerName)}" />
        <div class="farmer-row-id">
          <h5 class="farmer-row-farm">${escapeHtml(farmer.farmName)}</h5>
          <div class="farmer-row-person">${escapeHtml(farmer.farmerName)}</div>
          <div class="farmer-origin-line">
            Grown ${farmer.distanceMiles} mi away (${escapeHtml(farmer.originTown)}) &middot; <span style="white-space:nowrap;">${escapeHtml(farmer.stall)}</span>
          </div>
        </div>
      </div>
      <p class="farmer-note-quote">&ldquo;${escapeHtml(farmer.fieldNote)}&rdquo;</p>
      <div class="harvest-chips">
        ${farmer.bringing.map((item) => `<span class="harvest-chip">${escapeHtml(item)}</span>`).join('')}
      </div>
      <div class="farmer-row-actions">
        <button class="btn-meet" type="button">Meet the farmer &amp; story &rarr;</button>
        <button class="btn-save-farmer${saved ? ' saved' : ''}" type="button">
          ${saved ? '&#10003; Saved to List' : '+ Save to List'}
        </button>
      </div>
    `;

    fCard.querySelector('.btn-meet').addEventListener('click', () => openFarmerModal(market, farmer));
    fCard.querySelector('.btn-save-farmer').addEventListener('click', () => toggleSaveFarmer(market.id, farmer.id));

    rosterList.appendChild(fCard);
  }

  wrapper.appendChild(rosterList);
  dom.explorerBody.innerHTML = '';
  dom.explorerBody.appendChild(wrapper);
  dom.explorerBody.scrollTop = 0;
}

// ==========================================================================
// Meet the Farmer Profile Modal
// ==========================================================================
function openFarmerModal(market, farmer) {
  const saved = isFarmerSaved(market.id, farmer.id);
  dom.farmerModalCard.innerHTML = `
    <div class="farmer-modal-hero">
      <img src="${PHOTO_ASSETS[farmer.photo] || PHOTO_ASSETS.greens}" alt="${escapeHtml(farmer.farmerName)} of ${escapeHtml(farmer.farmName)}" />
      <button id="close-farmer-modal-btn" class="modal-close-btn farmer-modal-close" type="button" aria-label="Close farmer profile">&times;</button>
    </div>
    <div class="farmer-modal-body">
      <div class="farmer-modal-kicker">&#10003; Verified Real Farmer &middot; ${escapeHtml(farmer.originTown)}</div>
      <h3 id="farmer-modal-title">${escapeHtml(farmer.farmName)}</h3>
      <p class="farmer-modal-subtitle">
        Grown &amp; staffed in person by <strong>${escapeHtml(farmer.farmerName)}</strong> at ${escapeHtml(market.name)} (${escapeHtml(farmer.stall)})
      </p>

      <div class="farmer-stats-bar">
        <div>
          <div class="fstat-val">${farmer.distanceMiles} miles</div>
          <div class="fstat-lbl">Farm to Market</div>
        </div>
        <div>
          <div class="fstat-val">${farmer.acres} acres</div>
          <div class="fstat-lbl">Working Land</div>
        </div>
        <div>
          <div class="fstat-val">${farmer.yearsFarming} yrs</div>
          <div class="fstat-lbl">Stewardship</div>
        </div>
      </div>

      <div class="farmer-modal-section">
        <h4>This Weekend’s Field Dispatch (Dec 12–13)</h4>
        <p class="farmer-note-quote" style="font-size: 0.9rem;">&ldquo;${escapeHtml(farmer.fieldNote)}&rdquo;</p>
      </div>

      <div class="farmer-modal-section">
        <h4>Fresh on the Table This Weekend</h4>
        <div class="harvest-chips">
          ${farmer.bringing.map((i) => `<span class="harvest-chip" style="font-size:0.8rem; padding:4px 10px;">${escapeHtml(i)}</span>`).join('')}
        </div>
      </div>

      <div class="farmer-modal-section">
        <h4>About the Farm &amp; Growing Practices</h4>
        <p style="margin:0 0 8px; font-size:0.88rem; color:var(--ink-secondary);">${escapeHtml(farmer.bio)}</p>
        <div class="harvest-chips">
          ${farmer.practices.map((p) => `<span class="info-tag">${escapeHtml(p)}</span>`).join('')}
          ${farmer.payments.map((p) => `<span class="info-tag" style="background:var(--sage-soft); color:var(--sage); border-color:transparent;">${escapeHtml(p)}</span>`).join('')}
        </div>
      </div>

      <div class="farmer-modal-footer">
        <div style="font-size:0.8rem; color:var(--ink-secondary);">
          <strong>${escapeHtml(market.hours)}</strong><br />
          ${escapeHtml(market.address)}, ${escapeHtml(market.city)}, ${escapeHtml(market.state)}
        </div>
        <button id="modal-save-farmer-btn" class="btn-primary" type="button">
          ${saved ? '&#10003; Saved in Weekend List' : '+ Add Farmer to Weekend List'}
        </button>
      </div>
    </div>
  `;

  dom.farmerModalBackdrop.classList.add('open');

  document.getElementById('close-farmer-modal-btn').addEventListener('click', closeFarmerModal);
  document.getElementById('modal-save-farmer-btn').addEventListener('click', () => {
    toggleSaveFarmer(market.id, farmer.id);
    openFarmerModal(market, farmer); // refresh button state
  });
}

function closeFarmerModal() {
  dom.farmerModalBackdrop.classList.remove('open');
}

// ==========================================================================
// Weekend Shopping Plan Drawer
// ==========================================================================
function updateBasketBadge() {
  dom.basketCount.textContent = String(state.savedFarmers.length);
}

function renderBasketDrawer() {
  if (state.savedFarmers.length === 0) {
    dom.basketDrawerBody.innerHTML = `
      <div class="empty-state">
        <h4>Your weekend shopping list is empty</h4>
        <p>Explore any market on the United States map and click <strong>+ Save to List</strong> on real farmers you want to visit Saturday or Sunday.</p>
      </div>
    `;
    return;
  }

  const frag = document.createDocumentFragment();
  for (const item of state.savedFarmers) {
    const market = state.markets.find((m) => m.id === item.marketId);
    const farmer = market?.farmers.find((f) => f.id === item.farmerId);
    if (!market || !farmer) continue;

    const card = document.createElement('div');
    card.className = 'saved-item-card';
    card.innerHTML = `
      <div class="saved-item-top">
        <div>
          <div style="font-family:var(--font-serif); font-weight:700; font-size:0.98rem;">${escapeHtml(farmer.farmName)}</div>
          <div style="font-size:0.8rem; color:var(--ink-secondary);">${escapeHtml(farmer.farmerName)} &middot; ${escapeHtml(farmer.stall)}</div>
        </div>
        <button class="saved-item-remove" type="button">Remove</button>
      </div>
      <div style="font-family:var(--font-mono); font-size:0.72rem; color:var(--sage); font-weight:600;">
        ${escapeHtml(market.name)} (${escapeHtml(market.city)}, ${escapeHtml(market.state)}) &middot; ${escapeHtml(market.hours)}
      </div>
      <div class="harvest-chips" style="margin-top:4px;">
        ${farmer.bringing.map((b) => `<span class="harvest-chip">${escapeHtml(b)}</span>`).join('')}
      </div>
    `;
    card.querySelector('.saved-item-remove').addEventListener('click', () => {
      toggleSaveFarmer(market.id, farmer.id);
    });
    frag.appendChild(card);
  }

  const clearBtn = document.createElement('button');
  clearBtn.className = 'btn-secondary';
  clearBtn.type = 'button';
  clearBtn.style.marginTop = '8px';
  clearBtn.textContent = 'Clear Weekend Plan';
  clearBtn.addEventListener('click', () => {
    state.savedFarmers = [];
    saveBasketToStorage();
    updateBasketBadge();
    renderBasketDrawer();
    renderExplorer();
    showToast('Cleared your Weekend List');
  });
  frag.appendChild(clearBtn);

  dom.basketDrawerBody.innerHTML = '';
  dom.basketDrawerBody.appendChild(frag);
}

// ==========================================================================
// Below-Map Editorial Real Growers Spotlight
// ==========================================================================
function renderSpotlightGrid() {
  // Gather diverse featured growers across different states & photos
  const allPairs = [];
  for (const m of state.markets) {
    for (const f of m.farmers) {
      allPairs.push({ market: m, farmer: f });
    }
  }

  // Pick 4 distinct photo archetypes starting from spotlightOffset
  const picked = [];
  const usedStates = new Set();
  const usedPhotos = new Set();
  const len = allPairs.length;

  for (let i = 0; i < len && picked.length < 4; i++) {
    const item = allPairs[(state.spotlightOffset + i * 5) % len];
    if (!usedStates.has(item.market.state) && !usedPhotos.has(item.farmer.photo)) {
      picked.push(item);
      usedStates.add(item.market.state);
      usedPhotos.add(item.farmer.photo);
    }
  }

  dom.spotlightGrid.innerHTML = '';
  for (const { market, farmer } of picked) {
    const card = document.createElement('article');
    card.className = 'spotlight-card';
    card.innerHTML = `
      <div class="spotlight-photo">
        <img src="${PHOTO_ASSETS[farmer.photo] || PHOTO_ASSETS.greens}" alt="${escapeHtml(farmer.farmerName)}" loading="lazy" />
        <span class="spotlight-photo-badge">${farmer.distanceMiles} mi from farm</span>
      </div>
      <div class="spotlight-content">
        <div class="spotlight-loc">${escapeHtml(market.city)}, ${escapeHtml(market.state)} &middot; ${escapeHtml(farmer.days.join(' & '))}</div>
        <h3>${escapeHtml(farmer.farmName)}</h3>
        <p class="spotlight-farmer">${escapeHtml(farmer.farmerName)} &middot; ${escapeHtml(farmer.originTown)}</p>
        <p class="spotlight-quote">&ldquo;${escapeHtml(farmer.fieldNote)}&rdquo;</p>
        <div class="harvest-chips" style="margin-bottom:4px;">
          ${farmer.bringing.slice(0, 3).map((b) => `<span class="harvest-chip">${escapeHtml(b)}</span>`).join('')}
        </div>
        <div class="spotlight-footer">
          <span>${escapeHtml(market.name)}</span>
          <span>Find on map &rarr;</span>
        </div>
      </div>
    `;

    card.addEventListener('click', () => {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      dropUserLocation(market.lat, market.lon, `${market.city}, ${market.state}`, market.state, 2.45);
      selectMarket(market.id, true);
    });

    dom.spotlightGrid.appendChild(card);
  }
}

// ==========================================================================
// Smart Location, Farmer & Crop Search Autocomplete
// ==========================================================================
function buildSearchResults(rawQuery) {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return [];

  const results = [];

  // 1. Exact/Prefix State matches
  for (const st of US_STATES) {
    if (st.name.toLowerCase().startsWith(q) || st.abbr.toLowerCase() === q) {
      results.push({
        type: 'state',
        title: st.name,
        sub: `Explore weekend markets across ${st.name}`,
        tag: 'State',
        payload: st,
      });
    }
  }

  // 2. City or ZIP matches
  for (const place of US_PLACES) {
    if (
      place.label.toLowerCase().includes(q) ||
      place.zip.startsWith(q)
    ) {
      results.push({
        type: 'place',
        title: place.label,
        sub: `ZIP ${place.zip} · Drop pin & show nearby farmers`,
        tag: 'Location',
        payload: place,
      });
    }
  }

  // 3. Market name matches
  for (const m of state.markets) {
    if (m.name.toLowerCase().includes(q)) {
      results.push({
        type: 'market',
        title: m.name,
        sub: `${m.city}, ${m.state} · ${m.hours}`,
        tag: 'Market',
        payload: m,
      });
    }
  }

  // 4. Real Farmer & Seasonal Crop matches
  for (const m of state.markets) {
    for (const f of m.farmers) {
      const cropHit = f.bringing.find((b) => b.toLowerCase().includes(q));
      if (
        f.farmName.toLowerCase().includes(q) ||
        f.farmerName.toLowerCase().includes(q) ||
        cropHit
      ) {
        results.push({
          type: 'farmer',
          title: f.farmName,
          sub: `${f.farmerName} · ${m.city}, ${m.state}${cropHit ? ` · Bringing ${cropHit}` : ''}`,
          tag: cropHit ? 'Harvest' : 'Farmer',
          payload: { market: m, farmer: f },
        });
      }
    }
  }

  // Dedupe & limit to 8 crisp options
  const seen = new Set();
  const unique = [];
  for (const r of results) {
    const key = `${r.type}:${r.title}`;
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(r);
    }
    if (unique.length >= 8) break;
  }

  // Also allow generic crop filter if user typed a food word
  if (q.length >= 3 && unique.some((u) => u.tag === 'Harvest')) {
    unique.unshift({
      type: 'crop',
      title: `Filter all U.S. farmers bringing "${rawQuery.trim()}"`,
      sub: 'Highlights every weekend market with this harvest on the map',
      tag: 'Filter',
      payload: rawQuery.trim(),
    });
  }

  return unique;
}

function renderSearchDropdown(matches) {
  state.searchMatches = matches;
  state.searchActiveIdx = -1;

  if (matches.length === 0) {
    dom.searchDropdown.classList.remove('open');
    dom.searchDropdown.innerHTML = '';
    return;
  }

  dom.searchDropdown.innerHTML = matches
    .map(
      (m, idx) => `
      <button class="search-option" type="button" data-idx="${idx}" role="option">
        <div>
          <div class="search-option-main">${escapeHtml(m.title)}</div>
          <div class="search-option-sub">${escapeHtml(m.sub)}</div>
        </div>
        <span class="search-option-tag">${escapeHtml(m.tag)}</span>
      </button>
    `
    )
    .join('');

  dom.searchDropdown.querySelectorAll('.search-option').forEach((btn) => {
    btn.addEventListener('click', () => executeSearchSelection(matches[Number(btn.dataset.idx)]));
  });

  dom.searchDropdown.classList.add('open');
}

function executeSearchSelection(item) {
  dom.searchDropdown.classList.remove('open');
  dom.searchInput.blur();
  if (!item) return;

  if (item.type === 'state') {
    dom.searchInput.value = item.payload.name;
    dom.searchClearBtn.classList.add('visible');
    selectStateOnly(item.payload.abbr);
  } else if (item.type === 'place') {
    dom.searchInput.value = item.payload.label;
    dom.searchClearBtn.classList.add('visible');
    state.cropQuery = '';
    dropUserLocation(item.payload.lat, item.payload.lon, item.payload.label, item.payload.state, 2.35);
  } else if (item.type === 'market') {
    dom.searchInput.value = item.payload.name;
    dom.searchClearBtn.classList.add('visible');
    state.cropQuery = '';
    dropUserLocation(item.payload.lat, item.payload.lon, `${item.payload.city}, ${item.payload.state}`, item.payload.state, 2.5);
    selectMarket(item.payload.id, true);
  } else if (item.type === 'farmer') {
    const { market, farmer } = item.payload;
    dom.searchInput.value = farmer.farmName;
    dom.searchClearBtn.classList.add('visible');
    state.cropQuery = '';
    dropUserLocation(market.lat, market.lon, `${market.city}, ${market.state}`, market.state, 2.5);
    selectMarket(market.id, true);
    openFarmerModal(market, farmer);
  } else if (item.type === 'crop') {
    state.cropQuery = item.payload;
    state.selectedMarketId = null;
    dom.searchClearBtn.classList.add('visible');
    renderMarketPins();
    renderExplorer();
    animateViewBox(BASE_VB, 380);
  }
}

// ==========================================================================
// Map Pointer Interaction (Click-to-Drop-Pin + Smooth Pan + Wheel Zoom)
// ==========================================================================
function bindMapInteractions() {
  const vp = dom.mapViewport;

  vp.addEventListener('pointerdown', (ev) => {
    if (ev.target.closest('.market-pin')) return;
    if (ev.button !== 0) return;
    state.isDragging = true;
    state.dragMoved = false;
    state.dragStartClient = { x: ev.clientX, y: ev.clientY };
    state.dragStartVB = { ...state.viewBox };
    vp.setPointerCapture?.(ev.pointerId);
  });

  vp.addEventListener('pointermove', (ev) => {
    if (!state.isDragging) return;
    const dx = ev.clientX - state.dragStartClient.x;
    const dy = ev.clientY - state.dragStartClient.y;
    if (Math.hypot(dx, dy) > 6) {
      state.dragMoved = true;
      vp.classList.add('is-dragging');
    }
    if (state.dragMoved && getZoomLevel() > 1.03) {
      const rect = dom.svg.getBoundingClientRect();
      const scaleX = state.dragStartVB.w / rect.width;
      const scaleY = state.dragStartVB.h / rect.height;
      applyViewBox(
        clampViewBox({
          x: state.dragStartVB.x - dx * scaleX,
          y: state.dragStartVB.y - dy * scaleY,
          w: state.dragStartVB.w,
          h: state.dragStartVB.h,
        })
      );
    }
  });

  const endPointer = (ev) => {
    if (!state.isDragging) return;
    const wasDrag = state.dragMoved;
    state.isDragging = false;
    state.dragMoved = false;
    vp.classList.remove('is-dragging');

    if (!wasDrag) {
      // User clicked a point on the U.S. map! Drop their exact location pin!
      const stateEl = document.elementFromPoint(ev.clientX, ev.clientY)?.closest?.('.state-path');
      const stateAbbr = stateEl?.dataset?.state || null;
      const svgPt = clientToSvgPoint(ev.clientX, ev.clientY);

      // Ignore clicks far outside the map landmass unless clicking a state or inside AK/HI insets
      const geo = invertAlbersUsa(svgPt.x, svgPt.y, stateAbbr);
      if (!geo) return;

      const [lon, lat] = geo;
      // Validate reasonable U.S. bounds
      if (stateAbbr || (lat >= 18 && lat <= 72 && lon >= -172 && lon <= -65)) {
        const zoomTarget = Math.max(getZoomLevel(), 2.1);
        dropUserLocation(lat, lon, null, stateAbbr, Math.min(3.0, zoomTarget));
      }
    }
  };

  vp.addEventListener('pointerup', endPointer);
  vp.addEventListener('pointercancel', () => {
    state.isDragging = false;
    state.dragMoved = false;
    vp.classList.remove('is-dragging');
  });

  // Mouse wheel zoom centered on cursor
  vp.addEventListener(
    'wheel',
    (ev) => {
      if (!ev.ctrlKey && Math.abs(ev.deltaY) < 4) return;
      ev.preventDefault();
      const svgPt = clientToSvgPoint(ev.clientX, ev.clientY);
      const factor = ev.deltaY < 0 ? 1.24 : 1 / 1.24;
      zoomBy(factor, svgPt.x, svgPt.y);
    },
    { passive: false }
  );
}

// ==========================================================================
// Controls, Filters & Modals Wiring
// ==========================================================================
function populateControls() {
  // Category pills
  dom.categoryPills.innerHTML = CATEGORIES.map(
    (c) =>
      `<button class="cat-pill${c.id === 'all' ? ' active' : ''}" data-cat="${c.id}" type="button" role="tab">${escapeHtml(c.label)}</button>`
  ).join('');

  dom.categoryPills.querySelectorAll('.cat-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.categoryFilter = btn.dataset.cat;
      syncFilterUI();
      renderMarketPins();
      renderExplorer();
    });
  });

  // Region jump dropdown
  for (const r of REGIONS) {
    const opt = document.createElement('option');
    opt.value = r.id;
    opt.textContent = r.label;
    dom.regionJumpSelect.appendChild(opt);
  }

  dom.regionJumpSelect.addEventListener('change', () => {
    const r = REGIONS.find((x) => x.id === dom.regionJumpSelect.value);
    if (!r) return;
    if (r.id === 'ak-hi') {
      dropUserLocation(21.27, -157.8, 'Honolulu, HI', 'HI', 2.4);
    } else {
      dropUserLocation(r.lat, r.lon, r.label, null, r.zoom);
      state.radiusMiles = 300;
      syncRadiusChipUI();
      renderUserLocationOnMap();
      renderMarketPins();
      renderExplorer();
    }
  });

  // Populate Add Farmer market select
  const sortedMarkets = [...state.markets].sort((a, b) => a.state.localeCompare(b.state) || a.city.localeCompare(b.city));
  dom.inputMarketCity.innerHTML = sortedMarkets
    .map((m) => `<option value="${m.id}">${escapeHtml(m.city)}, ${escapeHtml(m.state)} — ${escapeHtml(m.name)}</option>`)
    .join('');

  updateGlobalMetrics();
}

function updateGlobalMetrics() {
  dom.metricMarkets.textContent = String(state.markets.length);
  const totalGrowers = state.markets.reduce((sum, m) => sum + m.totalGrowers, 0);
  dom.metricFarmers.textContent = `${totalGrowers.toLocaleString()}+`;
}

function syncFilterUI() {
  document.querySelectorAll('.day-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.day === state.dayFilter);
  });
  dom.categoryPills.querySelectorAll('.cat-pill').forEach((b) => {
    b.classList.toggle('active', b.dataset.cat === state.categoryFilter);
  });
}

function bindGlobalEvents() {
  // Day segmented buttons
  document.querySelectorAll('.day-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.dayFilter = btn.dataset.day;
      syncFilterUI();
      renderMarketPins();
      renderExplorer();
    });
  });

  // SNAP toggle
  dom.snapOnlyCheckbox.addEventListener('change', () => {
    state.snapOnly = dom.snapOnlyCheckbox.checked;
    renderMarketPins();
    renderExplorer();
  });

  // Radius chips
  dom.radiusBar.querySelectorAll('.radius-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.radiusMiles = Number(btn.dataset.radius);
      syncRadiusChipUI();
      renderUserLocationOnMap();
      renderMarketPins();
      renderExplorer();
    });
  });

  dom.resetPointBtn.addEventListener('click', resetMapToFullUS);
  dom.brandHomeLink.addEventListener('click', (ev) => {
    ev.preventDefault();
    resetMapToFullUS();
  });

  // Zoom controls
  dom.zoomInBtn.addEventListener('click', () => zoomBy(1.45));
  dom.zoomOutBtn.addEventListener('click', () => zoomBy(1 / 1.45));
  dom.zoomResetBtn.addEventListener('click', () => animateViewBox(BASE_VB, 420));

  // Search box
  dom.searchInput.addEventListener('input', () => {
    const val = dom.searchInput.value;
    dom.searchClearBtn.classList.toggle('visible', val.length > 0);
    renderSearchDropdown(buildSearchResults(val));
  });

  dom.searchInput.addEventListener('focus', () => {
    if (dom.searchInput.value.trim()) {
      renderSearchDropdown(buildSearchResults(dom.searchInput.value));
    }
  });

  dom.searchInput.addEventListener('keydown', (ev) => {
    if (!dom.searchDropdown.classList.contains('open')) return;
    const opts = dom.searchDropdown.querySelectorAll('.search-option');
    if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      state.searchActiveIdx = Math.min(opts.length - 1, state.searchActiveIdx + 1);
      opts.forEach((o, i) => o.classList.toggle('active', i === state.searchActiveIdx));
    } else if (ev.key === 'ArrowUp') {
      ev.preventDefault();
      state.searchActiveIdx = Math.max(0, state.searchActiveIdx - 1);
      opts.forEach((o, i) => o.classList.toggle('active', i === state.searchActiveIdx));
    } else if (ev.key === 'Enter') {
      ev.preventDefault();
      const target = state.searchMatches[Math.max(0, state.searchActiveIdx)];
      if (target) executeSearchSelection(target);
    } else if (ev.key === 'Escape') {
      dom.searchDropdown.classList.remove('open');
    }
  });

  dom.searchClearBtn.addEventListener('click', () => {
    dom.searchInput.value = '';
    dom.searchClearBtn.classList.remove('visible');
    dom.searchDropdown.classList.remove('open');
    if (state.cropQuery) {
      state.cropQuery = '';
      renderMarketPins();
      renderExplorer();
    }
  });

  document.addEventListener('click', (ev) => {
    if (!ev.target.closest('.search-box')) {
      dom.searchDropdown.classList.remove('open');
    }
  });

  // Geolocation "Near Me" button
  dom.useLocationBtn.addEventListener('click', () => {
    if (!navigator.geolocation) {
      showToast('Browser geolocation unavailable—click directly on your spot on the U.S. map!');
      return;
    }
    dom.useLocationBtn.classList.add('locating');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        dom.useLocationBtn.classList.remove('locating');
        const { latitude, longitude } = pos.coords;
        const pt = projectAlbersUsa(longitude, latitude);
        if (pt && latitude >= 18 && latitude <= 72 && longitude >= -172 && longitude <= -65) {
          dropUserLocation(latitude, longitude, `Your Location (${nearestKnownPlace(latitude, longitude)})`, null, 2.4);
          showToast('Pinned your U.S. location on the map!');
        } else {
          showToast('Location outside the U.S.—click anywhere on the map to explore American farmers!');
        }
      },
      () => {
        dom.useLocationBtn.classList.remove('locating');
        showToast('Location permission declined—click anywhere on the U.S. map or search your city!');
      },
      { timeout: 6000 }
    );
  });

  // Spotlight shuffle
  dom.shuffleSpotlightBtn.addEventListener('click', () => {
    state.spotlightOffset += 4;
    renderSpotlightGrid();
  });

  // Farmer Modal close
  dom.farmerModalBackdrop.addEventListener('click', (ev) => {
    if (ev.target === dom.farmerModalBackdrop) closeFarmerModal();
  });

  // Basket Drawer
  dom.openBasketBtn.addEventListener('click', () => {
    renderBasketDrawer();
    dom.basketBackdrop.classList.add('open');
  });
  dom.closeBasketBtn.addEventListener('click', () => dom.basketBackdrop.classList.remove('open'));
  dom.basketBackdrop.addEventListener('click', (ev) => {
    if (ev.target === dom.basketBackdrop) dom.basketBackdrop.classList.remove('open');
  });

  // Add a Real Farmer Modal
  const openAddModal = () => dom.addFarmerBackdrop.classList.add('open');
  const closeAddModal = () => dom.addFarmerBackdrop.classList.remove('open');

  dom.openAddFarmerBtn.addEventListener('click', openAddModal);
  dom.closeAddFarmerBtn.addEventListener('click', closeAddModal);
  dom.cancelAddFarmerBtn.addEventListener('click', closeAddModal);
  dom.addFarmerBackdrop.addEventListener('click', (ev) => {
    if (ev.target === dom.addFarmerBackdrop) closeAddModal();
  });

  dom.addFarmerForm.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const fd = new FormData(dom.addFarmerForm);
    const marketId = fd.get('marketId');
    const market = state.markets.find((m) => m.id === marketId);
    if (!market) return;

    const category = fd.get('category');
    const photoMap = {
      produce: 'greens',
      orchard: 'orchard',
      'meat-eggs': 'ranch',
      dairy: 'dairy',
      'honey-maple': 'honey',
      'bakery-grains': 'honey',
    };

    const originRaw = String(fd.get('originTown') || '').trim();
    const distMatch = originRaw.match(/(\d+)\s*mi/i);
    const distanceMiles = distMatch ? Number(distMatch[1]) : 25;
    const originClean = originRaw.replace(/\(\s*\d+\s*mi.*?\)/i, '').trim() || `${market.city} Area`;

    const newFarmer = {
      id: `custom-${Date.now()}`,
      farmerName: String(fd.get('farmerName')).trim(),
      farmName: String(fd.get('farmName')).trim(),
      originTown: originClean,
      distanceMiles,
      acres: 28,
      yearsFarming: 8,
      stall: String(fd.get('stall')).trim(),
      days: [...market.days],
      category,
      practices: ['Producer-Only Verified', 'Community Listed'],
      photo: photoMap[category] || 'greens',
      bringing: String(fd.get('bringing'))
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      fieldNote: String(fd.get('fieldNote')).trim(),
      payments: ['Cash', 'Card', 'SNAP/EBT'],
      bio: `Local grower attending ${market.name} directly from ${originClean}.`,
    };

    market.farmers.unshift(newFarmer);
    market.totalGrowers += 1;

    try {
      const existing = JSON.parse(localStorage.getItem('fm_custom_farmers_v1') || '[]');
      existing.push({ marketId, farmer: newFarmer });
      localStorage.setItem('fm_custom_farmers_v1', JSON.stringify(existing));
    } catch {
      // ignore storage errors
    }

    dom.addFarmerForm.reset();
    closeAddModal();
    updateGlobalMetrics();
    dropUserLocation(market.lat, market.lon, `${market.city}, ${market.state}`, market.state, 2.5);
    selectMarket(market.id, true);
    showToast(`Published ${newFarmer.farmName} to ${market.name}!`);
  });

  // Escape closes modals/drawer
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      closeFarmerModal();
      dom.addFarmerBackdrop.classList.remove('open');
      dom.basketBackdrop.classList.remove('open');
      dom.searchDropdown.classList.remove('open');
    }
  });
}

// ==========================================================================
// Initialize App
// ==========================================================================
function init() {
  loadPersistedData();
  populateControls();
  buildStaticStates();
  renderMarketPins();
  renderExplorer();
  renderSpotlightGrid();
  updateBasketBadge();
  bindMapInteractions();
  bindGlobalEvents();
}

init();
