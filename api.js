const STORAGE_KEY = 'cardcommand_state_v1';
const SYNC_CONFIG_KEY = 'cardcommand_sync_config_v1';

const DEFAULT_CATEGORIES = {
  Shopping: ['Online / E-Commerce', 'Apparel & Electronics', 'Home & Lifestyle'],
  'Dining & Groceries': ['Groceries & Supermarkets', 'Restaurants & Cafes', 'Food Delivery'],
  'Utilities & Bills': ['Electricity & Gas', 'Mobile & Broadband', 'Insurance & Tax'],
  'Travel & Fuel': ['Fuel / Petrol', 'Flights & Trains', 'Hotels & Cabs'],
  'EMI / Subscription': ['No-Cost EMI', 'Digital Subscriptions', 'Memberships'],
  Other: ['General']
};

function createDefaultState() {
  return {
    cards: [],
    transactions: [],
    categories: Object.keys(DEFAULT_CATEGORIES),
    subcategories: structuredClone(DEFAULT_CATEGORIES)
  };
}

function readState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      const seed = createDefaultState();
      localStorage.setItem(STORAGE_KEY, JSON.stringify(seed));
      return seed;
    }
    const parsed = JSON.parse(raw);
    return {
      cards: Array.isArray(parsed.cards) ? parsed.cards : [],
      transactions: Array.isArray(parsed.transactions) ? parsed.transactions : [],
      categories: Array.isArray(parsed.categories) && parsed.categories.length
        ? parsed.categories
        : Object.keys(DEFAULT_CATEGORIES),
      subcategories: parsed.subcategories && typeof parsed.subcategories === 'object'
        ? parsed.subcategories
        : structuredClone(DEFAULT_CATEGORIES)
    };
  } catch {
    return createDefaultState();
  }
}

function writeState(state) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function ensureCategoryAndSub(state, categoryName, subName = '') {
  const cleanCat = String(categoryName || 'Other').trim() || 'Other';
  const cleanSub = String(subName || '').trim();
  if (!state.categories.includes(cleanCat)) {
    state.categories.push(cleanCat);
  }
  if (!state.subcategories[cleanCat]) {
    state.subcategories[cleanCat] = [];
  }
  if (cleanSub && !state.subcategories[cleanCat].includes(cleanSub)) {
    state.subcategories[cleanCat].push(cleanSub);
  }
  return { cleanCat, cleanSub };
}

const CardAPI = {
  async fetchState() {
    const state = readState();
    const cards = [...state.cards].sort((a, b) => (a.bill_day || 0) - (b.bill_day || 0));
    const transactions = [...state.transactions]
      .sort((a, b) => (b.tx_date || '').localeCompare(a.tx_date || ''))
      .map(t => ({
        ...t,
        paid: Boolean(t.paid),
        subcategory: t.subcategory || ''
      }));

    return {
      cards,
      transactions,
      categories: state.categories,
      subcategories: state.subcategories
    };
  },

  getSyncConfig() {
    try {
      const raw = localStorage.getItem(SYNC_CONFIG_KEY);
      if (raw) return JSON.parse(raw);
    } catch {
      // ignore parse errors
    }
    return {
      url: 'https://expense-manager-one-green.vercel.app',
      key: ''
    };
  },

  saveSyncConfig(url, key) {
    const clean = {
      url: String(url || '').trim().replace(/\/+$/, ''),
      key: String(key || '').trim()
    };
    localStorage.setItem(SYNC_CONFIG_KEY, JSON.stringify(clean));
    return clean;
  },

  async syncFromExpenseManager(since = '') {
    const cfg = this.getSyncConfig();
    if (!cfg.url || !cfg.key) {
      throw new Error('Sync URL or key not configured.');
    }

    const endpoint = new URL('/api/sync/card-transactions', cfg.url);
    if (since) endpoint.searchParams.set('since', since);

    const res = await fetch(endpoint.toString(), {
      method: 'GET',
      headers: { 'x-sync-key': cfg.key }
    });

    if (!res.ok) {
      throw new Error(`Remote API returned HTTP ${res.status}`);
    }

    const remote = await res.json();
    const remoteTxs = Array.isArray(remote.transactions) ? remote.transactions : [];
    const state = readState();
    const existingIds = new Set(state.transactions.map(t => t.id));

    let added = 0;
    let skipped = 0;

    for (const tx of remoteTxs) {
      if (existingIds.has(tx.id)) continue;

      const accName = String(tx.account_name || '').trim().toLowerCase();
      const matchedCard =
        state.cards.find(c => (c.name || '').trim().toLowerCase() === accName) ||
        state.cards.find(c => {
          const cName = (c.name || '').trim().toLowerCase();
          return accName && cName && (accName.includes(cName) || cName.includes(accName));
        });

      if (!matchedCard) {
        skipped += 1;
        continue;
      }

      const { cleanCat } = ensureCategoryAndSub(state, tx.category, '');
      state.transactions.unshift({
        id: tx.id,
        card_id: matchedCard.id,
        tx_date: tx.tx_date,
        description: tx.description || cleanCat,
        category: cleanCat,
        subcategory: '',
        amount: Number(tx.amount) || 0,
        paid: false
      });
      existingIds.add(tx.id);
      added += 1;
    }

    writeState(state);
    return { ok: true, added, skipped, total: remoteTxs.length };
  },

  async addCard(card) {
    const state = readState();
    state.cards.push({ ...card });
    writeState(state);
    return { ok: true };
  },

  async updateCard(card) {
    const state = readState();
    const idx = state.cards.findIndex(c => c.id === card.id);
    if (idx !== -1) state.cards[idx] = { ...card };
    writeState(state);
    return { ok: true };
  },

  async rekeyCards(items) {
    const state = readState();
    const map = new Map((items || []).map(i => [i.id, i]));
    state.cards = state.cards.map(c => {
      const updated = map.get(c.id);
      return updated
        ? { ...c, vault_cipher: updated.vault_cipher, vault_iv: updated.vault_iv }
        : c;
    });
    writeState(state);
    return { ok: true };
  },

  async deleteCard(id) {
    const state = readState();
    state.cards = state.cards.filter(c => c.id !== id);
    state.transactions = state.transactions.filter(t => t.card_id !== id);
    writeState(state);
    return { ok: true };
  },

  async settleCard(card_id, start_date = null, end_date = null) {
    const state = readState();
    state.transactions = state.transactions.map(t => {
      if (t.card_id !== card_id || t.paid) return t;
      if (start_date && end_date) {
        return t.tx_date >= start_date && t.tx_date <= end_date ? { ...t, paid: true } : t;
      }
      if (end_date) {
        return t.tx_date <= end_date ? { ...t, paid: true } : t;
      }
      return { ...t, paid: true };
    });
    writeState(state);
    return { ok: true };
  },

  async addTransaction(tx) {
    const state = readState();
    const { cleanCat, cleanSub } = ensureCategoryAndSub(state, tx.category, tx.subcategory);
    state.transactions.unshift({
      id: tx.id,
      card_id: tx.card_id,
      tx_date: tx.tx_date,
      description: tx.description,
      category: cleanCat,
      subcategory: cleanSub,
      amount: Number(tx.amount) || 0,
      paid: false
    });
    writeState(state);
    return { ok: true };
  },

  async updateTransaction(tx) {
    const state = readState();
    const { cleanCat, cleanSub } = ensureCategoryAndSub(state, tx.category, tx.subcategory);
    const idx = state.transactions.findIndex(t => t.id === tx.id);
    if (idx !== -1) {
      state.transactions[idx] = {
        ...state.transactions[idx],
        card_id: tx.card_id,
        tx_date: tx.tx_date,
        description: tx.description,
        category: cleanCat,
        subcategory: cleanSub,
        amount: Number(tx.amount) || 0
      };
    }
    writeState(state);
    return { ok: true };
  },

  async toggleTransaction(id) {
    const state = readState();
    const idx = state.transactions.findIndex(t => t.id === id);
    if (idx !== -1) {
      state.transactions[idx].paid = !state.transactions[idx].paid;
    }
    writeState(state);
    return { ok: true };
  },

  async deleteTransaction(id) {
    const state = readState();
    state.transactions = state.transactions.filter(t => t.id !== id);
    writeState(state);
    return { ok: true };
  },

  async addCategory(name) {
    const clean = String(name || '').trim();
    if (!clean) throw new Error('Category name required');
    const state = readState();
    ensureCategoryAndSub(state, clean);
    writeState(state);
    return { ok: true, name: clean };
  },

  async renameCategory(old_name, new_name) {
    const oldClean = String(old_name || '').trim();
    const newClean = String(new_name || '').trim();
    if (!oldClean || !newClean) throw new Error('Both old and new names required');
    if (oldClean === newClean) return { ok: true };

    const state = readState();
    state.categories = state.categories.map(c => (c === oldClean ? newClean : c));
    if (!state.categories.includes(newClean)) state.categories.push(newClean);

    const oldSubs = state.subcategories[oldClean] || [];
    const existingNewSubs = state.subcategories[newClean] || [];
    state.subcategories[newClean] = Array.from(new Set([...existingNewSubs, ...oldSubs]));
    delete state.subcategories[oldClean];

    state.transactions = state.transactions.map(t =>
      t.category === oldClean ? { ...t, category: newClean } : t
    );

    writeState(state);
    return { ok: true };
  },

  async deleteCategory(name, fallback = 'Other') {
    const clean = String(name || '').trim();
    const fb = String(fallback || 'Other').trim() || 'Other';
    if (!clean) return { ok: true };

    const state = readState();
    const inUse = state.transactions.some(t => t.category === clean);
    if (inUse) {
      ensureCategoryAndSub(state, fb);
      state.transactions = state.transactions.map(t =>
        t.category === clean ? { ...t, category: fb, subcategory: '' } : t
      );
    }
    state.categories = state.categories.filter(c => c !== clean);
    delete state.subcategories[clean];
    writeState(state);
    return { ok: true };
  },

  async addSubcategory(category_name, name) {
    const cleanCat = String(category_name || '').trim();
    const cleanSub = String(name || '').trim();
    if (!cleanCat || !cleanSub) throw new Error('Category and sub-category required');

    const state = readState();
    ensureCategoryAndSub(state, cleanCat, cleanSub);
    writeState(state);
    return { ok: true, name: cleanSub };
  },

  async renameSubcategory(category_name, old_name, new_name) {
    const cleanCat = String(category_name || '').trim();
    const oldSub = String(old_name || '').trim();
    const newSub = String(new_name || '').trim();
    if (!cleanCat || !oldSub || !newSub) throw new Error('All fields required');
    if (oldSub === newSub) return { ok: true };

    const state = readState();
    const list = state.subcategories[cleanCat] || [];
    state.subcategories[cleanCat] = Array.from(
      new Set(list.map(s => (s === oldSub ? newSub : s)))
    );
    state.transactions = state.transactions.map(t =>
      t.category === cleanCat && t.subcategory === oldSub
        ? { ...t, subcategory: newSub }
        : t
    );
    writeState(state);
    return { ok: true };
  },

  async deleteSubcategory(category_name, name) {
    const cleanCat = String(category_name || '').trim();
    const cleanSub = String(name || '').trim();
    if (!cleanCat || !cleanSub) return { ok: true };

    const state = readState();
    if (state.subcategories[cleanCat]) {
      state.subcategories[cleanCat] = state.subcategories[cleanCat].filter(s => s !== cleanSub);
    }
    state.transactions = state.transactions.map(t =>
      t.category === cleanCat && t.subcategory === cleanSub
        ? { ...t, subcategory: '' }
        : t
    );
    writeState(state);
    return { ok: true };
  },

  async importBackup(payload) {
    const state = readState();
    const cards = Array.isArray(payload.cards) ? payload.cards : [];
    const txs = Array.isArray(payload.transactions) ? payload.transactions : [];
    const cats = Array.isArray(payload.categories) ? payload.categories : [];
    const subcats = payload.subcategories && typeof payload.subcategories === 'object'
      ? payload.subcategories
      : {};

    cats.forEach(c => ensureCategoryAndSub(state, c));
    Object.entries(subcats).forEach(([catName, subList]) => {
      (subList || []).forEach(sub => ensureCategoryAndSub(state, catName, sub));
    });

    const cardMap = new Map(state.cards.map(c => [c.id, c]));
    cards.forEach(c => cardMap.set(c.id, { ...c }));
    state.cards = Array.from(cardMap.values());

    const txMap = new Map(state.transactions.map(t => [t.id, t]));
    txs.forEach(t => {
      const { cleanCat, cleanSub } = ensureCategoryAndSub(state, t.category, t.subcategory);
      txMap.set(t.id, {
        ...t,
        category: cleanCat,
        subcategory: cleanSub,
        amount: Number(t.amount) || 0,
        paid: Boolean(t.paid)
      });
    });
    state.transactions = Array.from(txMap.values());

    writeState(state);
    return { ok: true, cards: cards.length, transactions: txs.length };
  }
};