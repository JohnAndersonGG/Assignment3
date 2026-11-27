(function () {
  'use strict';
  const L = window.ExpenseLogic;
  const { createApp, reactive, ref, computed, watch, nextTick, onMounted } = Vue;

  // ---------------------------------------------------------------
  // Storage adapter. This is the ONLY place that knows where data lives.
  // Default: localStorage. To use the skeleton's GitHub save/load, replace
  // the bodies of load() and save() (both may return promises).
  // ---------------------------------------------------------------
  const Store = {
    key: 'couple-expenses-v1',
    async load() {
      const raw = localStorage.getItem(this.key);
      return raw ? JSON.parse(raw) : null;
    },
    async save(list) {
      localStorage.setItem(this.key, JSON.stringify(list));
    },
  };

  let uidCounter = 0;
  const uid = () => 'e' + Date.now().toString(36) + (uidCounter++).toString(36);

  function seedData() {
    const t = L.todayIso();
    const mk = (daysAgo, description, amount, paid, forMode, extra) => Object.assign({
      id: uid(), date: L.addDays(t, -daysAgo), description, amount, currency: 'BZD', rate: 1,
      paid: Object.assign({ trinity: 0, neo: 0, joint: 0 }, paid), forMode, shares: { trinity: 0, neo: 0 },
    }, extra || {});
    return [
      mk(1, 'Groceries', 86.4, { trinity: 86.4 }, 'both'),
      mk(2, 'Dinner', 120, { neo: 120 }, 'both'),
      mk(3, 'Electricity bill', 192, { joint: 192 }, 'both'),
      mk(4, 'New boots', 200, { joint: 200 }, 'neo'),
      mk(6, 'Cleaner', 100, { neo: 100 }, 'both'),
      mk(9, 'Taxi in Chetumal', 450, { trinity: 450 }, 'both', { currency: 'MXN', rate: 0.111 }),
      mk(10, 'Groceries', 64.75, { neo: 64.75 }, 'both'),
      mk(12, 'Concert tickets', 260, { trinity: 160, neo: 100 }, 'both'),
      mk(15, 'Trinity leggings', 94, { trinity: 94 }, 'trinity'),
      mk(17, 'Cleaner', 100, { neo: 100 }, 'both'),
      mk(20, 'Rent', 3553, { trinity: 3553 }, 'both'),
      mk(21, 'Pharmacy', 50, { trinity: 50 }, 'neo'),
      mk(23, 'Groceries', 91.2, { trinity: 91.2 }, 'both'),
      mk(51, 'Rent', 3553, { trinity: 3553 }, 'both'),
    ];
  }

  function blankDraft(dateText) {
    return {
      amountText: '', currency: 'BZD', rate: '1',
      payer: '', paidTrinity: '', paidNeo: '', paidJoint: '',
      forMode: '', shareTrinity: '', shareNeo: '',
      description: '', dateText: dateText || '',
    };
  }

  const num = (n) => (n > 0.004 ? String(L.round2(n)) : '');
  const HISTORY_LIMIT = 15;

  createApp({
    setup() {
      const today = ref(L.todayIso());
      const expenses = ref([]);
      const loaded = ref(false);
      const saveState = ref('');
      const editingId = ref(null);
      const draft = reactive(blankDraft());
      const status = ref('');
      const undoStack = ref([]);
      const showAll = ref(false);
      let suppressRate = false;

      // ---------- derived state ----------
      const built = computed(() => L.buildExpense(draft, today.value));
      const balance = computed(() => L.balance(expenses.value));
      const balanceView = computed(() => L.balancePhrase(balance.value));
      const balanceClass = computed(() => (Math.abs(balance.value) < 0.005 ? 'even' : 'owing'));

      const baseBalance = computed(() =>
        L.balance(expenses.value.filter((e) => e.id !== editingId.value)));

      const preview = computed(() => {
        const e = built.value.expense;
        if (!e) return null;
        const eff = L.effect(e);
        return {
          sentence: L.sentence(e),
          change: L.effectChange(eff),
          newBalance: L.balancePhrase(L.round2(baseBalance.value + eff)).text,
        };
      });

      const foreignTotal = computed(() => {
        if (draft.currency === 'BZD') return null;
        const a = L.parseAmount(draft.amountText);
        const r = parseFloat(draft.rate);
        return a.ok && r > 0 ? a.value * r : null;
      });

      const needsText = computed(() => {
        const labels = { amount: 'the amount', payer: 'who paid', for: 'who it was for' };
        const n = built.value.needs.map((k) => labels[k]);
        return n.length ? 'Still needed: ' + n.join(', ') + '.' : '';
      });

      const dateView = computed(() => {
        const iso = L.parseDateInput(draft.dateText, today.value);
        if (!iso) return null;
        const d = L.describeDate(iso, today.value);
        return { iso, label: d.label, rel: d.rel, backdated: d.diff !== 0, future: d.diff < 0 };
      });

      const descriptions = computed(() => {
        const seen = new Set();
        expenses.value.forEach((e) => e.description && seen.add(e.description));
        return [...seen].sort();
      });

      const sorted = computed(() => [...expenses.value].sort((a, b) =>
        a.date === b.date ? (a.id < b.id ? 1 : -1) : (a.date < b.date ? 1 : -1)));

      const visible = computed(() => (showAll.value ? sorted.value : sorted.value.slice(0, HISTORY_LIMIT)));
      const hiddenCount = computed(() => Math.max(0, sorted.value.length - HISTORY_LIMIT));

      function dayLabel(iso) {
        const d = L.describeDate(iso, today.value);
        if (d.diff === 0) return 'Today';
        if (d.diff === 1) return 'Yesterday';
        const sameYear = L.fromIso(iso).getFullYear() === L.fromIso(today.value).getFullYear();
        return L.fromIso(iso).toLocaleDateString('en-GB', Object.assign({ weekday: 'short', day: 'numeric', month: 'short' }, sameYear ? {} : { year: 'numeric' }));
      }

      const groups = computed(() => {
        const out = [];
        const byDate = {};
        visible.value.forEach((e) => {
          if (!byDate[e.date]) { byDate[e.date] = { key: e.date, label: dayLabel(e.date), items: [] }; out.push(byDate[e.date]); }
          byDate[e.date].items.push(e);
        });
        return out;
      });

      // ---------- helpers for the template ----------
      function rowView(e) {
        const eff = L.effect(e);
        const forText = { both: 'for both', trinity: 'for Trinity', neo: 'for Neo', custom: 'custom split' }[e.forMode];
        let sub = L.paidSummary(e) + ' paid · ' + forText;
        if (e.currency !== 'BZD') sub += ' · BZD ' + L.fmt(L.bzdTotal(e));
        const names = { trinity: 'Trinity', neo: 'Neo' };
        const fallback = e.forMode === 'both' ? 'Shared expense' : e.forMode === 'custom' ? 'Split expense' : 'Expense for ' + names[e.forMode];
        return {
          title: e.description || fallback,
          sub,
          amount: e.currency + ' ' + L.fmt(e.amount),
          effect: Math.abs(eff) < 0.005 ? 'No change' : 'Neo owes ' + L.fmt(Math.abs(eff)) + (eff > 0 ? ' more' : ' less'),
          none: Math.abs(eff) < 0.005,
        };
      }

      const $ = (sel) => document.querySelector(sel);
      const focusEl = (sel) => nextTick(() => { const el = $(sel); if (el) el.focus(); });
      function focusRadioGroup(id) {
        nextTick(() => {
          const el = $('#' + id + ' input:checked') || $('#' + id + ' input');
          if (el) el.focus();
        });
      }

      // ---------- persistence ----------
      async function persist() {
        try {
          saveState.value = 'Saving…';
          await Store.save(JSON.parse(JSON.stringify(expenses.value)));
          saveState.value = 'All changes saved';
        } catch (err) {
          saveState.value = 'Couldn’t save: ' + err.message;
        }
      }

      function snapshot() {
        undoStack.value.push(JSON.stringify(expenses.value));
        if (undoStack.value.length > 30) undoStack.value.shift();
      }

      function undo() {
        if (!undoStack.value.length) return;
        expenses.value = JSON.parse(undoStack.value.pop());
        status.value = 'Undone.';
        persist();
      }

      // ---------- form behaviour ----------
      watch(() => draft.currency, (c) => {
        if (suppressRate) return;
        draft.rate = c === 'BZD' ? '1' : String(L.currencyConvert(c, 'BZD', 1));
      }, { flush: 'sync' });

      // A person paying is nearly always for both of us: preselect it (Enter accepts).
      watch(() => draft.payer, (p) => {
        if ((p === 'trinity' || p === 'neo' || p === 'several') && !draft.forMode) draft.forMode = 'both';
      });

      function onAmountInput() {
        const p = L.parseAmount(draft.amountText);
        if (p.currency && L.CURRENCIES[p.currency]) draft.currency = p.currency;
      }

      const PAYER_KEYS = { t: 'trinity', n: 'neo', j: 'joint', s: 'several' };
      const FOR_KEYS = { b: 'both', t: 'trinity', n: 'neo', c: 'custom' };

      function onPayerKey(e) {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        const v = PAYER_KEYS[e.key.toLowerCase()];
        if (!v) return;
        e.preventDefault();
        draft.payer = v;
        if (v === 'several') focusEl('#paid-trinity');
        else focusRadioGroup('for-group');
      }

      function onForKey(e) {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        const v = FOR_KEYS[e.key.toLowerCase()];
        if (!v) return;
        e.preventDefault();
        draft.forMode = v;
        if (v === 'custom') focusEl('#share-trinity');
        else focusEl('#description');
      }

      function stepDate(delta) {
        const cur = dateView.value ? dateView.value.iso : today.value;
        const next = L.addDays(cur, delta);
        draft.dateText = next === today.value ? '' : next;
      }

      function resetDate() { draft.dateText = ''; focusEl('#amount'); }

      function resetDraft(keepDate) {
        Object.assign(draft, blankDraft(keepDate ? draft.dateText : ''));
        editingId.value = null;
      }

      function loadDraft(e) {
        suppressRate = true;
        const persons = ['trinity', 'neo', 'joint'].filter((k) => e.paid[k] > 0.004);
        Object.assign(draft, {
          amountText: String(e.amount), currency: e.currency, rate: String(e.rate),
          payer: persons.length === 1 ? persons[0] : 'several',
          paidTrinity: num(e.paid.trinity), paidNeo: num(e.paid.neo), paidJoint: num(e.paid.joint),
          forMode: e.forMode,
          shareTrinity: e.forMode === 'custom' ? String(e.shares.trinity) : '',
          shareNeo: e.forMode === 'custom' ? String(e.shares.neo) : '',
          description: e.description, dateText: e.date === today.value ? '' : e.date,
        });
        suppressRate = false;
      }

      function startEdit(e) {
        editingId.value = e.id;
        loadDraft(e);
        status.value = '';
        nextTick(() => {
          const form = $('#entry');
          if (form && form.scrollIntoView) form.scrollIntoView({ block: 'nearest' });
          focusEl('#amount');
        });
      }

      function cancelEdit() {
        resetDraft(false);
        status.value = '';
        focusEl('#amount');
      }

      function settleUp() {
        const b = balance.value;
        if (Math.abs(b) < 0.005) return;
        resetDraft(false);
        draft.amountText = String(Math.abs(b));
        draft.payer = b > 0 ? 'neo' : 'trinity';
        draft.forMode = b > 0 ? 'trinity' : 'neo';
        draft.description = 'Settle up (payment)';
        status.value = 'Check the amount, then press Enter to record the payment.';
        focusEl('#amount');
      }

      function focusProblem() {
        const need = built.value.needs[0];
        if (need === 'payer') focusRadioGroup('payer-group');
        else if (need === 'for') focusRadioGroup('for-group');
        else if (!dateView.value) focusEl('#date');
        else if (draft.payer === 'several' && built.value.paidLeft) focusEl('#paid-trinity');
        else if (draft.forMode === 'custom' && built.value.shareLeft) focusEl('#share-trinity');
        else focusEl('#amount');
      }

      function submit() {
        const b = built.value;
        if (!b.expense) { focusProblem(); return; }
        snapshot();
        const exp = Object.assign({}, b.expense);
        if (editingId.value) {
          exp.id = editingId.value;
          expenses.value = expenses.value.map((x) => (x.id === exp.id ? exp : x));
          status.value = 'Saved.';
        } else {
          exp.id = uid();
          expenses.value = expenses.value.concat([exp]);
          status.value = 'Added.';
        }
        const stickyDate = b.date !== today.value ? b.date : '';
        resetDraft(false);
        draft.dateText = stickyDate; // stays visible in amber so batch entry of old expenses is quick
        persist();
        focusEl('#amount');
      }

      function removeCurrent() {
        if (!editingId.value) return;
        snapshot();
        expenses.value = expenses.value.filter((x) => x.id !== editingId.value);
        status.value = 'Deleted.';
        resetDraft(false);
        persist();
        focusEl('#amount');
      }

      function onFormEnter(e) {
        const t = e.target;
        if (t.tagName === 'BUTTON' || t.tagName === 'TEXTAREA' || e.isComposing) return;
        e.preventDefault();
        submit();
      }

      function onFormEsc() {
        if (editingId.value) cancelEdit();
        else { resetDraft(true); status.value = ''; focusEl('#amount'); }
      }

      // ---------- global shortcuts ----------
      function onGlobalKey(e) {
        const t = e.target;
        const typing = t && t.matches && t.matches('input:not([type=radio]):not([type=checkbox]), textarea, select');
        if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && !typing) {
          e.preventDefault();
          undo();
        }
      }

      onMounted(async () => {
        document.addEventListener('keydown', onGlobalKey);
        try {
          const data = await Store.load();
          expenses.value = data || seedData();
          if (!data) await persist();
        } catch (err) {
          expenses.value = seedData();
          saveState.value = 'Couldn’t load saved data: ' + err.message;
        }
        loaded.value = true;
        saveState.value = saveState.value || 'All changes saved';
        focusEl('#amount');
      });

      return {
        L, draft, built, balanceView, balanceClass, preview, needsText, dateView, foreignTotal,
        descriptions, groups, hiddenCount, showAll, rowView,
        editingId, status, saveState, undoStack, loaded,
        onAmountInput, onPayerKey, onForKey, onFormEnter, onFormEsc,
        stepDate, resetDate, submit, cancelEdit, removeCurrent, startEdit, settleUp, undo,
      };
    },
  }).mount('#app');
}());
