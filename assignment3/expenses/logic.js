/*
 * logic.js: pure functions for the couple expenses app (no DOM, no Vue).
 *
 * Model of one expense (all money fields are in the expense's own currency;
 * `rate` is BZD per 1 unit of that currency, captured when it was entered):
 *
 *   { id, date: 'YYYY-MM-DD', description, amount, currency, rate,
 *     paid:   { trinity, neo, joint },          // who paid how much (sums to amount)
 *     forMode: 'both' | 'trinity' | 'neo' | 'custom',
 *     shares: { trinity, neo } }                // only used when forMode === 'custom'
 *
 * Balance rule (generalises the spreadsheet's table in the assignment appendix):
 *   the joint card counts as half Trinity, half Neo;
 *   effect = (what Trinity put in) - (what Trinity consumed)
 *   > 0  means Neo owes Trinity more, < 0 means Trinity owes Neo more.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ExpenseLogic = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------- currencies ----------
  // Rudimentary stand-in for the skeleton's currencyConvert(from, to, amount).
  // Replace with the skeleton's version if you prefer; the signature is the same.
  const CURRENCIES = { BZD: 1, USD: 2, MXN: 0.111, GTQ: 0.26 }; // value of 1 unit in BZD

  function currencyConvert(from, to, amount) {
    if (!(from in CURRENCIES) || !(to in CURRENCIES)) throw new Error('Unsupported currency');
    return (amount * CURRENCIES[from]) / CURRENCIES[to];
  }

  // ---------- numbers ----------
  function round2(x) {
    const r = Math.sign(x) * Math.round((Math.abs(x) + 1e-9) * 100) / 100;
    return r === 0 ? 0 : r; // avoid -0
  }

  function fmt(n) {
    return round2(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  // "45", "45.50", "1,200", "450 mxn", "450mxn"
  function parseAmount(text) {
    const s = String(text == null ? '' : text).trim();
    const m = /^([0-9][0-9,]*(?:\.[0-9]+)?|\.[0-9]+)\s*([A-Za-z]{3})?$/.exec(s);
    if (!m) return { ok: false, value: NaN, currency: null };
    const value = parseFloat(m[1].replace(/,/g, ''));
    return { ok: isFinite(value) && value > 0, value, currency: m[2] ? m[2].toUpperCase() : null };
  }

  // blank -> null, invalid -> NaN, otherwise a number >= 0
  function parseOptionalMoney(text) {
    const s = String(text == null ? '' : text).trim();
    if (s === '') return null;
    const v = Number(s.replace(/,/g, ''));
    return isFinite(v) && v >= 0 ? v : NaN;
  }

  // ---------- dates (ISO strings 'YYYY-MM-DD', local time) ----------
  const pad = (n) => String(n).padStart(2, '0');
  const toIso = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const fromIso = (iso) => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); };
  const todayIso = (now) => toIso(now || new Date());
  function addDays(iso, n) { const d = fromIso(iso); d.setDate(d.getDate() + n); return toIso(d); }
  function validYmd(y, m, d) {
    const dt = new Date(y, m - 1, d);
    return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
  }
  const ymd = (y, m, d) => y + '-' + pad(m) + '-' + pad(d);
  const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

  // No year given: use this year, or last year if that would be in the future
  // (entries are almost always retroactive, never in the future).
  function resolveDayMonth(day, mon, today) {
    const ty = Number(today.slice(0, 4));
    if (!validYmd(ty, mon, day)) return null;
    const iso = ymd(ty, mon, day);
    if (iso <= today) return iso;
    return validYmd(ty - 1, mon, day) ? ymd(ty - 1, mon, day) : null;
  }

  // Accepts: "", "0", "t", "today", "y", "yesterday", "-3" (3 days ago),
  // "2026-09-03", "3/9" (day/month), "3/9/26", "3 sep", "sep 3", "3 sep 2025".
  function parseDateInput(text, today) {
    const s = String(text == null ? '' : text).trim().toLowerCase();
    if (s === '' || s === '0' || s === 't' || s === 'today') return today;
    if (s === 'y' || s === 'yesterday') return addDays(today, -1);
    let m;
    if ((m = /^-(\d{1,4})$/.exec(s))) return addDays(today, -Number(m[1]));
    if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s))) {
      return validYmd(+m[1], +m[2], +m[3]) ? ymd(+m[1], +m[2], +m[3]) : null;
    }
    if ((m = /^(\d{1,2})[\/.](\d{1,2})(?:[\/.](\d{2}|\d{4}))?$/.exec(s))) {
      const day = +m[1], mon = +m[2];
      if (m[3]) {
        const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
        return validYmd(y, mon, day) ? ymd(y, mon, day) : null;
      }
      return resolveDayMonth(day, mon, today);
    }
    let day, name, year;
    if ((m = /^(\d{1,2})\s*([a-z]{3,9})(?:\s+(\d{4}))?$/.exec(s))) { day = +m[1]; name = m[2]; year = m[3]; }
    else if ((m = /^([a-z]{3,9})\s*(\d{1,2})(?:\s+(\d{4}))?$/.exec(s))) { name = m[1]; day = +m[2]; year = m[3]; }
    if (name) {
      const mon = MONTHS.findIndex((x) => name.startsWith(x)) + 1;
      if (!mon) return null;
      if (year) return validYmd(+year, mon, day) ? ymd(+year, mon, day) : null;
      return resolveDayMonth(day, mon, today);
    }
    return null;
  }

  function describeDate(iso, today) {
    const label = fromIso(iso).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
    const diff = Math.round((fromIso(today) - fromIso(iso)) / 86400000);
    const rel = diff === 0 ? 'today' : diff === 1 ? 'yesterday' : diff > 1 ? diff + ' days ago' : 'in ' + (-diff) + ' days';
    return { label, rel, diff };
  }

  // ---------- balance math ----------
  function shareOf(e) {
    const t = e.amount;
    if (e.forMode === 'both') return { trinity: t / 2, neo: t / 2 };
    if (e.forMode === 'trinity') return { trinity: t, neo: 0 };
    if (e.forMode === 'neo') return { trinity: 0, neo: t };
    return { trinity: e.shares.trinity, neo: e.shares.neo };
  }

  // Positive: Neo owes Trinity more. Negative: Trinity owes Neo more. In BZD.
  function effect(e) {
    const s = shareOf(e);
    const trinityIn = e.paid.trinity + e.paid.joint / 2;
    return round2((trinityIn - s.trinity) * e.rate);
  }

  function balance(list) {
    return round2(list.reduce((sum, e) => sum + effect(e), 0));
  }

  const bzdTotal = (e) => round2(e.amount * e.rate);

  function balancePhrase(b) {
    if (Math.abs(b) < 0.005) return { who: 'All settled up', amount: '', text: 'All settled up' };
    const who = b > 0 ? 'Neo owes Trinity' : 'Trinity owes Neo';
    return { who, amount: 'BZD ' + fmt(Math.abs(b)), text: who + ' BZD ' + fmt(Math.abs(b)) };
  }

  function effectShort(v) {
    if (Math.abs(v) < 0.005) return 'No change';
    return v > 0 ? 'Neo owes Trinity ' + fmt(v) : 'Trinity owes Neo ' + fmt(-v);
  }

  function effectChange(v) {
    if (Math.abs(v) < 0.005) return 'No change to the balance (still saved for your records)';
    return 'Neo owes Trinity BZD ' + fmt(Math.abs(v)) + (v > 0 ? ' more' : ' less');
  }

  function paidSummary(e) {
    const parts = [];
    if (e.paid.trinity > 0.004) parts.push(['Trinity', e.paid.trinity]);
    if (e.paid.neo > 0.004) parts.push(['Neo', e.paid.neo]);
    if (e.paid.joint > 0.004) parts.push(['Joint card', e.paid.joint]);
    if (parts.length === 1) return parts[0][0];
    return parts.map(([n, v]) => n + ' ' + fmt(v)).join(' + ');
  }

  function forSummary(e) {
    if (e.forMode === 'both') return 'Both of us';
    if (e.forMode === 'trinity') return 'Trinity only';
    if (e.forMode === 'neo') return 'Neo only';
    return 'Trinity ' + fmt(e.shares.trinity) + ' / Neo ' + fmt(e.shares.neo);
  }

  function sentence(e) {
    const names = { trinity: 'Trinity', neo: 'Neo', joint: 'The joint card' };
    const payers = ['trinity', 'neo', 'joint'].filter((k) => e.paid[k] > 0.004);
    const bzdNote = e.currency !== 'BZD' ? ' (BZD ' + fmt(bzdTotal(e)) + ' total)' : '';
    let lead;
    if (payers.length === 1) {
      lead = names[payers[0]] + ' paid ' + e.currency + ' ' + fmt(e.amount) + (e.currency !== 'BZD' ? ' (BZD ' + fmt(bzdTotal(e)) + ')' : '');
    } else {
      const parts = payers.map((k) => names[k] + ' paid ' + e.currency + ' ' + fmt(e.paid[k]));
      lead = (parts.length === 2 ? parts.join(' and ') : parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1]) + bzdNote;
    }
    if (e.forMode === 'both') return lead + ' for both of us.';
    if (e.forMode === 'trinity') return lead + ' for Trinity only.';
    if (e.forMode === 'neo') return lead + ' for Neo only.';
    return lead + '. Trinity’s share is ' + fmt(e.shares.trinity) + ' and Neo’s is ' + fmt(e.shares.neo) + '.';
  }

  // ---------- draft (what's typed in the form) -> validated expense ----------
  // Fill a single blank with whatever is left, when that is unambiguous.
  function fillRemainder(vals, order, total, autoFillOrder) {
    const entered = order.reduce((s, k) => s + (vals[k] || 0), 0);
    const left = total - entered;
    const blanks = order.filter((k) => vals[k] === null);
    const out = {};
    order.forEach((k) => { out[k] = vals[k] === null ? 0 : vals[k]; });
    if (left > 0.004) {
      const candidates = autoFillOrder.filter((k) => vals[k] === null);
      if (candidates.length === 1 || (autoFillOrder.length === 0 && blanks.length === 1)) {
        out[candidates.length ? candidates[0] : blanks[0]] = left;
      }
    }
    const finalSum = order.reduce((s, k) => s + out[k], 0);
    return { values: out, left: round2(total - finalSum), enteredLeft: round2(left) };
  }

  /*
   * draft = { amountText, currency, rate, payer, paidTrinity, paidNeo, paidJoint,
   *           forMode, shareTrinity, shareNeo, description, dateText }
   * returns { expense | null, errors: [...], needs: ['amount'|'payer'|'for'], paidLeft, shareLeft, currency, date }
   */
  function buildExpense(draft, today) {
    const errors = [];
    const needs = [];
    let paidLeft = null;
    let shareLeft = null;

    // amount + currency
    const a = parseAmount(draft.amountText);
    let currency = draft.currency || 'BZD';
    if (a.currency) {
      if (CURRENCIES[a.currency]) currency = a.currency;
      else errors.push('Currency ' + a.currency + ' isn’t supported (use ' + Object.keys(CURRENCIES).join(', ') + ').');
    }
    if (!String(draft.amountText || '').trim()) needs.push('amount');
    else if (!a.ok) errors.push('The amount must be a number above 0.');
    const total = a.ok ? a.value : 0;

    let rate = 1;
    if (currency !== 'BZD') {
      rate = parseFloat(draft.rate);
      if (!(rate > 0)) errors.push('Enter an exchange rate (BZD per 1 ' + currency + ').');
    }

    // date
    const date = parseDateInput(draft.dateText, today);
    if (!date) errors.push('I couldn’t read that date. Try -3, yesterday, 12 Sep or 12/9.');

    // who paid
    const paid = { trinity: 0, neo: 0, joint: 0 };
    if (!draft.payer) needs.push('payer');
    else if (draft.payer === 'several') {
      const vals = {
        trinity: parseOptionalMoney(draft.paidTrinity),
        neo: parseOptionalMoney(draft.paidNeo),
        joint: parseOptionalMoney(draft.paidJoint),
      };
      if (Object.values(vals).some((v) => Number.isNaN(v))) errors.push('Payment amounts must be numbers.');
      else if (a.ok) {
        const r = fillRemainder(vals, ['trinity', 'neo', 'joint'], total, ['trinity', 'neo']);
        // if both persons were entered and only the joint card is blank, let it take the rest
        let res = r;
        if (r.left > 0.004 && vals.joint === null && vals.trinity !== null && vals.neo !== null) {
          res = fillRemainder(vals, ['trinity', 'neo', 'joint'], total, ['joint']);
        }
        paidLeft = res.left;
        Object.assign(paid, res.values);
        if (Math.abs(res.left) > 0.004) {
          errors.push(res.left > 0
            ? currency + ' ' + fmt(res.left) + ' of the payment isn’t assigned to anyone yet.'
            : 'The payments add up to ' + currency + ' ' + fmt(-res.left) + ' more than the amount.');
        }
      }
    } else if (a.ok) paid[draft.payer] = total;

    // who it was for
    const shares = { trinity: 0, neo: 0 };
    if (!draft.forMode) needs.push('for');
    else if (draft.forMode === 'custom') {
      const vals = { trinity: parseOptionalMoney(draft.shareTrinity), neo: parseOptionalMoney(draft.shareNeo) };
      if (Object.values(vals).some((v) => Number.isNaN(v))) errors.push('Shares must be numbers.');
      else if (a.ok) {
        const res = fillRemainder(vals, ['trinity', 'neo'], total, []);
        shareLeft = res.left;
        Object.assign(shares, res.values);
        if (Math.abs(res.left) > 0.004) {
          errors.push(res.left > 0
            ? currency + ' ' + fmt(res.left) + ' of the amount isn’t assigned to anyone’s share yet.'
            : 'The shares add up to ' + currency + ' ' + fmt(-res.left) + ' more than the amount.');
        }
      }
    }

    const ok = !errors.length && !needs.length;
    const expense = ok ? {
      date,
      description: String(draft.description || '').trim(),
      amount: round2(total),
      currency,
      rate,
      paid: { trinity: round2(paid.trinity), neo: round2(paid.neo), joint: round2(paid.joint) },
      forMode: draft.forMode,
      shares: { trinity: round2(shares.trinity), neo: round2(shares.neo) },
    } : null;

    return { expense, errors, needs, paidLeft, shareLeft, currency, date };
  }

  return {
    CURRENCIES, currencyConvert, round2, fmt,
    parseAmount, parseOptionalMoney,
    toIso, fromIso, todayIso, addDays, parseDateInput, describeDate,
    effect, balance, bzdTotal, shareOf,
    balancePhrase, effectShort, effectChange, paidSummary, forSummary, sentence,
    buildExpense,
  };
}));
