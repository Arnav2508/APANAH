/**
 * Apanah Frontend Reactive Client
 * Orchestrates Point-of-Sale, Multimodal Ingestion, Dynamic Recipe BOM,
 * and Real-Time Financial Telemetry.
 */

// Application State
const state = {
  menu: [],
  inventory: [],
  cart: {}, // { menuItemId: quantity }
  activeCategory: 'all',
  paymentMode: 'UPI',
  activeExtractedBill: null,
  dashboardMetrics: null,
  uploadedBillFile: null,
  uploadedBillPreviewUrl: null,
  ocrStatus: { geminiConfigured: false },
  geminiApiKey: (typeof localStorage !== 'undefined' && localStorage.getItem('apanah_gemini_key')) || '',
  geminiModel: (typeof localStorage !== 'undefined' && localStorage.getItem('apanah_gemini_model')) || 'auto',
  listenersBound: false
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Subtle audio chime for cashier feedback
function playChime(success = true) {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    
    if (success) {
      osc.frequency.setValueAtTime(587.33, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.12);
    } else {
      osc.frequency.setValueAtTime(260, ctx.currentTime);
      osc.frequency.linearRampToValueAtTime(180, ctx.currentTime + 0.18);
    }
    
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.2);
    osc.start();
    osc.stop(ctx.currentTime + 0.2);
  } catch (e) {
    // AudioContext might be blocked until user gesture, safe to ignore
  }
}

// Toast notification helper
function showToast(message, type = 'success') {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = 'toast-item pointer-events-auto';
  toast.textContent = message;

  container.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    setTimeout(() => toast.remove(), 200);
  }, 2800);
}

// 1. Initial Data Fetching
async function initApp() {
  if (!state.listenersBound) {
    setupEventListeners();
    state.listenersBound = true;
  }
  await Promise.all([
    fetchMenu(),
    fetchInventory(),
    fetchDashboardMetrics(),
    fetchOcrStatus()
  ]);
  renderPOSMenu();
  renderInventoryTable();
  renderRecipeInspector();
  renderWeeklyAuditTable();
  if (window.lucide) window.lucide.createIcons();
}

async function fetchJsonChecked(url) {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Server returned HTTP ${res.status} for ${url}`);
  }
  return res.json();
}

async function fetchMenu() {
  try {
    const data = await fetchJsonChecked('/api/menu');
    if (data.success) {
      state.menu = data.data;
    }
  } catch (err) {
    console.error("Failed to fetch menu:", err);
    showToast(`Failed to load menu: ${err.message}`, 'error');
  }
}

async function fetchInventory() {
  try {
    const data = await fetchJsonChecked('/api/inventory');
    if (data.success) {
      state.inventory = data.data;
    }
  } catch (err) {
    console.error("Failed to fetch inventory:", err);
    showToast(`Failed to load stock: ${err.message}`, 'error');
  }
}

async function fetchDashboardMetrics() {
  try {
    const data = await fetchJsonChecked('/api/analytics/dashboard');
    if (data.success) {
      state.dashboardMetrics = data.data;
      updateHeaderTicker(data.data);
      renderDashboard(data.data);
    }
  } catch (err) {
    console.error("Failed to fetch dashboard metrics:", err);
  }
}

async function fetchOcrStatus() {
  try {
    const data = await fetchJsonChecked('/api/bills/ocr-status');
    if (data.success && data.data) {
      state.ocrStatus = data.data;
    }
  } catch (err) {
    // Non-fatal
  }
  updateOcrEngineBadge();
}

function updateOcrEngineBadge() {
  const badge = document.getElementById('ocr-engine-badge');
  const keyInput = document.getElementById('gemini-key-input');
  const keyHelp = document.getElementById('ocr-key-help');
  const keyDetails = document.getElementById('ocr-key-details');
  if (keyInput && state.geminiApiKey && !keyInput.value) {
    keyInput.value = state.geminiApiKey;
  }
  const hasVision = Boolean(state.ocrStatus.geminiConfigured || state.geminiApiKey);
  if (keyDetails && !hasVision) {
    keyDetails.open = true;
  }
  if (badge) {
    badge.innerText = hasVision ? 'Vision AI active' : 'Local OCR + Manual';
    badge.className = hasVision
      ? 'text-[11px] px-1.5 py-0.5 border border-[#185E39] text-[#185E39] bg-[#EEF7F2]'
      : 'text-[11px] px-1.5 py-0.5 border border-[#D8D3C7] text-[#525B6C] bg-[#F7F5F0]';
  }
  if (keyHelp && state.ocrStatus.geminiConfigured) {
    keyHelp.innerText = 'Server Gemini Vision AI is active for handwritten & printed bills. You can optionally override it with your own key here.';
  }
}

// Header Ticker Update
function updateHeaderTicker(metrics) {
  const tickerSales = document.getElementById('ticker-sales');
  const tickerProfit = document.getElementById('ticker-profit');
  const tickerAlerts = document.getElementById('ticker-alerts');

  if (tickerSales) tickerSales.innerText = `₹${(metrics.overview.totalRevenue || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`;
  if (tickerProfit) tickerProfit.innerText = `₹${(metrics.overview.grossProfit || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`;
  if (tickerAlerts) {
    const count = metrics.overview.lowStockCount || 0;
    tickerAlerts.innerText = `${count} ${count === 1 ? 'item' : 'items'}`;
  }
}

// 2. POS Component & Cart Engine
function renderPOSMenu() {
  const container = document.getElementById('pos-menu-grid');
  if (!container) return;

  const filtered = state.menu.filter(item => {
    const matchesCat = state.activeCategory === 'all' || item.category === state.activeCategory;
    const searchVal = (document.getElementById('pos-search')?.value || '').toLowerCase();
    const matchesSearch = !searchVal || item.name.toLowerCase().includes(searchVal);
    return matchesCat && matchesSearch;
  });

  if (filtered.length === 0) {
    container.innerHTML = `<div class="col-span-full py-8 text-center text-[#7D8696] text-xs">No matching dishes or products.</div>`;
    return;
  }

  container.innerHTML = filtered.map(item => {
    const inCartQty = state.cart[item.id] || 0;
    const ingredientCount = item.recipe ? item.recipe.length : 0;

    return `
      <div class="menu-card ${inCartQty > 0 ? 'in-cart' : ''} flex flex-col justify-between"
           onclick="handleAddToCart('${item.id}')">
        <div>
          <div class="flex items-baseline justify-between mb-1">
            <span class="text-xs text-[#7D8696]">${item.category}</span>
            ${inCartQty > 0 ? `<span class="text-xs font-bold text-[#C8511B]">${inCartQty} in cart</span>` : ''}
          </div>
          <h4 class="font-semibold text-xs text-[#141923] leading-snug">${item.name}</h4>
          <p class="text-[12px] text-[#525B6C] mt-0.5 line-clamp-1">${item.description}</p>
        </div>

        <div class="mt-2.5 pt-2 border-t border-[#ECE9E1] flex items-baseline justify-between">
          <span class="font-serif font-bold text-sm text-[#141923] tabular">₹${item.price}</span>
          <span class="text-[11px] text-[#7D8696]">
            ${ingredientCount} ${ingredientCount === 1 ? 'ingredient' : 'ingredients'}
          </span>
        </div>
      </div>
    `;
  }).join('');

  if (window.lucide) window.lucide.createIcons();
}

window.handleAddToCart = function(menuItemId) {
  state.cart[menuItemId] = (state.cart[menuItemId] || 0) + 1;
  renderPOSMenu();
  renderCart();
  playChime(true);
};

window.handleUpdateCartQty = function(menuItemId, delta) {
  const current = state.cart[menuItemId] || 0;
  const newQty = current + delta;
  if (newQty <= 0) {
    delete state.cart[menuItemId];
  } else {
    state.cart[menuItemId] = newQty;
  }
  renderPOSMenu();
  renderCart();
};

async function renderCart() {
  const cartList = document.getElementById('pos-cart-list');
  const marginEl = document.getElementById('pos-margin');
  const totalEl = document.getElementById('pos-total');
  const checkoutBtn = document.getElementById('btn-checkout');
  const bomPreview = document.getElementById('cart-bom-preview');
  const bomSummary = document.getElementById('bom-deduction-summary');
  const bomEstCogs = document.getElementById('bom-est-cogs');

  const cartEntries = Object.entries(state.cart);

  if (cartEntries.length === 0) {
    cartList.innerHTML = `
      <div class="text-center py-8 text-[#7D8696] text-xs">
        Bill is empty. Tap any dish on the left.
      </div>
    `;
    marginEl.innerText = '₹0.00 (0%)';
    totalEl.innerText = '₹0.00';
    checkoutBtn.disabled = true;
    bomPreview.classList.add('hidden');
    return;
  }

  checkoutBtn.disabled = false;
  let totalRevenue = 0;
  const orderItemsForSimulation = [];

  const cartHtml = cartEntries.map(([menuId, qty]) => {
    const item = state.menu.find(m => m.id === menuId);
    if (!item) return '';

    const lineTotal = item.price * qty;
    totalRevenue += lineTotal;
    orderItemsForSimulation.push({ menuItemId: menuId, quantity: qty });

    return `
      <div class="py-1.5 border-b border-[#ECE9E1] flex items-center justify-between text-xs">
        <div class="flex-1 pr-2">
          <span class="font-medium text-[#141923]">${item.name}</span>
          <span class="text-[#7D8696] block text-[11px]">₹${item.price} × ${qty}</span>
        </div>
        <div class="flex items-center space-x-2">
          <div class="inline-flex border border-[#D8D3C7] bg-white">
            <button class="px-2 py-0.5 text-[#525B6C] hover:bg-[#F0EDE5]" onclick="handleUpdateCartQty('${menuId}', -1)">−</button>
            <span class="px-2 py-0.5 font-semibold text-xs tabular text-[#141923]">${qty}</span>
            <button class="px-2 py-0.5 text-[#525B6C] hover:bg-[#F0EDE5]" onclick="handleUpdateCartQty('${menuId}', 1)">+</button>
          </div>
          <span class="font-semibold text-[#141923] min-w-[48px] text-right tabular">₹${lineTotal}</span>
        </div>
      </div>
    `;
  }).join('');

  cartList.innerHTML = cartHtml;
  totalEl.innerText = `₹${totalRevenue.toFixed(2)}`;

  // Simulate BOM recipe deduction in real time
  try {
    const simRes = await fetch('/api/pos/simulate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: orderItemsForSimulation })
    });
    const simData = await simRes.json();
    if (simData.success) {
      const sim = simData.data;
      marginEl.innerText = `₹${sim.profit.toFixed(2)} (${sim.margin}%)`;
      bomPreview.classList.remove('hidden');
      bomEstCogs.innerText = `COGS: ₹${sim.cogs.toFixed(2)}`;
      
      const deductions = sim.recipePreview.slice(0, 3).map(d => `${d.rawName}: -${d.deduction}`).join(', ');
      bomSummary.innerText = `Deducting ${deductions}${sim.recipePreview.length > 3 ? '...' : ''}`;
    }
  } catch (err) {
    console.error("Simulation error:", err);
  }
}

// POS Checkout
async function handleCheckout() {
  const checkoutBtn = document.getElementById('btn-checkout');
  const cartEntries = Object.entries(state.cart);
  if (cartEntries.length === 0) return;

  checkoutBtn.disabled = true;
  checkoutBtn.innerText = "Deducting stock...";

  const orderPayload = {
    items: cartEntries.map(([menuItemId, quantity]) => ({ menuItemId, quantity })),
    paymentMode: state.paymentMode
  };

  try {
    const res = await fetch('/api/pos/order', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(orderPayload)
    });
    const data = await res.json();

    if (data.success) {
      playChime(true);
      showToast(`Sale recorded: ₹${data.data.totalRevenue} (${data.data.paymentMode}). Stock deducted.`, 'success');
      
      state.cart = {};
      
      await Promise.all([
        fetchInventory(),
        fetchDashboardMetrics()
      ]);

      renderPOSMenu();
      renderCart();
      renderInventoryTable();
      renderWeeklyAuditTable();
    } else {
      playChime(false);
      showToast(`Order failed: ${data.error}`, 'error');
    }
  } catch (err) {
    playChime(false);
    showToast(`Error: ${err.message}`, 'error');
  } finally {
    checkoutBtn.disabled = false;
    checkoutBtn.innerText = "Record sale and deduct stock";
  }
}

// 3. Multimodal OCR, Handwriting Recognition & Manual Supplier Bill Ingestion
let tesseractLoaderPromise = null;

function loadTesseractJs() {
  if (window.Tesseract) return Promise.resolve(window.Tesseract);
  if (tesseractLoaderPromise) return tesseractLoaderPromise;
  tesseractLoaderPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
    script.async = true;
    script.onload = () => resolve(window.Tesseract);
    script.onerror = () => reject(new Error('Could not load browser OCR library'));
    document.head.appendChild(script);
  });
  return tesseractLoaderPromise;
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Failed to read file'));
    reader.readAsDataURL(file);
  });
}

async function prepareBillImage(file) {
  if (!file || !file.type || !file.type.startsWith('image/')) {
    return { uploadFile: file, previewUrl: null, ocrDataUrl: null };
  }

  const rawDataUrl = await readFileAsDataUrl(file);
  const img = new Image();
  await new Promise((resolve, reject) => {
    img.onload = resolve;
    img.onerror = reject;
    img.src = rawDataUrl;
  });

  // Resize oversized mobile photos to keep payload under Vercel's 4.5MB limit
  const maxDim = 1600;
  let { width, height } = img;
  if (width > maxDim || height > maxDim) {
    const scale = Math.min(maxDim / width, maxDim / height);
    width = Math.round(width * scale);
    height = Math.round(height * scale);
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, width, height);

  let uploadFile = file;
  if (file.size > 1.2 * 1024 * 1024 || width !== img.width) {
    const blob = await new Promise(res => canvas.toBlob(res, 'image/jpeg', 0.86));
    if (blob) {
      const safeName = (file.name || 'bill.jpg').replace(/\.[^.]+$/, '') + '.jpg';
      uploadFile = new File([blob], safeName, { type: 'image/jpeg' });
    }
  }

  // Create cropped, upscaled, Otsu-binarized canvas for local OCR fallback on handwritten/paper bills
  const srcCtx = canvas.getContext('2d');
  const srcImg = srcCtx.getImageData(0, 0, width, height);
  const sData = srcImg.data;
  const hist = new Array(256).fill(0);
  const grayBuf = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < sData.length; i += 4, p++) {
    const g = Math.round(0.299 * sData[i] + 0.587 * sData[i + 1] + 0.114 * sData[i + 2]);
    grayBuf[p] = g;
    hist[g]++;
  }

  // Otsu threshold to cleanly separate pen ink from paper background
  let totalPixels = width * height;
  let sumAll = 0;
  for (let t = 0; t < 256; t++) sumAll += t * hist[t];
  let sumBg = 0, wBg = 0, maxVar = -1, threshold = 140;
  for (let t = 0; t < 256; t++) {
    wBg += hist[t];
    if (wBg === 0) continue;
    const wFg = totalPixels - wBg;
    if (wFg === 0) break;
    sumBg += t * hist[t];
    const mBg = sumBg / wBg;
    const mFg = (sumAll - sumBg) / wFg;
    const betweenVar = wBg * wFg * (mBg - mFg) * (mBg - mFg);
    if (betweenVar > maxVar) {
      maxVar = betweenVar;
      threshold = t;
    }
  }
  const inkCutoff = Math.min(200, Math.max(85, threshold - 12));

  // Detect ink bounding box so large blank paper margins are trimmed before OCR
  let minX = width, minY = height, maxX = 0, maxY = 0, inkCount = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (grayBuf[y * width + x] < inkCutoff) {
        inkCount++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  const hasCrop = inkCount > 25 && maxX > minX && maxY > minY;
  const pad = 24;
  const sx = hasCrop ? Math.max(0, minX - pad) : 0;
  const sy = hasCrop ? Math.max(0, minY - pad) : 0;
  const sw = hasCrop ? Math.min(width - sx, (maxX - minX) + pad * 2) : width;
  const sh = hasCrop ? Math.min(height - sy, (maxY - minY) + pad * 2) : height;
  const upscale = sw < 1000 ? Math.min(2.5, 1200 / sw) : 1;

  const ocrCanvas = document.createElement('canvas');
  ocrCanvas.width = Math.round(sw * upscale);
  ocrCanvas.height = Math.round(sh * upscale);
  const ocrCtx = ocrCanvas.getContext('2d');
  ocrCtx.fillStyle = '#FFFFFF';
  ocrCtx.fillRect(0, 0, ocrCanvas.width, ocrCanvas.height);
  ocrCtx.drawImage(canvas, sx, sy, sw, sh, 0, 0, ocrCanvas.width, ocrCanvas.height);

  const ocrImg = ocrCtx.getImageData(0, 0, ocrCanvas.width, ocrCanvas.height);
  const od = ocrImg.data;
  for (let i = 0; i < od.length; i += 4) {
    const g = 0.299 * od[i] + 0.587 * od[i + 1] + 0.114 * od[i + 2];
    const bw = g < inkCutoff ? 0 : 255;
    od[i] = od[i + 1] = od[i + 2] = bw;
  }
  ocrCtx.putImageData(ocrImg, 0, 0);

  return {
    uploadFile,
    previewUrl: rawDataUrl,
    ocrDataUrl: ocrCanvas.toDataURL('image/png')
  };
}

function showBillUploadPreview(file, previewUrl) {
  const wrap = document.getElementById('bill-upload-preview-wrap');
  const nameEl = document.getElementById('bill-upload-filename');
  const imgEl = document.getElementById('bill-upload-preview-img');
  if (!wrap || !nameEl || !imgEl) return;

  if (previewUrl) {
    nameEl.innerText = file.name || 'Uploaded bill';
    imgEl.src = previewUrl;
    imgEl.classList.remove('hidden');
    wrap.classList.remove('hidden');
  } else {
    nameEl.innerText = file.name || 'Uploaded PDF bill';
    imgEl.classList.add('hidden');
    wrap.classList.remove('hidden');
  }
}

function resetOcrEmptyState(title = 'No bill selected', subtitle = 'Upload a printed or handwritten bill photo, click a pilot receipt, or enter items manually.') {
  const emptyState = document.getElementById('ocr-empty-state');
  const activeCard = document.getElementById('ocr-active-card');
  if (activeCard) activeCard.classList.add('hidden');
  if (emptyState) {
    emptyState.classList.remove('hidden');
    emptyState.innerHTML = `
      <div class="py-12 text-center text-[#7D8696] space-y-2 text-xs">
        <p class="font-medium text-[#141923]">${escapeHtml(title)}</p>
        <p>${escapeHtml(subtitle)}</p>
        <div class="pt-2">
          <button type="button" onclick="startManualBill()" class="btn-secondary text-xs">+ Start manual bill entry</button>
        </div>
      </div>
    `;
  }
}

async function handleBillUpload(file) {
  state.uploadedBillFile = file;
  const activeCard = document.getElementById('ocr-active-card');
  const emptyState = document.getElementById('ocr-empty-state');
  if (activeCard) activeCard.classList.add('hidden');
  if (emptyState) {
    emptyState.classList.remove('hidden');
    emptyState.innerHTML = `
      <div class="py-8 space-y-1 text-center">
        <p class="font-medium text-[#141923]">Scanning bill & reading handwriting...</p>
        <p id="ocr-progress-sub" class="text-xs text-[#7D8696]">Preparing image and extracting line items.</p>
      </div>
    `;
  }

  try {
    const { uploadFile, previewUrl, ocrDataUrl } = await prepareBillImage(file);
    state.uploadedBillPreviewUrl = previewUrl;
    showBillUploadPreview(file, previewUrl);

    // Always pick up any key/model typed into the inputs even if Save wasn't clicked
    const liveKey = document.getElementById('gemini-key-input')?.value.trim();
    if (liveKey && liveKey !== state.geminiApiKey) {
      state.geminiApiKey = liveKey;
      try { localStorage.setItem('apanah_gemini_key', liveKey); } catch (e) {}
      updateOcrEngineBadge();
    }
    const liveModel = document.getElementById('gemini-model-select')?.value;
    if (liveModel) {
      state.geminiModel = liveModel;
    }

    let ocrText = '';
    const hasVisionKey = Boolean(state.ocrStatus.geminiConfigured || state.geminiApiKey);
    const subEl = document.getElementById('ocr-progress-sub');
    if (hasVisionKey) {
      if (subEl) subEl.innerText = 'Reading handwriting via Gemini Vision AI (Pro / Gemini 4)...';
    } else if (ocrDataUrl) {
      if (subEl) subEl.innerText = 'Running browser OCR on image (paste a Gemini API key for handwriting Vision AI)...';
      try {
        const Tesseract = await loadTesseractJs();
        const result = await Tesseract.recognize(ocrDataUrl, 'eng');
        ocrText = result?.data?.text || '';
      } catch (ocrErr) {
        console.warn('Browser OCR fallback unavailable:', ocrErr.message);
      }
    }

    const formData = new FormData();
    formData.append('billImage', uploadFile);
    if (ocrText) formData.append('ocrText', ocrText);

    const headers = {};
    if (state.geminiApiKey) {
      headers['x-gemini-key'] = state.geminiApiKey;
    }
    if (state.geminiModel && state.geminiModel !== 'auto') {
      headers['x-gemini-model'] = state.geminiModel;
    }

    const res = await fetch('/api/bills/upload', {
      method: 'POST',
      headers,
      body: formData
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }

    state.activeExtractedBill = data.data;
    renderExtractedBill(data.data);
    if (hasVisionKey && data.data.extractionMode !== 'gemini_vision') {
      showToast(data.data.extractionNote || 'Gemini Vision could not read bill — check key/model', 'error');
    } else {
      showToast(`Bill loaded: ${data.data.vendorName}`, 'success');
    }
  } catch (err) {
    resetOcrEmptyState('Could not read uploaded bill', `${err.message}. You can still add items manually.`);
    showToast(`Could not read bill: ${err.message}`, 'error');
  }
}

async function handleParseRawText() {
  const textarea = document.getElementById('bill-raw-text');
  const rawText = textarea ? textarea.value.trim() : '';
  if (!rawText) {
    showToast('Enter at least one bill line to parse.', 'error');
    return;
  }

  try {
    const res = await fetch('/api/bills/parse-text', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rawText })
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    state.activeExtractedBill = data.data;
    if (!state.activeExtractedBill.items || state.activeExtractedBill.items.length === 0) {
      state.activeExtractedBill.items = [createBlankBillItem()];
    }
    renderExtractedBill(state.activeExtractedBill);
    showToast(`Parsed ${data.data.items.length} line items`, 'success');
  } catch (err) {
    showToast(`Text parse error: ${err.message}`, 'error');
  }
}

async function handleSampleBill(sampleType) {
  state.uploadedBillPreviewUrl = null;
  const activeCard = document.getElementById('ocr-active-card');
  const emptyState = document.getElementById('ocr-empty-state');
  if (activeCard) activeCard.classList.add('hidden');
  if (emptyState) {
    emptyState.classList.remove('hidden');
    emptyState.innerHTML = `
      <div class="py-8 space-y-1 text-center">
        <p class="font-medium text-[#141923]">Reading sample invoice...</p>
        <p class="text-xs text-[#7D8696]">Extracting line items and matching inventory units.</p>
      </div>
    `;
  }

  try {
    const res = await fetch('/api/bills/parse-sample', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sampleType })
    });
    const data = await res.json();
    if (data.success) {
      state.activeExtractedBill = data.data;
      renderExtractedBill(data.data);
      showToast(`Parsed: ${data.data.vendorName}`, 'success');
    } else {
      throw new Error(data.error || 'Sample parse failed');
    }
  } catch (err) {
    resetOcrEmptyState('Sample load failed', err.message);
    showToast(`Sample error: ${err.message}`, 'error');
  }
}

function createBlankBillItem() {
  return {
    id: `item_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
    inventoryId: null,
    matchedInventoryName: '',
    name: '',
    quantity: 1,
    unit: 'kg',
    unitPrice: 0,
    total: 0,
    isMatched: false
  };
}

window.startManualBill = function() {
  state.activeExtractedBill = {
    id: `bill_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
    vendorName: 'Manual Supplier Entry',
    invoiceNumber: `MAN-${Date.now().toString().slice(-6)}`,
    invoiceDate: new Date().toISOString().split('T')[0],
    subtotal: 0,
    taxAmount: 0,
    totalAmount: 0,
    extractionMode: 'manual',
    extractionNote: 'Manual bill entry mode. Add items below or pick from existing stock.',
    status: 'pending_confirmation',
    items: [createBlankBillItem()]
  };
  renderExtractedBill(state.activeExtractedBill);
};

function recalculateActiveBillTotals() {
  const bill = state.activeExtractedBill;
  if (!bill) return;

  const subtotal = bill.items.reduce((sum, item) => sum + (parseFloat(item.total) || 0), 0);
  const tax = parseFloat(bill.taxAmount) || 0;
  bill.subtotal = parseFloat(subtotal.toFixed(2));
  bill.totalAmount = parseFloat((subtotal + tax).toFixed(2));

  const subEl = document.getElementById('bill-subtotal-display');
  const totalEl = document.getElementById('bill-grandtotal-display');
  if (subEl) subEl.innerText = `₹${bill.subtotal.toFixed(2)}`;
  if (totalEl) totalEl.innerText = `₹${bill.totalAmount.toFixed(2)}`;
}

window.updateBillHeaderField = function(field, value) {
  if (!state.activeExtractedBill) return;
  if (field === 'taxAmount') {
    state.activeExtractedBill.taxAmount = parseFloat(value) || 0;
    recalculateActiveBillTotals();
  } else {
    state.activeExtractedBill[field] = value;
  }
};

window.updateBillItemField = function(index, field, value) {
  const bill = state.activeExtractedBill;
  if (!bill || !bill.items[index]) return;
  const item = bill.items[index];

  if (field === 'inventoryId') {
    const matched = state.inventory.find(i => i.id === value);
    item.inventoryId = matched ? matched.id : null;
    item.matchedInventoryName = matched ? matched.name : item.name;
    item.isMatched = Boolean(matched);
    if (matched) {
      if (!item.name) item.name = matched.name;
      item.unit = matched.unit;
      if (!item.unitPrice) item.unitPrice = matched.costPerUnit || 0;
      item.total = parseFloat(((parseFloat(item.quantity) || 0) * (parseFloat(item.unitPrice) || 0)).toFixed(2));
    }
    renderExtractedBill(bill);
    return;
  }

  if (field === 'name') {
    item.name = value;
    const autoMatch = state.inventory.find(i => i.name.toLowerCase() === value.trim().toLowerCase());
    if (autoMatch) {
      item.inventoryId = autoMatch.id;
      item.matchedInventoryName = autoMatch.name;
      item.isMatched = true;
    }
  } else if (field === 'unit') {
    item.unit = value;
  } else if (field === 'quantity' || field === 'unitPrice') {
    item[field] = parseFloat(value) || 0;
    item.total = parseFloat(((parseFloat(item.quantity) || 0) * (parseFloat(item.unitPrice) || 0)).toFixed(2));
    const totalInput = document.getElementById(`bill-item-total-${index}`);
    if (totalInput) totalInput.value = item.total;
  } else if (field === 'total') {
    item.total = parseFloat(value) || 0;
    if ((parseFloat(item.quantity) || 0) > 0) {
      item.unitPrice = parseFloat((item.total / item.quantity).toFixed(2));
      const rateInput = document.getElementById(`bill-item-rate-${index}`);
      if (rateInput) rateInput.value = item.unitPrice;
    }
  }

  recalculateActiveBillTotals();
};

window.handleAddManualBillItem = function() {
  if (!state.activeExtractedBill) {
    window.startManualBill();
    return;
  }
  state.activeExtractedBill.items.push(createBlankBillItem());
  renderExtractedBill(state.activeExtractedBill);
  const lastIdx = state.activeExtractedBill.items.length - 1;
  document.getElementById(`bill-item-name-${lastIdx}`)?.focus();
};

window.handleRemoveBillItem = function(index) {
  if (!state.activeExtractedBill) return;
  state.activeExtractedBill.items.splice(index, 1);
  renderExtractedBill(state.activeExtractedBill);
};

function renderExtractedBill(bill) {
  const emptyState = document.getElementById('ocr-empty-state');
  const activeCard = document.getElementById('ocr-active-card');

  emptyState.classList.add('hidden');
  activeCard.classList.remove('hidden');

  const inventoryOptionsHtml = (selectedId) => {
    const base = `<option value="">+ Create new stock item</option>`;
    return base + state.inventory.map(inv =>
      `<option value="${escapeHtml(inv.id)}" ${inv.id === selectedId ? 'selected' : ''}>${escapeHtml(inv.name)} (${escapeHtml(inv.unit)})</option>`
    ).join('');
  };

  const datalistHtml = `
    <datalist id="inventory-names-datalist">
      ${state.inventory.map(inv => `<option value="${escapeHtml(inv.name)}">`).join('')}
    </datalist>
  `;

  const modeBadge = bill.extractionMode === 'gemini_vision'
    ? `<span class="text-[11px] px-2 py-0.5 border border-[#185E39] text-[#185E39] bg-[#EEF7F2]">${bill.isHandwritten ? 'Handwritten' : 'Vision AI'} · ${escapeHtml(bill.modelUsed || 'Gemini')}</span>`
    : bill.extractionMode === 'local_ocr'
    ? `<span class="text-[11px] px-2 py-0.5 border border-[#D8D3C7] text-[#525B6C] bg-[#F7F5F0]">Local OCR</span>`
    : bill.extractionMode === 'manual'
    ? `<span class="text-[11px] px-2 py-0.5 border border-[#D8D3C7] text-[#141923] bg-[#F7F5F0]">Manual entry</span>`
    : bill.extractionMode === 'heuristic_fallback'
    ? `<span class="text-[11px] px-2 py-0.5 border border-[#C8511B] text-[#C8511B] bg-[#FDF4EF]">Draft fallback · Review required</span>`
    : '';

  const previewHtml = state.uploadedBillPreviewUrl ? `
    <details class="border border-[#D8D3C7] bg-[#F7F5F0] p-2 text-xs">
      <summary class="cursor-pointer font-medium text-[#141923] select-none">View uploaded bill photo while editing</summary>
      <img src="${state.uploadedBillPreviewUrl}" alt="Uploaded bill" class="mt-2 max-h-72 w-full object-contain border border-[#D8D3C7] bg-white">
    </details>
  ` : '';

  const transcriptHtml = bill.rawTranscription ? `
    <details class="border border-[#ECE9E1] bg-[#F7F5F0] p-2 text-xs">
      <summary class="cursor-pointer text-[#525B6C] select-none">Raw handwriting / OCR transcript</summary>
      <pre class="mt-1.5 whitespace-pre-wrap text-[11px] text-[#141923] font-mono">${escapeHtml(bill.rawTranscription)}</pre>
    </details>
  ` : '';

  const hasVision = Boolean(state.ocrStatus.geminiConfigured || state.geminiApiKey);
  const rawNote = bill.extractionMode === 'local_ocr' && !hasVision
    ? 'Browser OCR is approximate for cursive handwriting. Paste a free Gemini API key under "Handwriting Vision AI settings" for accurate reading, or edit/add items below.'
    : bill.extractionNote;

  const noteHtml = rawNote ? `
    <div class="p-2.5 border ${bill.extractionMode === 'heuristic_fallback' ? 'border-[#C8511B] bg-[#FDF4EF] text-[#9B2829]' : 'border-[#D8D3C7] bg-[#F7F5F0] text-[#525B6C]'} text-xs">
      ${escapeHtml(rawNote)}
    </div>
  ` : '';

  const unitList = ['kg', 'g', 'litre', 'ml', 'pcs', 'pack', 'bottle'];

  activeCard.innerHTML = `
    <div class="space-y-4">
      ${datalistHtml}

      <div class="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#D8D3C7]">
        <div class="flex items-center gap-2">
          <h3 class="font-serif text-lg font-bold text-[#141923]">Review & edit bill</h3>
          ${modeBadge}
        </div>
        <div class="text-right">
          <span class="text-xs text-[#7D8696] block">Grand total</span>
          <span id="bill-grandtotal-display" class="font-serif text-xl font-bold text-[#141923] tabular">₹${(bill.totalAmount || 0).toFixed(2)}</span>
        </div>
      </div>

      ${noteHtml}
      ${previewHtml}
      ${transcriptHtml}

      <!-- Editable Vendor Metadata -->
      <div class="grid grid-cols-1 sm:grid-cols-4 gap-2 text-xs">
        <div class="sm:col-span-2">
          <label class="block text-[11px] text-[#525B6C] mb-0.5">Supplier / Vendor</label>
          <input type="text" value="${escapeHtml(bill.vendorName)}" oninput="updateBillHeaderField('vendorName', this.value)" class="w-full bg-white border border-[#D8D3C7] px-2 py-1 text-xs text-[#141923]">
        </div>
        <div>
          <label class="block text-[11px] text-[#525B6C] mb-0.5">Bill / Invoice No.</label>
          <input type="text" value="${escapeHtml(bill.invoiceNumber)}" oninput="updateBillHeaderField('invoiceNumber', this.value)" class="w-full bg-white border border-[#D8D3C7] px-2 py-1 text-xs text-[#141923]">
        </div>
        <div>
          <label class="block text-[11px] text-[#525B6C] mb-0.5">Bill Date</label>
          <input type="date" value="${escapeHtml(bill.invoiceDate)}" onchange="updateBillHeaderField('invoiceDate', this.value)" class="w-full bg-white border border-[#D8D3C7] px-2 py-1 text-xs text-[#141923]">
        </div>
      </div>

      <!-- Editable Line Items Table (fits cleanly without horizontal scroll) -->
      <div class="overflow-x-auto">
        <table class="ledger-table w-full">
          <thead>
            <tr>
              <th>Item &amp; Stock Match</th>
              <th class="w-36">Qty &amp; Unit</th>
              <th class="w-24">Rate (₹)</th>
              <th class="w-24">Total (₹)</th>
              <th class="w-8"></th>
            </tr>
          </thead>
          <tbody>
            ${bill.items.length === 0 ? `
              <tr><td colspan="5" class="text-center text-xs text-[#7D8696] py-4">No items yet. Click "+ Add item manually" below.</td></tr>
            ` : bill.items.map((item, idx) => `
              <tr>
                <td class="space-y-1">
                  <input type="text" id="bill-item-name-${idx}" list="inventory-names-datalist"
                         value="${escapeHtml(item.name)}" placeholder="Item name"
                         oninput="updateBillItemField(${idx}, 'name', this.value)"
                         class="w-full bg-white border border-[#D8D3C7] px-2 py-1 text-xs text-[#141923]">
                  <select onchange="updateBillItemField(${idx}, 'inventoryId', this.value)"
                          class="w-full bg-[#F7F5F0] border border-[#D8D3C7] px-1.5 py-0.5 text-[11px] ${item.inventoryId ? 'text-[#185E39] font-medium' : 'text-[#525B6C]'}">
                    ${inventoryOptionsHtml(item.inventoryId)}
                  </select>
                </td>
                <td>
                  <div class="flex gap-1">
                    <input type="number" step="0.001" min="0" value="${item.quantity}"
                           oninput="updateBillItemField(${idx}, 'quantity', this.value)"
                           class="w-16 bg-white border border-[#D8D3C7] px-1.5 py-1 text-xs text-[#141923] tabular">
                    <select onchange="updateBillItemField(${idx}, 'unit', this.value)"
                            class="w-16 bg-white border border-[#D8D3C7] px-1 py-1 text-xs text-[#141923]">
                      ${unitList.map(u => `<option value="${u}" ${u === (item.unit || 'kg') ? 'selected' : ''}>${u}</option>`).join('')}
                    </select>
                  </div>
                </td>
                <td>
                  <input type="number" id="bill-item-rate-${idx}" step="0.01" min="0" value="${item.unitPrice}"
                         oninput="updateBillItemField(${idx}, 'unitPrice', this.value)"
                         class="w-20 bg-white border border-[#D8D3C7] px-2 py-1 text-xs text-[#141923] tabular">
                </td>
                <td>
                  <input type="number" id="bill-item-total-${idx}" step="0.01" min="0" value="${item.total}"
                         oninput="updateBillItemField(${idx}, 'total', this.value)"
                         class="w-20 bg-white border border-[#D8D3C7] px-2 py-1 text-xs font-semibold text-[#141923] tabular">
                </td>
                <td class="text-center">
                  <button type="button" onclick="handleRemoveBillItem(${idx})" title="Remove item"
                          class="text-xs text-[#9B2829] hover:underline px-1.5 py-0.5">×</button>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>

      <div class="flex flex-wrap items-center justify-between gap-3 text-xs">
        <button type="button" onclick="handleAddManualBillItem()" class="btn-secondary text-xs py-1.5 px-3">
          + Add item manually
        </button>

        <div class="flex items-center gap-4">
          <span class="text-[#525B6C]">Subtotal: <strong id="bill-subtotal-display" class="text-[#141923] tabular">₹${(bill.subtotal || 0).toFixed(2)}</strong></span>
          <label class="inline-flex items-center gap-1.5 text-[#525B6C]">
            <span>Tax/GST ₹:</span>
            <input type="number" step="0.01" min="0" value="${bill.taxAmount || 0}"
                   oninput="updateBillHeaderField('taxAmount', this.value)"
                   class="w-20 bg-white border border-[#D8D3C7] px-2 py-1 text-xs text-[#141923] tabular">
          </label>
        </div>
      </div>

      <!-- Single Action Focal Point -->
      <div class="pt-3 border-t border-[#D8D3C7] flex flex-wrap items-center justify-between gap-2">
        <span class="text-xs text-[#525B6C]">Confirming adds quantities and updates weighted unit costs immediately.</span>
        <button id="btn-confirm-bill" onclick="handleConfirmBill()" class="btn-primary text-xs py-2 px-4">
          Confirm and add to stock
        </button>
      </div>

    </div>
  `;
}

window.handleConfirmBill = async function() {
  if (!state.activeExtractedBill) return;
  const validItems = (state.activeExtractedBill.items || []).filter(i => i.name && i.name.trim() && parseFloat(i.quantity) > 0);
  if (validItems.length === 0) {
    showToast('Add at least one item with a name and quantity > 0.', 'error');
    return;
  }

  const btn = document.getElementById('btn-confirm-bill');
  if (btn) {
    btn.disabled = true;
    btn.innerText = "Adding to stock...";
  }

  try {
    const payload = { ...state.activeExtractedBill, items: validItems };
    const res = await fetch('/api/bills/confirm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    playChime(true);
    showToast(`Stock updated with ${data.data.committedItems.length} items from ${data.data.vendorName}`, 'success');
    state.activeExtractedBill = null;
    state.uploadedBillPreviewUrl = null;
    resetOcrEmptyState('Bill added to stock.', 'Upload another bill, click a pilot receipt, or enter items manually.');

    await Promise.all([
      fetchInventory(),
      fetchDashboardMetrics()
    ]);
    renderInventoryTable();
    renderWeeklyAuditTable();
  } catch (err) {
    showToast(`Failed: ${err.message}`, 'error');
    if (btn) {
      btn.disabled = false;
      btn.innerText = "Confirm and add to stock";
    }
  }
};

// 4. Executive Dashboard Analytics Render
function renderDashboard(metrics) {
  const salesEl = document.getElementById('dash-sales');
  const cogsEl = document.getElementById('dash-cogs');
  const profitEl = document.getElementById('dash-profit');
  const marginPctEl = document.getElementById('dash-margin-pct');
  const ordersCountEl = document.getElementById('dash-orders-count');
  const aovEl = document.getElementById('dash-aov');
  const stockValEl = document.getElementById('dash-stock-val');
  const lowStockCountEl = document.getElementById('dash-low-stock-count');

  if (!metrics || !metrics.overview) return;

  const ov = metrics.overview;
  if (salesEl) salesEl.innerText = `₹${ov.totalRevenue.toLocaleString('en-IN', { minimumFractionDigits: 2 })}`;
  if (cogsEl) cogsEl.innerText = `₹${ov.totalCOGS.toLocaleString('en-IN', { minimumFractionDigits: 2 })}`;
  if (profitEl) profitEl.innerText = `₹${ov.grossProfit.toLocaleString('en-IN', { minimumFractionDigits: 2 })}`;
  if (marginPctEl) marginPctEl.innerText = `${ov.netMarginPercent}% gross margin`;
  if (ordersCountEl) ordersCountEl.innerText = `${ov.totalOrdersCount} ${ov.totalOrdersCount === 1 ? 'sale' : 'sales'}`;
  if (aovEl) aovEl.innerText = `Avg ₹${ov.averageOrderValue}`;
  if (stockValEl) stockValEl.innerText = `₹${ov.totalStockValuation.toLocaleString('en-IN', { minimumFractionDigits: 2 })}`;
  if (lowStockCountEl) lowStockCountEl.innerText = `${ov.lowStockCount} items below threshold`;

  // Payment Breakdown
  const pb = metrics.paymentBreakdown;
  if (pb) {
    const upiStat = document.getElementById('pay-upi-stat');
    const cashStat = document.getElementById('pay-cash-stat');
    const cardStat = document.getElementById('pay-card-stat');

    if (upiStat) upiStat.innerText = `₹${pb.UPI.amount.toFixed(2)} (${pb.UPI.percentage}%)`;
    if (cashStat) cashStat.innerText = `₹${pb.CASH.amount.toFixed(2)} (${pb.CASH.percentage}%)`;
    if (cardStat) cardStat.innerText = `₹${pb.CARD.amount.toFixed(2)} (${pb.CARD.percentage}%)`;
  }

  // Top Selling Dishes
  const topItemsTbody = document.getElementById('dash-top-items-tbody');
  if (topItemsTbody) {
    if (metrics.topSellingDishes && metrics.topSellingDishes.length > 0) {
      topItemsTbody.innerHTML = metrics.topSellingDishes.map(item => {
        const marginPct = item.revenue > 0 ? ((item.profit / item.revenue) * 100).toFixed(1) : 0;
        return `
          <tr>
            <td class="font-medium text-[#141923]">${item.name}</td>
            <td class="tabular">${item.quantity}</td>
            <td class="tabular">₹${item.revenue.toFixed(2)}</td>
            <td class="tabular font-medium text-[#185E39]">₹${item.profit.toFixed(2)}</td>
            <td class="tabular text-[#525B6C]">${marginPct}%</td>
          </tr>
        `;
      }).join('');
    } else {
      topItemsTbody.innerHTML = `<tr><td colspan="5" class="py-6 text-center text-[#7D8696]">No sales recorded today yet.</td></tr>`;
    }
  }

  // Alerts List
  const alertsList = document.getElementById('dash-alerts-list');
  if (alertsList) {
    if (metrics.lowStockAlerts && metrics.lowStockAlerts.length > 0) {
      alertsList.innerHTML = metrics.lowStockAlerts.map(a => `
        <div class="flex justify-between py-1 border-b border-[#ECE9E1]">
          <span class="text-[#141923] font-medium">${a.name}</span>
          <span class="text-[#C8511B] font-semibold tabular">${a.currentStock} ${a.unit} left (min: ${a.minThreshold})</span>
        </div>
      `).join('');
    } else {
      alertsList.innerHTML = `<p class="text-[#7D8696] text-xs">All stock levels above threshold.</p>`;
    }
  }

  // Recent Orders Feed
  const recentOrdersEl = document.getElementById('dash-recent-orders');
  if (recentOrdersEl) {
    if (metrics.recentOrders && metrics.recentOrders.length > 0) {
      recentOrdersEl.innerHTML = metrics.recentOrders.map(o => `
        <div class="py-1.5 border-b border-[#ECE9E1] flex items-center justify-between text-xs">
          <div>
            <span class="font-medium text-[#141923]">${o.items.map(i => `${i.quantity}× ${i.name}`).join(', ')}</span>
            <span class="text-[#7D8696] text-[11px] block">${o.paymentMode} · ${o.displayTime}</span>
          </div>
          <div class="text-right">
            <span class="font-semibold text-[#141923] tabular block">₹${o.totalRevenue}</span>
            <span class="text-[11px] text-[#185E39] tabular">Profit: ₹${o.grossProfit}</span>
          </div>
        </div>
      `).join('');
    } else {
      recentOrdersEl.innerHTML = `<p class="text-[#7D8696] text-xs py-2">No counter transactions yet.</p>`;
    }
  }
}

// 5. Inventory & Recipe Explorer
function renderInventoryTable() {
  const tbody = document.getElementById('inventory-table-tbody');
  if (!tbody) return;

  tbody.innerHTML = state.inventory.map(item => {
    const isLow = item.currentStock <= item.minThreshold;
    return `
      <tr>
        <td>
          <span class="font-medium text-[#141923] block">${item.name}</span>
          <span class="text-[11px] text-[#7D8696]">${item.supplier || 'Wholesale supplier'}</span>
        </td>
        <td class="tabular font-semibold ${isLow ? 'text-[#C8511B]' : 'text-[#141923]'}">
          ${item.currentStock} ${item.unit}
        </td>
        <td class="tabular">₹${item.costPerUnit} / ${item.unit}</td>
        <td>
          <span class="text-xs font-medium ${isLow ? 'text-[#C8511B]' : 'text-[#185E39]'}">
            ${isLow ? 'Low stock' : 'In stock'}
          </span>
        </td>
      </tr>
    `;
  }).join('');
}

function renderRecipeInspector() {
  const select = document.getElementById('recipe-select-dish');
  const detailsCard = document.getElementById('recipe-details-card');
  if (!select || !detailsCard) return;

  select.innerHTML = state.menu.map(m => `<option value="${m.id}">${m.name} (₹${m.price})</option>`).join('');

  function updateRecipeCard(menuId) {
    const dish = state.menu.find(m => m.id === menuId);
    if (!dish) return;

    let calculatedCost = 0;
    const ingredientsHtml = (dish.recipe || []).map(r => {
      const raw = state.inventory.find(i => i.id === r.materialId);
      const cost = raw ? (r.quantity * raw.costPerUnit) : 0;
      calculatedCost += cost;
      return `
        <div class="flex justify-between py-1 border-b border-[#ECE9E1]">
          <span class="text-[#525B6C]">${raw ? raw.name : r.materialId}</span>
          <span class="tabular text-[#141923]">${r.quantity} ${r.unit} (₹${cost.toFixed(2)})</span>
        </div>
      `;
    }).join('');

    const profit = dish.price - calculatedCost;
    const margin = dish.price > 0 ? ((profit / dish.price) * 100).toFixed(1) : 0;

    detailsCard.innerHTML = `
      <div>
        <h4 class="font-semibold text-sm text-[#141923]">${dish.name}</h4>
        <p class="text-xs text-[#525B6C]">${dish.description}</p>
      </div>

      <div class="space-y-1">
        <span class="text-xs font-semibold text-[#141923] block">Ingredients (recipe formula):</span>
        ${ingredientsHtml}
      </div>

      <div class="pt-2 border-t border-[#D8D3C7] flex justify-between text-xs">
        <div>
          <span class="text-[#7D8696] block text-[11px]">Calculated cost:</span>
          <span class="font-semibold tabular text-[#141923]">₹${calculatedCost.toFixed(2)}</span>
        </div>
        <div>
          <span class="text-[#7D8696] block text-[11px]">Selling price:</span>
          <span class="font-semibold tabular text-[#141923]">₹${dish.price.toFixed(2)}</span>
        </div>
        <div>
          <span class="text-[#7D8696] block text-[11px]">Gross margin:</span>
          <span class="font-semibold tabular text-[#185E39]">₹${profit.toFixed(2)} (${margin}%)</span>
        </div>
      </div>
    `;
  }

  select.addEventListener('change', (e) => updateRecipeCard(e.target.value));
  if (state.menu.length > 0) {
    updateRecipeCard(state.menu[0].id);
  }
}

// 6. Weekly Physical Count Audit
function renderWeeklyAuditTable() {
  const tbody = document.getElementById('audit-table-tbody');
  if (!tbody) return;

  const rawItems = state.inventory.filter(i => i.type === 'raw_material');

  tbody.innerHTML = rawItems.map(item => `
    <tr data-item-id="${item.id}">
      <td class="font-medium text-[#141923]">${item.name}</td>
      <td class="tabular font-semibold text-[#525B6C]">${item.currentStock} ${item.unit}</td>
      <td>
        <input type="number" step="0.1" value="${item.currentStock}" 
               class="audit-input w-24 bg-white border border-[#D8D3C7] px-2 py-1 text-xs text-[#141923] tabular focus:outline-none focus:border-[#141923]" 
               oninput="calculateAuditVariance()">
      </td>
      <td class="audit-variance-cell tabular text-xs text-[#7D8696]">0.00 ${item.unit}</td>
      <td class="audit-loss-cell tabular font-semibold text-xs text-[#141923]">₹0.00</td>
    </tr>
  `).join('');

  calculateAuditVariance();
}

window.calculateAuditVariance = function() {
  const rows = document.querySelectorAll('#audit-table-tbody tr');
  let totalShrinkage = 0;

  rows.forEach(row => {
    const itemId = row.getAttribute('data-item-id');
    const item = state.inventory.find(i => i.id === itemId);
    const input = row.querySelector('.audit-input');
    const varCell = row.querySelector('.audit-variance-cell');
    const lossCell = row.querySelector('.audit-loss-cell');

    if (!item || !input) return;

    const counted = parseFloat(input.value) || 0;
    const diff = counted - item.currentStock;
    const loss = diff * item.costPerUnit;

    varCell.innerText = `${diff >= 0 ? '+' : ''}${diff.toFixed(2)} ${item.unit}`;
    varCell.className = `audit-variance-cell tabular text-xs ${diff < 0 ? 'text-[#9B2829] font-medium' : diff > 0 ? 'text-[#185E39] font-medium' : 'text-[#7D8696]'}`;

    lossCell.innerText = `${loss >= 0 ? '+' : ''}₹${loss.toFixed(2)}`;
    lossCell.className = `audit-loss-cell tabular text-xs font-semibold ${loss < 0 ? 'text-[#9B2829]' : loss > 0 ? 'text-[#185E39]' : 'text-[#525B6C]'}`;

    if (loss < 0) totalShrinkage += Math.abs(loss);
  });

  const totalLossEl = document.getElementById('audit-total-loss');
  if (totalLossEl) {
    totalLossEl.innerText = `₹${totalShrinkage.toFixed(2)}`;
  }
};

async function submitWeeklyAudit() {
  const rows = document.querySelectorAll('#audit-table-tbody tr');
  const auditEntries = [];

  rows.forEach(row => {
    const itemId = row.getAttribute('data-item-id');
    const input = row.querySelector('.audit-input');
    if (itemId && input) {
      auditEntries.push({
        inventoryId: itemId,
        countedStock: parseFloat(input.value) || 0,
        notes: "Weekly physical weigh-in"
      });
    }
  });

  try {
    const res = await fetch('/api/audit/reconcile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ auditEntries, auditor: "Shopkeeper" })
    });
    const data = await res.json();
    if (data.success) {
      playChime(true);
      showToast(`Stock calibrated for ${data.data.totalItemsAudited} items.`, 'success');
      await Promise.all([
        fetchInventory(),
        fetchDashboardMetrics()
      ]);
      renderInventoryTable();
      renderWeeklyAuditTable();
    }
  } catch (err) {
    showToast(`Audit error: ${err.message}`, 'error');
  }
}

// 7. Navigation & Event Listeners
function setupEventListeners() {
  document.querySelectorAll('.nav-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.nav-tab').forEach(t => t.classList.remove('active'));
      document.querySelectorAll('.view-panel').forEach(p => p.classList.add('hidden'));

      tab.classList.add('active');
      const targetId = tab.getAttribute('data-target');
      const targetPanel = document.getElementById(targetId);
      if (targetPanel) targetPanel.classList.remove('hidden');
    });
  });

  document.querySelectorAll('.cat-pill').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.cat-pill').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.activeCategory = btn.getAttribute('data-cat');
      renderPOSMenu();
    });
  });

  const searchInput = document.getElementById('pos-search');
  if (searchInput) {
    searchInput.addEventListener('input', () => renderPOSMenu());
  }

  const clearCartBtn = document.getElementById('btn-clear-cart');
  if (clearCartBtn) {
    clearCartBtn.addEventListener('click', () => {
      state.cart = {};
      renderPOSMenu();
      renderCart();
    });
  }

  document.querySelectorAll('.pay-mode-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.pay-mode-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.paymentMode = btn.getAttribute('data-mode');
    });
  });

  const checkoutBtn = document.getElementById('btn-checkout');
  if (checkoutBtn) {
    checkoutBtn.addEventListener('click', handleCheckout);
  }

  const dropzone = document.getElementById('dropzone-area');
  const fileInput = document.getElementById('bill-file-input');
  if (dropzone && fileInput) {
    dropzone.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', (e) => {
      if (e.target.files && e.target.files[0]) {
        const picked = e.target.files[0];
        fileInput.value = '';
        handleBillUpload(picked);
      }
    });
    dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropzone.classList.add('border-[#141923]', 'bg-[#F0EDE5]');
    });
    dropzone.addEventListener('dragleave', () => {
      dropzone.classList.remove('border-[#141923]', 'bg-[#F0EDE5]');
    });
    dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropzone.classList.remove('border-[#141923]', 'bg-[#F0EDE5]');
      const dropped = e.dataTransfer?.files?.[0];
      if (dropped) handleBillUpload(dropped);
    });
  }

  document.getElementById('btn-rescan-uploaded')?.addEventListener('click', () => {
    if (state.uploadedBillFile) {
      handleBillUpload(state.uploadedBillFile);
    }
  });

  document.getElementById('btn-manual-bill')?.addEventListener('click', () => {
    window.startManualBill();
  });

  document.getElementById('btn-parse-raw-text')?.addEventListener('click', () => {
    handleParseRawText();
  });

  const modelSelect = document.getElementById('gemini-model-select');
  if (modelSelect) {
    modelSelect.value = state.geminiModel || 'auto';
    modelSelect.addEventListener('change', () => {
      state.geminiModel = modelSelect.value || 'auto';
      try {
        localStorage.setItem('apanah_gemini_model', state.geminiModel);
      } catch (e) {}
      showToast(`Vision model set to ${state.geminiModel}`, 'success');
    });
  }

  async function refreshDiscoveredModels(apiKey) {
    if (!modelSelect) return;
    try {
      const res = await fetch('/api/bills/discover-models', {
        method: 'POST',
        headers: apiKey ? { 'x-gemini-key': apiKey } : {}
      });
      const data = await res.json();
      if (data.success && Array.isArray(data.data) && data.data.length > 0) {
        const current = state.geminiModel || 'auto';
        modelSelect.innerHTML = `<option value="auto">Auto (Highest: ${escapeHtml(data.data[0])})</option>` +
          data.data.map(m => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`).join('');
        modelSelect.value = data.data.includes(current) ? current : 'auto';
      }
    } catch (e) {}
  }

  if (state.geminiApiKey) {
    refreshDiscoveredModels(state.geminiApiKey);
  }

  const keyInputEl = document.getElementById('gemini-key-input');
  if (keyInputEl) {
    keyInputEl.addEventListener('input', () => {
      const val = keyInputEl.value.trim();
      state.geminiApiKey = val;
      try {
        if (val) localStorage.setItem('apanah_gemini_key', val);
        else localStorage.removeItem('apanah_gemini_key');
      } catch (e) {}
      updateOcrEngineBadge();
    });
  }

  document.getElementById('btn-save-gemini-key')?.addEventListener('click', async () => {
    const keyInput = document.getElementById('gemini-key-input');
    const val = keyInput ? keyInput.value.trim() : '';
    state.geminiApiKey = val;
    try {
      if (val) localStorage.setItem('apanah_gemini_key', val);
      else localStorage.removeItem('apanah_gemini_key');
    } catch (e) {}
    updateOcrEngineBadge();
    if (val) {
      await refreshDiscoveredModels(val);
      showToast('Gemini Vision key saved & highest models loaded', 'success');
    } else {
      showToast('Gemini Vision key cleared', 'success');
    }
  });

  // Manual Stock Item Form (View 4: Stock & Recipes)
  const toggleManualStockBtn = document.getElementById('btn-toggle-manual-stock');
  const cancelManualStockBtn = document.getElementById('btn-cancel-manual-stock');
  const manualStockForm = document.getElementById('manual-stock-form');
  const addToPosCheck = document.getElementById('manual-item-add-pos');
  const sellWrap = document.getElementById('manual-item-sell-wrap');

  if (toggleManualStockBtn && manualStockForm) {
    toggleManualStockBtn.addEventListener('click', () => {
      manualStockForm.classList.toggle('hidden');
    });
  }
  if (cancelManualStockBtn && manualStockForm) {
    cancelManualStockBtn.addEventListener('click', () => {
      manualStockForm.classList.add('hidden');
    });
  }
  if (addToPosCheck && sellWrap) {
    addToPosCheck.addEventListener('change', () => {
      sellWrap.classList.toggle('hidden', !addToPosCheck.checked);
    });
  }
  if (manualStockForm) {
    manualStockForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const payload = {
        name: document.getElementById('manual-item-name')?.value.trim(),
        category: document.getElementById('manual-item-category')?.value.trim() || 'General Stock',
        currentStock: parseFloat(document.getElementById('manual-item-stock')?.value) || 0,
        unit: document.getElementById('manual-item-unit')?.value || 'kg',
        costPerUnit: parseFloat(document.getElementById('manual-item-cost')?.value) || 0,
        minThreshold: parseFloat(document.getElementById('manual-item-min')?.value) || 0,
        type: document.getElementById('manual-item-type')?.value || 'raw_material',
        supplier: document.getElementById('manual-item-supplier')?.value.trim() || 'Manual Entry',
        addToPosMenu: Boolean(addToPosCheck?.checked),
        sellingPrice: addToPosCheck?.checked ? (parseFloat(document.getElementById('manual-item-sell-price')?.value) || 0) : undefined
      };

      try {
        const res = await fetch('/api/inventory', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          throw new Error(data.error || `HTTP ${res.status}`);
        }
        playChime(true);
        showToast(`Added "${payload.name}" to stock`, 'success');
        manualStockForm.reset();
        manualStockForm.classList.add('hidden');
        if (sellWrap) sellWrap.classList.add('hidden');

        await Promise.all([
          fetchMenu(),
          fetchInventory(),
          fetchDashboardMetrics()
        ]);
        renderPOSMenu();
        renderInventoryTable();
        renderRecipeInspector();
        renderWeeklyAuditTable();
      } catch (err) {
        showToast(`Could not save item: ${err.message}`, 'error');
      }
    });
  }

  document.querySelectorAll('.btn-sample-bill').forEach(btn => {
    btn.addEventListener('click', () => {
      const sample = btn.getAttribute('data-sample');
      handleSampleBill(sample);
    });
  });

  const submitAuditBtn = document.getElementById('btn-submit-audit');
  if (submitAuditBtn) {
    submitAuditBtn.addEventListener('click', submitWeeklyAudit);
  }

  const resetBtn = document.getElementById('btn-seed-reset');
  if (resetBtn) {
    resetBtn.addEventListener('click', async () => {
      if (!confirm("Reset database to initial Pune pilot state?")) return;
      try {
        const res = await fetch('/api/seed/reset', { method: 'POST' });
        const data = await res.json();
        if (data.success) {
          playChime(true);
          showToast("Data reset to initial state", 'success');
          state.cart = {};
          await initApp();
        }
      } catch (err) {
        showToast(`Reset error: ${err.message}`, 'error');
      }
    });
  }
}

document.addEventListener('DOMContentLoaded', () => {
  initApp();
});
