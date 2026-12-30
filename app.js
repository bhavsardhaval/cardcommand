let state = { cards: [], transactions: [], categories: [], subcategories: {} };
let decryptedCache = {}; // Holds decrypted { fullNumber, expiry, cvv } by cardId ONLY while unlocked
let pendingActionAfterUnlock = null;
let activeCardIndex = 0;
let activeBillSettlement = null;
let expandedManagerCat = null;

const PIE_PALETTE = [
  '#3b82f6', // Blue
  '#10b981', // Emerald
  '#f59e0b', // Amber
  '#ec4899', // Pink
  '#8b5cf6', // Violet
  '#06b6d4', // Cyan
  '#f97316', // Orange
  '#84cc16', // Lime
  '#e11d48', // Rose
  '#14b8a6'  // Teal
];

const COPY_ICON_SVG = `
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
  </svg>`;

const CHECK_ICON_SVG = `
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <polyline points="20 6 9 17 4 12"></polyline>
  </svg>`;

const EDIT_ICON_SVG = `
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path>
    <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path>
  </svg>`;

const DELETE_ICON_SVG = `
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
    <line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>`;

// Fixed 2-Minute (120s) Vault Session Timer
const FIXED_LOCK_SECONDS = 120;
let lockSecondsRemaining = 0;
let autoLockInterval = null;

function lockVaultNow() {
  VaultCrypto.lock();
  decryptedCache = {};
  lockSecondsRemaining = 0;
  if (autoLockInterval) {
    clearInterval(autoLockInterval);
    autoLockInterval = null;
  }
  const cardModal = document.getElementById('cardModal');
  if (cardModal && cardModal.open) {
    document.getElementById('cardForm').reset();
    cardModal.close();
  }
  render();
}

function startFixedLockTimer() {
  if (!VaultCrypto.isUnlocked()) return;
  if (autoLockInterval) {
    clearInterval(autoLockInterval);
  }
  lockSecondsRemaining = FIXED_LOCK_SECONDS;
  updateVaultButton();

  autoLockInterval = setInterval(() => {
    if (!VaultCrypto.isUnlocked()) {
      clearInterval(autoLockInterval);
      autoLockInterval = null;
      return;
    }
    lockSecondsRemaining -= 1;
    if (lockSecondsRemaining <= 0) {
      lockVaultNow();
    } else {
      updateVaultButton();
    }
  }, 1000);
}

function formatCountdown(sec) {
  const m = String(Math.floor(sec / 60)).padStart(2, '0');
  const s = String(sec % 60).padStart(2, '0');
  return `${m}:${s}`;
}

function updateVaultButton() {
  const btn = document.getElementById('btnVaultToggle');
  if (VaultCrypto.isUnlocked()) {
    btn.textContent = `🔓 Lock Vault (${formatCountdown(lockSecondsRemaining)})`;
    btn.style.borderColor = lockSecondsRemaining <= 20 ? 'var(--warning)' : 'var(--success)';
    btn.style.color = lockSecondsRemaining <= 20 ? 'var(--warning)' : 'var(--success)';
  } else {
    btn.textContent = '🔒 Unlock Vault';
    btn.style.borderColor = 'var(--border)';
    btn.style.color = 'var(--text)';
  }
}

async function syncFromDB() {
  const pill = document.getElementById('dbStatus');
  try {
    state = await CardAPI.fetchState();
    pill.textContent = '● SQLite Connected';
    pill.classList.remove('offline');
    if (VaultCrypto.isUnlocked()) {
      await decryptAllCards();
    }
    render();
    const catModal = document.getElementById('catModal');
    if (catModal && catModal.open) {
      renderCategoryManager();
    }
  } catch (err) {
    pill.textContent = '● Server Offline';
    pill.classList.add('offline');
  }
}

async function decryptAllCards() {
  decryptedCache = {};
  for (const card of state.cards) {
    if (card.vault_cipher && card.vault_iv) {
      decryptedCache[card.id] = await VaultCrypto.decryptCardSecrets(
        card.vault_cipher,
        card.vault_iv
      );
    }
  }
}

function getAllCategories() {
  const set = new Set(state.categories || []);
  state.transactions.forEach(t => {
    if (t.category && t.category.trim()) set.add(t.category.trim());
  });
  if (!set.size) {
    ['Shopping', 'Dining & Groceries', 'Utilities & Bills', 'Travel & Fuel', 'EMI / Subscription', 'Other'].forEach(c => set.add(c));
  }
  return Array.from(set);
}

function getSubcategoriesFor(categoryName) {
  const set = new Set((state.subcategories && state.subcategories[categoryName]) || []);
  state.transactions.forEach(t => {
    if (t.category === categoryName && t.subcategory && t.subcategory.trim()) {
      set.add(t.subcategory.trim());
    }
  });
  return Array.from(set);
}

function getAllSubcategoriesAcrossAll() {
  const set = new Set();
  if (state.subcategories) {
    Object.values(state.subcategories).forEach(arr => {
      (arr || []).forEach(s => { if (s && s.trim()) set.add(s.trim()); });
    });
  }
  state.transactions.forEach(t => {
    if (t.subcategory && t.subcategory.trim()) set.add(t.subcategory.trim());
  });
  return Array.from(set).sort();
}

function populateTxSubcategorySelect(categoryName, preferredSubcat = '') {
  const tSubcat = document.getElementById('tSubcat');
  if (!tSubcat) return;
  const subs = getSubcategoriesFor(categoryName);
  const currentVal = preferredSubcat !== null ? preferredSubcat : tSubcat.value;
  tSubcat.innerHTML = '<option value="">— None —</option>' +
    subs.map(s => `<option value="${s}">${s}</option>`).join('');
  tSubcat.value = subs.includes(currentVal) ? currentVal : '';
}

function populateCategorySelects(preferredSelectVal = null, preferredSubcatVal = null) {
  const cats = getAllCategories();
  const filterCategory = document.getElementById('filterCategory');
  const filterSubcategory = document.getElementById('filterSubcategory');
  const tCat = document.getElementById('tCat');

  const prevFilter = filterCategory ? filterCategory.value : 'ALL';
  const prevSubFilter = filterSubcategory ? filterSubcategory.value : 'ALL';
  const prevTxCat = preferredSelectVal || (tCat ? tCat.value : '');

  if (filterCategory) {
    filterCategory.innerHTML = '<option value="ALL">All Categories</option>' +
      cats.map(c => `<option value="${c}">${c}</option>`).join('');
    filterCategory.value = cats.includes(prevFilter) ? prevFilter : 'ALL';
  }

  if (filterSubcategory) {
    const activeCat = filterCategory ? filterCategory.value : 'ALL';
    const subOptions = activeCat === 'ALL'
      ? getAllSubcategoriesAcrossAll()
      : getSubcategoriesFor(activeCat);
    filterSubcategory.innerHTML = '<option value="ALL">All Sub-Categories</option>' +
      subOptions.map(s => `<option value="${s}">${s}</option>`).join('');
    filterSubcategory.value = subOptions.includes(prevSubFilter) ? prevSubFilter : 'ALL';
  }

  if (tCat) {
    tCat.innerHTML = cats.map(c => `<option value="${c}">${c}</option>`).join('');
    if (prevTxCat && cats.includes(prevTxCat)) {
      tCat.value = prevTxCat;
    }
    populateTxSubcategorySelect(tCat.value, preferredSubcatVal);
  }
}

function openCategoryModal() {
  document.getElementById('addCatForm').reset();
  const cats = getAllCategories();
  if (!expandedManagerCat || !cats.includes(expandedManagerCat)) {
    expandedManagerCat = cats[0] || null;
  }
  renderCategoryManager();
  document.getElementById('catModal').showModal();
}

function renderCategoryManager() {
  const listEl = document.getElementById('catManagerList');
  const cats = getAllCategories();
  if (!cats.length) {
    listEl.innerHTML = `<div class="subtitle" style="padding:14px; text-align:center;">No categories yet.</div>`;
    return;
  }

  listEl.innerHTML = cats.map(cat => {
    const count = state.transactions.filter(t => t.category === cat).length;
    const subs = getSubcategoriesFor(cat);
    const isExpanded = expandedManagerCat === cat;
    const isFallback = cat === 'Other' && cats.length === 1;

    const subRowsHTML = subs.length
      ? subs.map(sub => {
          const subCount = state.transactions.filter(t => t.category === cat && t.subcategory === sub).length;
          return `
            <div class="subcat-item">
              <div class="subcat-item-left">
                <span>↳ ${sub}</span>
                <span class="cat-count-badge">${subCount} tx</span>
              </div>
              <div class="cat-row-actions">
                <button type="button" class="btn btn-outline btn-xs" data-subcat-action="rename" data-cat="${cat}" data-subcat="${sub}">Rename</button>
                <button type="button" class="btn btn-danger btn-xs btn-icon" data-subcat-action="delete" data-cat="${cat}" data-subcat="${sub}" title="Delete Sub-Category">${DELETE_ICON_SVG}</button>
              </div>
            </div>
          `;
        }).join('')
      : `<div class="subtitle" style="font-size:0.74rem;">No sub-categories yet. Add one above.</div>`;

    return `
      <div class="cat-group">
        <div class="cat-row">
          <div class="cat-row-info" data-cat-action="toggle-expand" data-cat="${cat}" title="Click to manage sub-categories">
            <span class="cat-expand-arrow">${isExpanded ? '▼' : '▶'}</span>
            <strong>${cat}</strong>
            <span class="cat-count-badge">${subs.length} sub • ${count} tx</span>
          </div>
          <div class="cat-row-actions">
            <button type="button" class="btn btn-outline btn-xs" data-cat-action="toggle-expand" data-cat="${cat}">${isExpanded ? 'Hide Sub' : 'Sub-Cats'}</button>
            <button type="button" class="btn btn-outline btn-xs" data-cat-action="rename" data-cat="${cat}">Rename</button>
            ${!isFallback ? `<button type="button" class="btn btn-danger btn-xs btn-icon" data-cat-action="delete" data-cat="${cat}" title="Delete Category">${DELETE_ICON_SVG}</button>` : ''}
          </div>
        </div>
        ${isExpanded ? `
          <div class="subcat-panel">
            <form class="subcat-add-inline" data-subcat-add-form="${cat}">
              <input type="text" placeholder="Add sub-category under ${cat}..." required />
              <button type="submit" class="btn btn-xs">+ Add Sub</button>
            </form>
            ${subRowsHTML}
          </div>
        ` : ''}
      </div>
    `;
  }).join('');
}

function renderCategoryPieChart(txsForChart, activeCategoryFilter, activeSubcategoryFilter) {
  const svg = document.getElementById('categoryPieSvg');
  const legendEl = document.getElementById('categoryPieLegend');
  const totalValEl = document.getElementById('pieTotalVal');
  const scopeSubEl = document.getElementById('chartScopeSubtitle');
  const titleEl = document.getElementById('chartPanelTitle');
  const backBtn = document.getElementById('btnChartBack');
  const centerTitleEl = document.getElementById('pieCenterTitle');

  const cardSelect = document.getElementById('filterCard');
  const statusSelect = document.getElementById('filterStatus');
  const cardText = cardSelect.options[cardSelect.selectedIndex]?.text || 'All Cards';
  const statusText = statusSelect.options[statusSelect.selectedIndex]?.text || 'All Statuses';

  const isDrilldown = activeCategoryFilter !== 'ALL';
  titleEl.textContent = isDrilldown ? activeCategoryFilter : 'Spend by Category';
  backBtn.style.display = isDrilldown ? 'inline-block' : 'none';
  centerTitleEl.textContent = isDrilldown ? 'Category Spend' : 'Total Spend';
  scopeSubEl.textContent = `${cardText} • ${statusText}`;

  const totalsMap = {};
  if (isDrilldown) {
    txsForChart
      .filter(tx => tx.category === activeCategoryFilter)
      .forEach(tx => {
        const label = (tx.subcategory && tx.subcategory.trim()) ? tx.subcategory.trim() : 'General (No Sub)';
        totalsMap[label] = (totalsMap[label] || 0) + tx.amount;
      });
  } else {
    txsForChart.forEach(tx => {
      const cat = tx.category || 'Other';
      totalsMap[cat] = (totalsMap[cat] || 0) + tx.amount;
    });
  }

  const entries = Object.entries(totalsMap)
    .map(([label, amount]) => ({ label, amount }))
    .sort((a, b) => b.amount - a.amount);

  const grandTotal = entries.reduce((sum, e) => sum + e.amount, 0);
  totalValEl.textContent = `₹${Math.round(grandTotal).toLocaleString('en-IN')}`;

  if (!entries.length || grandTotal <= 0) {
    svg.innerHTML = `<circle cx="110" cy="110" r="82" fill="none" stroke="var(--border)" stroke-width="28"></circle>`;
    legendEl.innerHTML = `<div class="subtitle" style="text-align:center; padding: 10px 0;">No transactions in current filter.</div>`;
    return;
  }

  const cx = 110;
  const cy = 110;
  const r = 82;
  const strokeWidth = 28;
  const circumference = 2 * Math.PI * r;

  let cumulativeOffset = 0;
  const slicesHTML = entries.map((item, idx) => {
    const color = PIE_PALETTE[idx % PIE_PALETTE.length];
    const fraction = item.amount / grandTotal;
    const dashLen = fraction * circumference;
    const isDimmed = isDrilldown && activeSubcategoryFilter !== 'ALL' && activeSubcategoryFilter !== item.label;
    const dataAttr = isDrilldown
      ? `data-pie-subcat="${item.label}"`
      : `data-pie-cat="${item.label}"`;

    const circle = `
      <circle
        class="pie-slice"
        ${dataAttr}
        cx="${cx}" cy="${cy}" r="${r}"
        fill="none"
        stroke="${color}"
        stroke-width="${strokeWidth}"
        stroke-dasharray="${dashLen} ${circumference}"
        stroke-dashoffset="${-cumulativeOffset}"
        style="opacity: ${isDimmed ? 0.3 : 1};"
      >
        <title>${item.label}: ₹${item.amount.toLocaleString('en-IN')} (${Math.round(fraction * 100)}%)</title>
      </circle>`;
    cumulativeOffset += dashLen;
    return circle;
  }).join('');

  svg.innerHTML = slicesHTML;

  legendEl.innerHTML = entries.map((item, idx) => {
    const color = PIE_PALETTE[idx % PIE_PALETTE.length];
    const pct = Math.round((item.amount / grandTotal) * 100);
    const isActive = isDrilldown && activeSubcategoryFilter === item.label;
    const dataAttr = isDrilldown
      ? `data-pie-subcat="${item.label}"`
      : `data-pie-cat="${item.label}"`;
    const hintText = isDrilldown
      ? `Click to filter by ${item.label}`
      : `Click to view sub-categories of ${item.label}`;

    return `
      <div class="pie-legend-item ${isActive ? 'active' : ''}" ${dataAttr} title="${hintText}">
        <div class="pie-legend-left">
          <span class="pie-swatch" style="background:${color};"></span>
          <span class="pie-cat-name">${item.label}</span>
        </div>
        <div class="pie-legend-right">
          <span class="pie-amt">₹${Math.round(item.amount).toLocaleString('en-IN')}</span>
          <span class="pie-pct">${pct}%</span>
        </div>
      </div>
    `;
  }).join('');
}

function updateDuePreview() {
  const billVal = document.getElementById('cBillDay').value;
  const graceVal = document.getElementById('cGraceDays').value;
  if (!billVal || !graceVal) {
    document.getElementById('duePreviewBox').textContent = 'Next calculated due date: —';
    return;
  }
  const billDay = parseInt(billVal, 10);
  const graceDays = parseInt(graceVal, 10);
  const info = ScheduleEngine.getScheduleInfo(billDay, graceDays);
  document.getElementById('duePreviewBox').innerHTML =
    `Statement: <strong>${info.stmtLabel}</strong> (${info.cycleLabel}) • Due: <strong>${info.dueLabel}</strong> (${info.daysLeft === 0 ? 'Today' : info.daysLeft + 'd away'})`;
}

function openCardModal(card = null) {
  if (card && card.vault_cipher && !VaultCrypto.isUnlocked()) {
    pendingActionAfterUnlock = () => openCardModal(card);
    openUnlockModal();
    return;
  }

  const form = document.getElementById('cardForm');
  form.reset();

  if (card) {
    const secrets = decryptedCache[card.id] || {};
    document.getElementById('cardModalTitle').textContent = 'Edit Credit Card';
    document.getElementById('cardModalSubmit').textContent = 'Encrypt & Update';
    document.getElementById('cId').value = card.id;
    document.getElementById('cName').value = card.name;
    document.getElementById('cNetwork').value = card.network || '';
    document.getElementById('cHolderName').value = card.holder_name || '';
    document.getElementById('cFullNum').value = VaultCrypto.formatCardNumber(secrets.fullNumber || '');
    document.getElementById('cExpiry').value = secrets.expiry || '';
    document.getElementById('cCvv').value = secrets.cvv || '';
    document.getElementById('cVaultPin').value = VaultCrypto.masterPin || '';
    document.getElementById('cLimit').value = card.card_limit;
    document.getElementById('cBillDay').value = card.bill_day;
    document.getElementById('cGraceDays').value = card.grace_days;
    document.getElementById('cNotes').value = card.notes || '';
  } else {
    document.getElementById('cardModalTitle').textContent = 'Add Credit Card';
    document.getElementById('cardModalSubmit').textContent = 'Encrypt & Save';
    document.getElementById('cId').value = '';
    document.getElementById('cNetwork').value = '';
    document.getElementById('cHolderName').value = '';
    document.getElementById('cBillDay').value = '';
    document.getElementById('cGraceDays').value = '';
    if (VaultCrypto.isUnlocked()) {
      document.getElementById('cVaultPin').value = VaultCrypto.masterPin;
    }
  }

  updateDuePreview();
  document.getElementById('cardModal').showModal();
}

function openTxModal(tx = null) {
  if (!state.cards.length) return alert('Add at least one credit card first.');
  const form = document.getElementById('txForm');
  form.reset();
  populateCategorySelects(tx ? tx.category : null, tx ? (tx.subcategory || '') : '');

  if (tx) {
    document.getElementById('txModalTitle').textContent = 'Edit Transaction';
    document.getElementById('txModalSubmit').textContent = 'Update Transaction';
    document.getElementById('tId').value = tx.id;
    document.getElementById('tCardId').value = tx.card_id;
    document.getElementById('tDate').value = tx.tx_date;
    document.getElementById('tDesc').value = tx.description;
    document.getElementById('tCat').value = tx.category;
    populateTxSubcategorySelect(tx.category, tx.subcategory || '');
    document.getElementById('tAmount').value = tx.amount;
  } else {
    document.getElementById('txModalTitle').textContent = 'Log Card Transaction';
    document.getElementById('txModalSubmit').textContent = 'Save Transaction';
    document.getElementById('tId').value = '';
    document.getElementById('tDate').valueAsDate = new Date();
  }

  document.getElementById('txModal').showModal();
}

function openBillModal(cardId) {
  const card = state.cards.find(c => c.id === cardId);
  if (!card) return;

  const cycles = ScheduleEngine.getStatementCycles(card.bill_day, card.grace_days, 14);
  const select = document.getElementById('billCycleSelect');

  select.innerHTML = cycles.map(cyc => {
    const unpaidInCyc = state.transactions.filter(
      t => t.card_id === card.id && !t.paid && t.tx_date >= cyc.startISO && t.tx_date <= cyc.endISO
    );
    const unpaidSum = unpaidInCyc.reduce((s, t) => s + t.amount, 0);
    const tag = unpaidInCyc.length ? ` — ₹${unpaidSum.toLocaleString('en-IN')} unpaid` : '';
    return `<option value="${cyc.key}">${cyc.label}${tag}</option>`;
  }).join('');

  const firstUnpaidBilled = cycles.find(
    cyc => !cyc.isUnbilled && state.transactions.some(
      t => t.card_id === card.id && !t.paid && t.tx_date >= cyc.startISO && t.tx_date <= cyc.endISO
    )
  );
  select.value = firstUnpaidBilled ? firstUnpaidBilled.key : cycles[1].key;

  activeBillSettlement = { cardId: card.id, cycles };
  document.getElementById('billModalTitle').textContent = `${card.name} (••${card.last4}) — Statement Bill`;
  renderBillCycleView();
  document.getElementById('billModal').showModal();
}

function renderBillCycleView() {
  if (!activeBillSettlement) return;
  const { cardId, cycles } = activeBillSettlement;
  const selectedKey = document.getElementById('billCycleSelect').value;
  const cyc = cycles.find(c => c.key === selectedKey) || cycles[1];

  const cycleTxs = state.transactions
    .filter(t => t.card_id === cardId && t.tx_date >= cyc.startISO && t.tx_date <= cyc.endISO)
    .sort((a, b) => a.tx_date.localeCompare(b.tx_date));

  const cycleFullTotal = cycleTxs.reduce((sum, t) => sum + t.amount, 0);
  const unpaidTxs = cycleTxs.filter(t => !t.paid);
  const unpaidTotal = unpaidTxs.reduce((sum, t) => sum + t.amount, 0);

  activeBillSettlement.startDate = cyc.startISO;
  activeBillSettlement.endDate = cyc.endISO;

  document.getElementById('billSummaryBox').innerHTML = `
    <div class="bill-meta">
      <div><strong>Billing Period:</strong> ${cyc.cycleLabel}</div>
      <div><strong>Statement Date:</strong> ${cyc.stmtLabel} &nbsp;|&nbsp; <strong>Due Date:</strong> ${cyc.dueLabel}</div>
      <div><strong>Full Statement Total:</strong> ₹${cycleFullTotal.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} (${cycleTxs.length} items)</div>
    </div>
    <div class="bill-total-block">
      <div class="bill-total-label">Unpaid Due</div>
      <div class="bill-total-val">₹${unpaidTotal.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
    </div>
  `;

  const tbody = document.getElementById('billItemsBody');
  if (!cycleTxs.length) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; color:var(--muted); padding:16px;">No transactions logged in this billing cycle.</td></tr>`;
  } else {
    tbody.innerHTML = cycleTxs.map(t => `
      <tr>
        <td>${t.tx_date}</td>
        <td>${t.description}</td>
        <td>
          <div>${t.category}</div>
          ${t.subcategory ? `<div class="tx-subcat-tag">↳ ${t.subcategory}</div>` : ''}
        </td>
        <td><span class="status-pill ${t.paid ? 'status-paid' : cyc.isUnbilled ? 'status-unbilled' : 'status-billed'}">${t.paid ? 'Paid' : cyc.isUnbilled ? 'Unbilled' : 'Billed'}</span></td>
        <td style="text-align:right; font-weight:600;">₹${t.amount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
      </tr>
    `).join('');
  }

  const confirmBtn = document.getElementById('btnConfirmBillPaid');
  confirmBtn.disabled = unpaidTxs.length === 0;
  confirmBtn.textContent = unpaidTxs.length === 0
    ? '✓ Cycle Settled'
    : `✓ Verify & Mark ${unpaidTxs.length} Item(s) Paid`;
}

function openUnlockModal() {
  document.getElementById('unlockForm').reset();
  document.getElementById('unlockError').style.display = 'none';
  document.getElementById('unlockModal').showModal();
}

function openRekeyModal() {
  const encryptedCards = state.cards.filter(c => c.vault_cipher && c.vault_iv);
  if (!encryptedCards.length) {
    return alert('No encrypted cards found in the vault yet. Add a card first.');
  }
  document.getElementById('rekeyForm').reset();
  document.getElementById('rekeyError').style.display = 'none';
  if (VaultCrypto.isUnlocked()) {
    document.getElementById('rOldPin').value = VaultCrypto.masterPin;
  }
  document.getElementById('rekeyModal').showModal();
}

function requestNotifications() {
  if (!('Notification' in window)) return alert('Desktop notifications not supported.');
  Notification.requestPermission().then(perm => {
    if (perm === 'granted') {
      new Notification('CardCommand Alerts Active', {
        body: 'You will receive alerts 3 days before calculated due dates.'
      });
      checkReminders();
    }
  });
}

function checkReminders() {
  if (Notification.permission !== 'granted') return;
  state.cards.forEach(card => {
    const sched = ScheduleEngine.getScheduleInfo(card.bill_day, card.grace_days);
    const billedDue = state.transactions
      .filter(t => t.card_id === card.id && !t.paid && t.tx_date <= sched.lastStmtISO)
      .reduce((sum, t) => sum + t.amount, 0);

    if (billedDue > 0 && sched.daysLeft <= 3) {
      new Notification(`Payment Due ${sched.dueLabel}: ${card.name}`, {
        body: `₹${billedDue.toLocaleString('en-IN')} statement bill is due in ${sched.daysLeft} day(s) (••${card.last4}).`
      });
    }
  });
}

function render() {
  updateVaultButton();
  populateCategorySelects();

  const cardsList = document.getElementById('cardsList');
  const filterCard = document.getElementById('filterCard');
  const tCardId = document.getElementById('tCardId');
  const vaultCardSelect = document.getElementById('vaultCardSelect');
  const currentFilter = filterCard.value;

  cardsList.innerHTML = '';
  filterCard.innerHTML = '<option value="ALL">All Cards</option>';
  tCardId.innerHTML = '';
  if (vaultCardSelect) vaultCardSelect.innerHTML = '';

  let totalDue = 0;
  let totalLimit = 0;
  let soonestCard = null;
  let minDays = 999;

  const enrichedCards = state.cards
    .map(c => ({ ...c, sched: ScheduleEngine.getScheduleInfo(c.bill_day, c.grace_days) }))
    .sort((a, b) => a.sched.daysLeft - b.sched.daysLeft);

  if (activeCardIndex >= enrichedCards.length) {
    activeCardIndex = Math.max(0, enrichedCards.length - 1);
  }

  if (vaultCardSelect) {
    vaultCardSelect.style.display = enrichedCards.length ? 'block' : 'none';
  }

  // Populate KPIs and dropdowns across all cards
  enrichedCards.forEach((card, idx) => {
    const cardUnpaidTxs = state.transactions.filter(t => t.card_id === card.id && !t.paid);
    const billedDue = cardUnpaidTxs
      .filter(t => t.tx_date <= card.sched.lastStmtISO)
      .reduce((sum, t) => sum + t.amount, 0);
    const totalCardUnpaid = cardUnpaidTxs.reduce((sum, t) => sum + t.amount, 0);

    totalDue += totalCardUnpaid;
    totalLimit += card.card_limit;
    const { dueLabel, daysLeft } = card.sched;

    if (billedDue > 0 && daysLeft < minDays) {
      minDays = daysLeft;
      soonestCard = `${card.name} — ${dueLabel} (${daysLeft === 0 ? 'Today' : daysLeft + 'd'})`;
    }

    filterCard.innerHTML += `<option value="${card.id}">${card.name} (••${card.last4})</option>`;
    tCardId.innerHTML += `<option value="${card.id}">${card.name} (••${card.last4})</option>`;
    if (vaultCardSelect) {
      vaultCardSelect.innerHTML += `<option value="${idx}">${idx + 1}. ${card.name} (••${card.last4}) — Due ${dueLabel}</option>`;
    }
  });

  // Render only the active card in the carousel
  if (!enrichedCards.length) {
    cardsList.innerHTML = `<div class="subtitle" style="text-align:center; padding: 20px 0;">No cards added yet. Click <strong>+ Add Card</strong> to start.</div>`;
  } else {
    if (vaultCardSelect) {
      vaultCardSelect.value = String(activeCardIndex);
    }

    const card = enrichedCards[activeCardIndex];
    const cardUnpaidTxs = state.transactions.filter(t => t.card_id === card.id && !t.paid);
    const billedDue = cardUnpaidTxs
      .filter(t => t.tx_date <= card.sched.lastStmtISO)
      .reduce((sum, t) => sum + t.amount, 0);
    const unbilledSpend = cardUnpaidTxs
      .filter(t => t.tx_date > card.sched.lastStmtISO)
      .reduce((sum, t) => sum + t.amount, 0);
    const totalCardUnpaid = billedDue + unbilledSpend;

    const util = Math.min(100, Math.round((totalCardUnpaid / card.card_limit) * 100));
    const { dueLabel, stmtLabel, daysLeft } = card.sched;
    const dueDaysText = daysLeft === 0 ? 'Due Today' : `${daysLeft}d`;

    const unlockedSecrets = decryptedCache[card.id];
    const displayNum = unlockedSecrets
      ? VaultCrypto.formatCardNumber(unlockedSecrets.fullNumber)
      : `•••• •••• •••• ${card.last4}`;

    const copyNumBtnHTML = unlockedSecrets
      ? `<button class="copy-chip" data-copy="${unlockedSecrets.fullNumber}" title="Copy Card Number" aria-label="Copy Card Number">${COPY_ICON_SVG}</button>`
      : '';

    const holderHTML = card.holder_name
      ? `<span class="cc-holder" title="${card.holder_name}">${card.holder_name}</span>`
      : `<span></span>`;

    const secretStripHTML = unlockedSecrets
      ? `
        <div class="secret-strip">
          ${holderHTML}
          <span class="cc-secrets-right">exp: ${unlockedSecrets.expiry} &nbsp;|&nbsp; cvv: ${unlockedSecrets.cvv}</span>
        </div>`
      : `
        <div class="secret-strip">
          ${holderHTML}
          <span class="cc-secrets-right">exp: ••/•• &nbsp;|&nbsp; cvv: •••</span>
        </div>`;

    const reviewBillBtnHTML = billedDue > 0
      ? `<button class="btn btn-xs" data-action="review-bill" data-id="${card.id}">📄 Review Bill (₹${billedDue.toLocaleString('en-IN')})</button>`
      : `<button class="btn btn-outline btn-xs" data-action="review-bill" data-id="${card.id}">📄 Statement</button>`;

    const dotsHTML = enrichedCards
      .map((_, idx) => `<button class="cc-dot ${idx === activeCardIndex ? 'active' : ''}" data-card-idx="${idx}" title="Card ${idx + 1}" aria-label="Show Card ${idx + 1}"></button>`)
      .join('');

    const navHTML = enrichedCards.length > 1
      ? `
        <div class="cc-carousel-nav">
          <button class="cc-nav-btn" data-action="prev-card" ${activeCardIndex === 0 ? 'disabled' : ''}>◀ Prev</button>
          <div class="cc-carousel-status">
            <span class="cc-carousel-count">${activeCardIndex + 1} / ${enrichedCards.length}</span>
            <div class="cc-dots">${dotsHTML}</div>
          </div>
          <button class="cc-nav-btn" data-action="next-card" ${activeCardIndex === enrichedCards.length - 1 ? 'disabled' : ''}>Next ▶</button>
        </div>`
      : '';

    cardsList.innerHTML = `
      <div class="cc-item">
        <div class="cc-top">
          <div class="cc-title-block">
            <div class="cc-name">${card.name}</div>
            ${card.network ? `<div class="cc-network">${card.network}</div>` : ''}
          </div>
          <div class="cc-top-right">
            <span class="badge ${daysLeft <= 5 ? 'badge-due' : 'badge-warn'}">
              <span>Due Date</span>
              <span class="badge-sub">${dueLabel} (${dueDaysText})</span>
            </span>
          </div>
        </div>
        <div class="cc-num-row">
          <div class="cc-num">${displayNum}</div>
          ${copyNumBtnHTML}
        </div>
        ${secretStripHTML}
        <div class="progress-bar">
          <div class="progress-fill" style="width: ${util}%; background: ${util > 30 ? 'var(--warning)' : 'var(--success)'}"></div>
        </div>
        <div class="cc-footer">
          <div class="cc-tag-grid">
            <div class="cc-stat-tag">
              <span class="cc-stat-label">Stmt Dt.</span>
              <span class="cc-stat-val">${stmtLabel}</span>
            </div>
            <div class="cc-stat-tag">
              <span class="cc-stat-label">Bill Due</span>
              <span class="cc-stat-val ${billedDue > 0 ? 'has-due' : ''}">₹${billedDue.toLocaleString('en-IN')}</span>
            </div>
            <div class="cc-stat-tag">
              <span class="cc-stat-label">Unbilled</span>
              <span class="cc-stat-val">₹${unbilledSpend.toLocaleString('en-IN')}</span>
            </div>
            <div class="cc-stat-tag">
              <span class="cc-stat-label">Limit</span>
              <span class="cc-stat-val">₹${card.card_limit.toLocaleString('en-IN')}</span>
            </div>
          </div>
        </div>
        ${card.notes ? `<div class="cc-note">${card.notes}</div>` : ''}
        <div class="cc-bottom-bar">
          <div class="cc-bottom-left">
            ${reviewBillBtnHTML}
          </div>
          <div class="cc-bottom-actions">
            <button class="btn btn-outline btn-xs btn-icon" data-action="edit-card" data-id="${card.id}" title="Edit Card" aria-label="Edit Card">${EDIT_ICON_SVG}</button>
            <button class="btn btn-danger btn-xs btn-icon" data-action="delete-card" data-id="${card.id}" title="Delete Card" aria-label="Delete Card">${DELETE_ICON_SVG}</button>
          </div>
        </div>
      </div>
      ${navHTML}
    `;
  }

  if ([...filterCard.options].some(o => o.value === currentFilter)) {
    filterCard.value = currentFilter;
  }

  document.getElementById('kpiTotalDue').textContent = `₹${totalDue.toLocaleString('en-IN')}`;
  document.getElementById('kpiTotalLimit').textContent = `₹${totalLimit.toLocaleString('en-IN')}`;
  document.getElementById('kpiUtil').textContent = totalLimit ? `${Math.round((totalDue / totalLimit) * 100)}%` : '0%';
  document.getElementById('kpiNextDue').textContent = soonestCard || 'All Clear';

  const statusFilter = document.getElementById('filterStatus').value;
  const catFilter = document.getElementById('filterCategory').value;
  const subcatFilter = document.getElementById('filterSubcategory').value;
  const query = document.getElementById('searchBox').value.toLowerCase();
  const tbody = document.getElementById('txTableBody');
  tbody.innerHTML = '';

  const cardMap = Object.fromEntries(enrichedCards.map(c => [c.id, c]));

  // Base filtered transactions (Card + Status + Search) used for the Category/Sub-Category Pie Chart
  const baseFilteredTxs = state.transactions.filter(tx => {
    const card = cardMap[tx.card_id];
    const isBilled = !tx.paid && card && tx.tx_date <= card.sched.lastStmtISO;
    const isUnbilled = !tx.paid && (!card || tx.tx_date > card.sched.lastStmtISO);

    if (filterCard.value !== 'ALL' && tx.card_id !== filterCard.value) return false;
    if (statusFilter === 'BILLED' && !isBilled) return false;
    if (statusFilter === 'UNBILLED' && !isUnbilled) return false;
    if (statusFilter === 'PAID' && !tx.paid) return false;
    if (
      query &&
      !tx.description.toLowerCase().includes(query) &&
      !tx.category.toLowerCase().includes(query) &&
      !(tx.subcategory || '').toLowerCase().includes(query)
    ) return false;
    return true;
  });

  renderCategoryPieChart(baseFilteredTxs, catFilter, subcatFilter);

  const tableTxs = baseFilteredTxs.filter(tx => {
    if (catFilter !== 'ALL' && tx.category !== catFilter) return false;
    if (subcatFilter !== 'ALL') {
      const txSubLabel = (tx.subcategory && tx.subcategory.trim()) ? tx.subcategory.trim() : 'General (No Sub)';
      if (txSubLabel !== subcatFilter) return false;
    }
    return true;
  });

  tableTxs.forEach(tx => {
    const card = cardMap[tx.card_id];
    const isBilled = !tx.paid && card && tx.tx_date <= card.sched.lastStmtISO;
    const statusHTML = tx.paid
      ? `<span class="status-pill status-paid">Paid</span>`
      : isBilled
        ? `<span class="status-pill status-billed">Billed</span>`
        : `<span class="status-pill status-unbilled">Unbilled</span>`;

    tbody.innerHTML += `
      <tr>
        <td>${tx.tx_date}</td>
        <td>${card ? `${card.name} (••${card.last4})` : 'Unknown'}</td>
        <td>${tx.description}</td>
        <td>
          <div class="tx-cat-main">${tx.category}</div>
          ${tx.subcategory ? `<div class="tx-subcat-tag">↳ ${tx.subcategory}</div>` : ''}
        </td>
        <td><strong>₹${tx.amount.toLocaleString('en-IN')}</strong></td>
        <td>${statusHTML}</td>
        <td class="row-actions">
          <button class="btn btn-outline btn-xs" data-action="toggle-tx" data-id="${tx.id}">${tx.paid ? 'Undo' : 'Paid'}</button>
          <button class="btn btn-outline btn-xs btn-icon" data-action="edit-tx" data-id="${tx.id}" title="Edit Transaction" aria-label="Edit Transaction">${EDIT_ICON_SVG}</button>
          <button class="btn btn-danger btn-xs btn-icon" data-action="delete-tx" data-id="${tx.id}" title="Delete Transaction" aria-label="Delete Transaction">${DELETE_ICON_SVG}</button>
        </td>
      </tr>
    `;
  });
}

// Event Bindings
document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('btnNotify').addEventListener('click', requestNotifications);
  document.getElementById('btnOpenCardModal').addEventListener('click', () => openCardModal());
  document.getElementById('btnOpenRekeyModal').addEventListener('click', openRekeyModal);
  document.getElementById('btnOpenCatModal').addEventListener('click', openCategoryModal);

  document.getElementById('btnChartBack').addEventListener('click', () => {
    document.getElementById('filterCategory').value = 'ALL';
    document.getElementById('filterSubcategory').value = 'ALL';
    render();
  });

  document.getElementById('tCat').addEventListener('change', e => {
    populateTxSubcategorySelect(e.target.value, '');
  });

  document.getElementById('btnQuickAddCat').addEventListener('click', async () => {
    const name = prompt('Enter new parent category name:');
    if (!name || !name.trim()) return;
    const clean = name.trim();
    await CardAPI.addCategory(clean);
    await syncFromDB();
    populateCategorySelects(clean, '');
  });

  document.getElementById('btnQuickAddSubcat').addEventListener('click', async () => {
    const activeCat = document.getElementById('tCat').value;
    if (!activeCat) return alert('Select a parent category first.');
    const name = prompt(`Enter new sub-category under "${activeCat}":`);
    if (!name || !name.trim()) return;
    const clean = name.trim();
    await CardAPI.addSubcategory(activeCat, clean);
    await syncFromDB();
    populateCategorySelects(activeCat, clean);
  });

  document.getElementById('addCatForm').addEventListener('submit', async e => {
    e.preventDefault();
    const input = document.getElementById('newCatName');
    const clean = input.value.trim();
    if (!clean) return;
    await CardAPI.addCategory(clean);
    expandedManagerCat = clean;
    input.value = '';
    await syncFromDB();
  });

  document.getElementById('catManagerList').addEventListener('submit', async e => {
    const subForm = e.target.closest('[data-subcat-add-form]');
    if (!subForm) return;
    e.preventDefault();
    const catName = subForm.dataset.subcatAddForm;
    const input = subForm.querySelector('input');
    const clean = input.value.trim();
    if (!clean) return;
    await CardAPI.addSubcategory(catName, clean);
    expandedManagerCat = catName;
    await syncFromDB();
  });

  document.getElementById('catManagerList').addEventListener('click', async e => {
    const subBtn = e.target.closest('[data-subcat-action]');
    if (subBtn) {
      const action = subBtn.dataset.subcatAction;
      const catName = subBtn.dataset.cat;
      const oldSub = subBtn.dataset.subcat;

      if (action === 'rename') {
        const nextSub = prompt(`Rename sub-category "${oldSub}" under "${catName}" to:`, oldSub);
        if (!nextSub || !nextSub.trim() || nextSub.trim() === oldSub) return;
        await CardAPI.renameSubcategory(catName, oldSub, nextSub.trim());
        expandedManagerCat = catName;
        await syncFromDB();
      } else if (action === 'delete') {
        const count = state.transactions.filter(t => t.category === catName && t.subcategory === oldSub).length;
        const msg = count > 0
          ? `Delete sub-category "${oldSub}"? Its ${count} transaction(s) will remain under "${catName}" with no sub-category.`
          : `Delete sub-category "${oldSub}"?`;
        if (!confirm(msg)) return;
        await CardAPI.deleteSubcategory(catName, oldSub);
        expandedManagerCat = catName;
        await syncFromDB();
      }
      return;
    }

    const btn = e.target.closest('[data-cat-action]');
    if (!btn) return;
    const action = btn.dataset.catAction;
    const oldName = btn.dataset.cat;

    if (action === 'toggle-expand') {
      expandedManagerCat = expandedManagerCat === oldName ? null : oldName;
      renderCategoryManager();
    } else if (action === 'rename') {
      const nextName = prompt(`Rename category "${oldName}" to:`, oldName);
      if (!nextName || !nextName.trim() || nextName.trim() === oldName) return;
      await CardAPI.renameCategory(oldName, nextName.trim());
      if (expandedManagerCat === oldName) expandedManagerCat = nextName.trim();
      await syncFromDB();
    } else if (action === 'delete') {
      const count = state.transactions.filter(t => t.category === oldName).length;
      const msg = count > 0
        ? `Delete "${oldName}"? Its ${count} existing transaction(s) will be reassigned to "Other".`
        : `Delete category "${oldName}" and its sub-categories?`;
      if (!confirm(msg)) return;
      await CardAPI.deleteCategory(oldName, 'Other');
      if (expandedManagerCat === oldName) expandedManagerCat = null;
      await syncFromDB();
    }
  });

  document.getElementById('btnVaultToggle').addEventListener('click', () => {
    if (VaultCrypto.isUnlocked()) {
      lockVaultNow();
    } else {
      openUnlockModal();
    }
  });

  document.getElementById('cFullNum').addEventListener('input', e => {
    const digits = e.target.value.replace(/\D/g, '').slice(0, 19);
    e.target.value = VaultCrypto.formatCardNumber(digits);
  });

  document.getElementById('cExpiry').addEventListener('input', e => {
    let v = e.target.value.replace(/\D/g, '').slice(0, 4);
    if (v.length >= 3) v = v.slice(0, 2) + '/' + v.slice(2);
    e.target.value = v;
  });

  document.getElementById('btnOpenTxModal').addEventListener('click', () => openTxModal());

  document.getElementById('billCycleSelect').addEventListener('change', renderBillCycleView);

  document.getElementById('btnConfirmBillPaid').addEventListener('click', async () => {
    if (!activeBillSettlement) return;
    const activeCardId = activeBillSettlement.cardId;
    await CardAPI.settleCard(
      activeCardId,
      activeBillSettlement.startDate,
      activeBillSettlement.endDate
    );
    await syncFromDB();
    openBillModal(activeCardId);
  });

  document.querySelectorAll('[data-close-modal]').forEach(btn => {
    btn.addEventListener('click', () => {
      pendingActionAfterUnlock = null;
      btn.closest('dialog').close();
    });
  });

  document.getElementById('cBillDay').addEventListener('input', updateDuePreview);
  document.getElementById('cGraceDays').addEventListener('input', updateDuePreview);

  document.getElementById('unlockForm').addEventListener('submit', async e => {
    e.preventDefault();
    const pin = document.getElementById('uPin').value;
    try {
      VaultCrypto.setPin(pin);
      await decryptAllCards();
      document.getElementById('unlockModal').close();
      startFixedLockTimer();
      render();

      if (pendingActionAfterUnlock) {
        const fn = pendingActionAfterUnlock;
        pendingActionAfterUnlock = null;
        fn();
      }
    } catch (err) {
      lockVaultNow();
      document.getElementById('unlockError').style.display = 'block';
    }
  });

  document.getElementById('rekeyForm').addEventListener('submit', async e => {
    e.preventDefault();
    const errBox = document.getElementById('rekeyError');
    errBox.style.display = 'none';

    const oldPin = document.getElementById('rOldPin').value;
    const newPin = document.getElementById('rNewPin').value;
    const confirmPin = document.getElementById('rConfirmPin').value;

    if (newPin !== confirmPin) {
      errBox.textContent = 'New Master PIN and Confirm PIN do not match.';
      errBox.style.display = 'block';
      return;
    }

    try {
      const rekeyPayload = [];
      for (const card of state.cards) {
        if (!card.vault_cipher || !card.vault_iv) continue;
        const plainSecrets = await VaultCrypto.decryptCardSecrets(
          card.vault_cipher,
          card.vault_iv,
          oldPin
        );
        const freshEncrypted = await VaultCrypto.encryptCardSecrets(plainSecrets, newPin);
        rekeyPayload.push({
          id: card.id,
          vault_cipher: freshEncrypted.vault_cipher,
          vault_iv: freshEncrypted.vault_iv
        });
      }

      await CardAPI.rekeyCards(rekeyPayload);

      VaultCrypto.setPin(newPin);
      e.target.reset();
      document.getElementById('rekeyModal').close();
      await syncFromDB();
      startFixedLockTimer();
      alert(`Master Vault PIN updated! ${rekeyPayload.length} card(s) re-encrypted in SQLite.`);
    } catch (err) {
      errBox.textContent = 'Current Master PIN is incorrect (or a card uses a different PIN).';
      errBox.style.display = 'block';
    }
  });

  document.getElementById('cardForm').addEventListener('submit', async e => {
    e.preventDefault();
    const rawNumber = document.getElementById('cFullNum').value.replace(/\D/g, '');
    if (rawNumber.length < 13) return alert('Enter a valid card number (13–19 digits).');

    const expiry = document.getElementById('cExpiry').value.trim();
    const cvv = document.getElementById('cCvv').value.trim();
    const pin = document.getElementById('cVaultPin').value;

    const encrypted = await VaultCrypto.encryptCardSecrets(
      { fullNumber: rawNumber, expiry, cvv },
      pin
    );

    VaultCrypto.setPin(pin);
    const existingId = document.getElementById('cId').value;
    const payload = {
      id: existingId || 'c_' + Date.now(),
      name: document.getElementById('cName').value,
      network: document.getElementById('cNetwork').value,
      holder_name: document.getElementById('cHolderName').value.trim(),
      last4: rawNumber.slice(-4),
      card_limit: parseFloat(document.getElementById('cLimit').value),
      bill_day: parseInt(document.getElementById('cBillDay').value),
      grace_days: parseInt(document.getElementById('cGraceDays').value),
      notes: document.getElementById('cNotes').value,
      vault_cipher: encrypted.vault_cipher,
      vault_iv: encrypted.vault_iv
    };

    if (existingId) {
      await CardAPI.updateCard(payload);
    } else {
      await CardAPI.addCard(payload);
    }

    e.target.reset();
    document.getElementById('cardModal').close();
    await syncFromDB();
    startFixedLockTimer();
  });

  document.getElementById('txForm').addEventListener('submit', async e => {
    e.preventDefault();
    const existingId = document.getElementById('tId').value;
    const payload = {
      id: existingId || 't_' + Date.now(),
      card_id: document.getElementById('tCardId').value,
      tx_date: document.getElementById('tDate').value,
      description: document.getElementById('tDesc').value,
      category: document.getElementById('tCat').value,
      subcategory: document.getElementById('tSubcat').value,
      amount: parseFloat(document.getElementById('tAmount').value)
    };

    if (existingId) {
      await CardAPI.updateTransaction(payload);
    } else {
      await CardAPI.addTransaction(payload);
    }

    e.target.reset();
    document.getElementById('txModal').close();
    await syncFromDB();
  });

  document.getElementById('filterCard').addEventListener('change', e => {
    const selectedId = e.target.value;
    if (selectedId !== 'ALL') {
      const sorted = state.cards
        .map(c => ({ ...c, sched: ScheduleEngine.getScheduleInfo(c.bill_day, c.grace_days) }))
        .sort((a, b) => a.sched.daysLeft - b.sched.daysLeft);
      const foundIdx = sorted.findIndex(c => c.id === selectedId);
      if (foundIdx !== -1) activeCardIndex = foundIdx;
    }
    render();
  });

  const vaultCardSelectEl = document.getElementById('vaultCardSelect');
  if (vaultCardSelectEl) {
    vaultCardSelectEl.addEventListener('change', e => {
      activeCardIndex = parseInt(e.target.value, 10) || 0;
      render();
    });
  }

  document.getElementById('filterStatus').addEventListener('change', render);

  document.getElementById('filterCategory').addEventListener('change', () => {
    document.getElementById('filterSubcategory').value = 'ALL';
    render();
  });

  document.getElementById('filterSubcategory').addEventListener('change', render);
  document.getElementById('searchBox').addEventListener('input', render);

  document.body.addEventListener('click', async e => {
    const pieSubTarget = e.target.closest('[data-pie-subcat]');
    if (pieSubTarget) {
      const clickedSub = pieSubTarget.dataset.pieSubcat;
      const filterSubEl = document.getElementById('filterSubcategory');
      if (clickedSub === 'General (No Sub)') {
        filterSubEl.value = 'ALL';
      } else {
        filterSubEl.value = filterSubEl.value === clickedSub ? 'ALL' : clickedSub;
      }
      render();
      return;
    }

    const pieTarget = e.target.closest('[data-pie-cat]');
    if (pieTarget) {
      const clickedCat = pieTarget.dataset.pieCat;
      const filterCatEl = document.getElementById('filterCategory');
      const filterSubEl = document.getElementById('filterSubcategory');
      filterCatEl.value = filterCatEl.value === clickedCat ? 'ALL' : clickedCat;
      filterSubEl.value = 'ALL';
      render();
      return;
    }

    const copyBtn = e.target.closest('[data-copy]');
    if (copyBtn) {
      await navigator.clipboard.writeText(copyBtn.dataset.copy);
      copyBtn.innerHTML = CHECK_ICON_SVG;
      copyBtn.classList.add('copied');
      setTimeout(() => {
        copyBtn.innerHTML = COPY_ICON_SVG;
        copyBtn.classList.remove('copied');
      }, 1200);
      return;
    }

    const dotBtn = e.target.closest('[data-card-idx]');
    if (dotBtn) {
      activeCardIndex = parseInt(dotBtn.dataset.cardIdx, 10) || 0;
      render();
      return;
    }

    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const { action, id } = btn.dataset;

    if (action === 'prev-card') {
      if (activeCardIndex > 0) activeCardIndex -= 1;
      render();
      return;
    } else if (action === 'next-card') {
      if (activeCardIndex < state.cards.length - 1) activeCardIndex += 1;
      render();
      return;
    } else if (action === 'review-bill') {
      openBillModal(id);
      return;
    } else if (action === 'edit-card') {
      const card = state.cards.find(c => c.id === id);
      if (card) openCardModal(card);
      return;
    } else if (action === 'delete-card') {
      if (!confirm('Delete this card and all its transactions from SQLite?')) return;
      await CardAPI.deleteCard(id);
    } else if (action === 'edit-tx') {
      const tx = state.transactions.find(t => t.id === id);
      if (tx) openTxModal(tx);
      return;
    } else if (action === 'toggle-tx') {
      await CardAPI.toggleTransaction(id);
    } else if (action === 'delete-tx') {
      await CardAPI.deleteTransaction(id);
    }
    await syncFromDB();
  });

  // Export full SQLite state (cards + AES-256 vault ciphertext + transactions + categories + subcategories) as JSON
  document.getElementById('btnExportBackup').addEventListener('click', () => {
    const backup = {
      app: 'CardCommand',
      version: 3,
      exported_at: new Date().toISOString(),
      categories: state.categories,
      subcategories: state.subcategories,
      cards: state.cards,
      transactions: state.transactions
    };
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const dateStamp = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = `cardcommand_backup_${dateStamp}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });

  // Trigger hidden file picker for JSON backup import
  const importInput = document.getElementById('importFileInput');
  document.getElementById('btnImportBackup').addEventListener('click', () => {
    importInput.value = '';
    importInput.click();
  });

  document.getElementById('btnSyncRemote')?.addEventListener('click', async () => {
  const btn = document.getElementById('btnSyncRemote');
  let cfg = CardAPI.getSyncConfig();

  if (!cfg.key) {
    const key = prompt('Enter your 32-character CARDCOMMAND_SYNC_KEY (saved locally on this device):');
    if (!key || !key.trim()) return;
    cfg = CardAPI.saveSyncConfig(cfg.url, key.trim());
  }

  btn.disabled = true;
  btn.textContent = '↻ Syncing...';
  try {
    const res = await CardAPI.syncFromExpenseManager();
    await syncFromDB();
    alert(`Sync complete: ${res.added} new added, ${res.skipped} unmatched card(s) skipped.`);
  } catch (err) {
    alert('Sync failed: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '↻ Sync';
  }
  });

  importInput.addEventListener('change', async e => {
    const file = e.target.files[0];
    if (!file) return;

    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (!Array.isArray(parsed.cards) || !Array.isArray(parsed.transactions)) {
        return alert('Invalid backup file: missing cards or transactions list.');
      }

      const ok = confirm(
        `Import ${parsed.cards.length} card(s) and ${parsed.transactions.length} transaction(s)?\n\nMatching IDs will be updated and new entries will be added.`
      );
      if (!ok) return;

      await CardAPI.importBackup({
        categories: parsed.categories || [],
        subcategories: parsed.subcategories || {},
        cards: parsed.cards,
        transactions: parsed.transactions
      });
      await syncFromDB();
      alert(`Imported ${parsed.cards.length} card(s) and ${parsed.transactions.length} transaction(s) successfully.`);
    } catch (err) {
      alert('Failed to import backup: ' + err.message);
    }
  });

  syncFromDB().then(checkReminders);
  setInterval(checkReminders, 3600000);
});