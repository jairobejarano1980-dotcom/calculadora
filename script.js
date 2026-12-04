(() => {
  'use strict';

  // ---------- Elements ----------
  const $ = (id) => document.getElementById(id);
  const exprEl = $('expr');
  const resultEl = $('result');
  const displayEl = $('display');
  const keysEl = $('keys');
  const historyEl = $('history');
  const historyListEl = $('historyList');
  const historyEmptyEl = $('historyEmpty');
  const historyToggle = $('historyToggle');
  const toastEl = $('toast');

  const OPS = ['+', '−', '×', '÷'];
  const MAX_LEN = 120;
  const HISTORY_KEY = 'calc.history';
  const THEME_KEY = 'calc.theme';
  const HISTORY_KEY_OPEN = 'calc.historyOpen';

  // ---------- State ----------
  // Internal expression uses: digits, ".", + − × ÷, ( ), %
  let expr = '';
  let justEvaluated = false;
  let lastResult = null;
  let history = load(HISTORY_KEY, []);

  // ---------- Storage (safe) ----------
  function load(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw == null ? fallback : JSON.parse(raw);
    } catch { return fallback; }
  }
  function save(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* ignore */ }
  }

  // ---------- Helpers ----------
  const last = () => expr.slice(-1);
  const isDigit = (c) => c >= '0' && c <= '9';
  const isOp = (c) => OPS.includes(c);
  const endsWithValue = () => isDigit(last()) || last() === ')' || last() === '%' || last() === '.';
  const openParens = () => (expr.match(/\(/g) || []).length - (expr.match(/\)/g) || []).length;
  const currentNumber = () => (expr.match(/[\d.]+$/) || [''])[0];

  function setExpr(value) {
    expr = value.slice(0, MAX_LEN);
    render();
  }

  // ---------- Input actions ----------
  function inputDigit(d) {
    if (justEvaluated) { expr = ''; justEvaluated = false; }
    if (last() === ')' || last() === '%') expr += '×';
    const num = currentNumber();
    if (num === '0') expr = expr.slice(0, -1); // avoid leading zeros
    setExpr(expr + d);
  }

  function inputDecimal() {
    if (justEvaluated) { expr = ''; justEvaluated = false; }
    if (currentNumber().includes('.')) return;
    if (last() === ')' || last() === '%') expr += '×';
    setExpr(expr + (isDigit(last()) ? '.' : '0.'));
  }

  function inputOp(op) {
    if (justEvaluated) justEvaluated = false;
    if (expr === '' || expr === '(') {
      if (op === '−') setExpr(expr + '−');
      return;
    }
    if (last() === '(') { if (op === '−') setExpr(expr + '−'); return; }
    if (last() === '.') expr = expr.slice(0, -1);
    if (isOp(last())) {
      // replace operator (keep "(-" style unary intact)
      const prev = expr.slice(-2, -1);
      if (prev === '(' || expr.length === 1) return;
      expr = expr.slice(0, -1);
    }
    setExpr(expr + op);
  }

  function inputParen() {
    if (justEvaluated) justEvaluated = false;
    if (openParens() > 0 && endsWithValue() && last() !== '.') {
      setExpr(expr + ')');
    } else {
      setExpr(expr + (endsWithValue() ? '×(' : '('));
    }
  }

  function inputPercent() {
    if (justEvaluated) justEvaluated = false;
    if (isDigit(last()) || last() === ')') setExpr(expr + '%');
  }

  function negate() {
    if (justEvaluated) justEvaluated = false;
    const num = currentNumber();
    if (!num) {
      if (expr === '' || isOp(last()) || last() === '(') setExpr(expr + '(−');
      return;
    }
    const start = expr.length - num.length;
    if (expr.slice(start - 2, start) === '(−') {
      setExpr(expr.slice(0, start - 2) + num);
    } else {
      setExpr(expr.slice(0, start) + '(−' + num);
    }
  }

  function backspace() {
    if (justEvaluated) { clearAll(); return; }
    setExpr(expr.slice(0, -1));
  }

  function clearAll() {
    expr = '';
    justEvaluated = false;
    render();
  }

  function equals() {
    if (!expr) return;
    const out = evaluate(expr);
    if (out.error) { showError(out.error); return; }
    const shown = expr + ')'.repeat(Math.max(0, openParens()));
    addHistory(shown, out.value);
    lastResult = out.value;
    expr = toInternal(out.value, true);
    justEvaluated = true;
    render(shown);
  }

  // ---------- Evaluator (no eval) ----------
  function tokenize(s) {
    const tokens = [];
    let i = 0;
    while (i < s.length) {
      const c = s[i];
      if (isDigit(c) || c === '.') {
        let j = i;
        while (j < s.length && (isDigit(s[j]) || s[j] === '.')) j++;
        const n = parseFloat(s.slice(i, j));
        if (Number.isNaN(n)) throw new Error('Expresión inválida');
        tokens.push({ t: 'num', v: n });
        i = j;
        continue;
      }
      if (isOp(c) || c === '(' || c === ')' || c === '%') { tokens.push({ t: c }); i++; continue; }
      if (c === 'e') { // scientific notation from big results, e.g. 1e+21
        const m = s.slice(i).match(/^e[+−-]?\d+/);
        if (m && tokens.length && tokens[tokens.length - 1].t === 'num') {
          tokens[tokens.length - 1].v *= Math.pow(10, parseInt(m[0].slice(1).replace('−', '-'), 10));
          i += m[0].length; continue;
        }
      }
      throw new Error('Expresión inválida');
    }
    return tokens;
  }

  // Recursive-descent parser:
  // expr := term (('+'|'−') term)*
  // term := unary (('×'|'÷') unary)*
  // unary := '−' unary | postfix
  // postfix := primary '%'*
  // primary := num | '(' expr ')'
  function parse(tokens) {
    let pos = 0;
    const peek = () => tokens[pos] && tokens[pos].t;
    const next = () => tokens[pos++];

    function parseExpr() {
      let v = parseTerm();
      while (peek() === '+' || peek() === '−') {
        const op = next().t;
        const r = parseTerm();
        v = op === '+' ? v + r : v - r;
      }
      return v;
    }
    function parseTerm() {
      let v = parseUnary();
      while (peek() === '×' || peek() === '÷') {
        const op = next().t;
        const r = parseUnary();
        if (op === '÷') {
          if (r === 0) throw new Error('No se puede dividir entre 0');
          v = v / r;
        } else v = v * r;
      }
      return v;
    }
    function parseUnary() {
      if (peek() === '−') { next(); return -parseUnary(); }
      if (peek() === '+') { next(); return parseUnary(); }
      return parsePostfix();
    }
    function parsePostfix() {
      let v = parsePrimary();
      while (peek() === '%') { next(); v = v / 100; }
      return v;
    }
    function parsePrimary() {
      const tk = next();
      if (!tk) throw new Error('Expresión incompleta');
      if (tk.t === 'num') return tk.v;
      if (tk.t === '(') {
        const v = parseExpr();
        if (peek() === ')') next();
        return v;
      }
      throw new Error('Expresión inválida');
    }

    const v = parseExpr();
    if (pos < tokens.length) throw new Error('Expresión inválida');
    return v;
  }

  function evaluate(s) {
    try {
      let clean = s;
      while (clean && (isOp(clean.slice(-1)) || clean.slice(-1) === '(' || clean.slice(-1) === '.')) {
        clean = clean.slice(0, -1);
      }
      if (!clean) return { error: 'Expresión incompleta' };
      clean += ')'.repeat(Math.max(0, (clean.match(/\(/g) || []).length - (clean.match(/\)/g) || []).length));
      const v = parse(tokenize(clean));
      if (!Number.isFinite(v)) return { error: 'Resultado fuera de rango' };
      return { value: roundSmart(v) };
    } catch (e) {
      return { error: e.message || 'Error' };
    }
  }

  const roundSmart = (v) => (v === 0 ? 0 : parseFloat(v.toPrecision(12)));

  // standalone: value starts the expression, so a plain leading "−" is enough
  function toInternal(v, standalone = false) {
    const s = String(v).replace('-', '−');
    return v < 0 && !standalone ? '(' + s : s;
  }

  // ---------- Formatting (es: 1.234.567,89) ----------
  function formatNumberStr(numStr) {
    if (/e/i.test(numStr)) {
      const [m, e] = numStr.split(/e/i);
      return formatNumberStr(m) + ' × 10^' + e.replace('+', '').replace('-', '−');
    }
    const [int, dec] = numStr.split('.');
    const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    return dec !== undefined ? grouped + ',' + dec : grouped;
  }

  function formatExpr(s) {
    return s
      .replace(/\d+(?:\.\d*)?(?:e[+-]?\d+)?|\.\d+/gi, (m) => formatNumberStr(m))
      .replace(/([+−×÷])/g, ' $1 ')
      .replace(/\(\s−\s/g, '(−')
      .replace(/^\s−\s/, '−')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function formatValue(v) {
    const s = String(v);
    return (v < 0 ? '−' : '') + formatNumberStr(s.replace('-', ''));
  }

  // ---------- Render ----------
  function render(evaluatedExpr) {
    resultEl.classList.remove('is-error', 'is-preview');
    highlightOp();

    if (justEvaluated && evaluatedExpr !== undefined) {
      exprEl.textContent = formatExpr(evaluatedExpr) + ' =';
      resultEl.textContent = formatValue(lastResult);
      fit();
      return;
    }
    if (justEvaluated) return;

    if (!expr) {
      exprEl.textContent = '';
      resultEl.textContent = '0';
      fit();
      return;
    }

    exprEl.textContent = formatExpr(expr);
    exprEl.scrollLeft = exprEl.scrollWidth;

    const hasOperation = /[+×÷%(]|.−/.test(expr);
    const out = hasOperation ? evaluate(expr) : null;
    if (out && !out.error) {
      resultEl.textContent = formatValue(out.value);
      resultEl.classList.add('is-preview');
    } else if (!hasOperation) {
      resultEl.textContent = formatExpr(expr);
    } else {
      resultEl.textContent = resultEl.textContent || '0';
      resultEl.classList.add('is-preview');
    }
    fit();
  }

  function highlightOp() {
    keysEl.querySelectorAll('.key--op').forEach((k) => {
      k.classList.toggle('is-active', !justEvaluated && last() === k.dataset.op && expr.length > 1);
    });
  }

  function fit() {
    const max = window.innerWidth <= 380 ? 40 : 48;
    let size = max;
    resultEl.style.fontSize = size + 'px';
    const width = displayEl.clientWidth - 36;
    while (resultEl.scrollWidth > width && size > 18) {
      size -= 2;
      resultEl.style.fontSize = size + 'px';
    }
  }

  function showError(msg) {
    exprEl.textContent = formatExpr(expr);
    resultEl.textContent = msg;
    resultEl.classList.remove('is-preview');
    resultEl.classList.add('is-error');
    resultEl.style.fontSize = '';
  }

  // ---------- History ----------
  function addHistory(e, v) {
    history.unshift({ e, v });
    history = history.slice(0, 50);
    save(HISTORY_KEY, history);
    renderHistory();
  }

  function renderHistory() {
    historyListEl.innerHTML = '';
    history.forEach((item) => {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.title = 'Usar este resultado';
      const ex = document.createElement('span');
      ex.className = 'h-expr';
      ex.textContent = formatExpr(item.e) + ' =';
      const rs = document.createElement('span');
      rs.className = 'h-res';
      rs.textContent = formatValue(item.v);
      btn.append(ex, rs);
      btn.addEventListener('click', () => {
        if (justEvaluated || !expr || isOp(last()) || last() === '(') {
          if (justEvaluated) expr = '';
          justEvaluated = false;
          setExpr(expr + toInternal(item.v, expr === ''));
        }
      });
      li.append(btn);
      historyListEl.append(li);
    });
    historyEmptyEl.hidden = history.length > 0;
  }

  function setHistoryOpen(open) {
    historyEl.hidden = !open;
    historyToggle.setAttribute('aria-expanded', String(open));
    save(HISTORY_KEY_OPEN, open);
    fit();
  }

  // ---------- Theme ----------
  function applyTheme(theme) {
    if (theme) document.documentElement.dataset.theme = theme;
    else delete document.documentElement.dataset.theme;
  }

  function toggleTheme() {
    const current = document.documentElement.dataset.theme
      || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    const nextTheme = current === 'dark' ? 'light' : 'dark';
    applyTheme(nextTheme);
    save(THEME_KEY, nextTheme);
  }

  // ---------- Copy ----------
  let toastTimer;
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('is-visible'), 1600);
  }

  async function copyResult() {
    const text = resultEl.textContent;
    if (resultEl.classList.contains('is-error')) return;
    try {
      await navigator.clipboard.writeText(text);
      toast('Resultado copiado: ' + text);
    } catch {
      toast('No se pudo copiar');
    }
  }

  // ---------- Events ----------
  keysEl.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    if (btn.dataset.digit) return inputDigit(btn.dataset.digit);
    if (btn.dataset.op) return inputOp(btn.dataset.op);
    ({
      clear: clearAll,
      paren: inputParen,
      percent: inputPercent,
      negate,
      decimal: inputDecimal,
      equals,
    })[btn.dataset.action]?.();
  });

  $('backspace').addEventListener('click', (e) => { e.stopPropagation(); backspace(); });
  displayEl.addEventListener('click', copyResult);
  $('themeToggle').addEventListener('click', toggleTheme);
  historyToggle.addEventListener('click', () => setHistoryOpen(historyEl.hidden));
  $('historyClear').addEventListener('click', () => {
    history = [];
    save(HISTORY_KEY, history);
    renderHistory();
  });

  const keyMap = {
    '+': () => inputOp('+'),
    '-': () => inputOp('−'),
    '*': () => inputOp('×'),
    'x': () => inputOp('×'),
    '/': () => inputOp('÷'),
    '%': inputPercent,
    '.': inputDecimal,
    ',': inputDecimal,
    '(': () => { if (justEvaluated) justEvaluated = false; setExpr(expr + (endsWithValue() ? '×(' : '(')); },
    ')': () => { if (openParens() > 0 && endsWithValue()) setExpr(expr + ')'); },
    'Enter': equals,
    '=': equals,
    'Backspace': backspace,
    'Delete': clearAll,
    'Escape': clearAll,
    'h': () => setHistoryOpen(historyEl.hidden),
    'H': () => setHistoryOpen(historyEl.hidden),
  };

  const keySelector = {
    '+': '[data-op="+"]', '-': '[data-op="−"]', '*': '[data-op="×"]', 'x': '[data-op="×"]',
    '/': '[data-op="÷"]', '%': '[data-action="percent"]', '.': '[data-action="decimal"]',
    ',': '[data-action="decimal"]', 'Enter': '[data-action="equals"]', '=': '[data-action="equals"]',
    'Escape': '[data-action="clear"]', 'Delete': '[data-action="clear"]',
    '(': '[data-action="paren"]', ')': '[data-action="paren"]',
  };

  function flash(selector) {
    const el = keysEl.querySelector(selector);
    if (!el) return;
    el.classList.add('is-pressed');
    setTimeout(() => el.classList.remove('is-pressed'), 110);
  }

  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) {
      if ((e.ctrlKey || e.metaKey) && e.key === 'c' && !window.getSelection().toString()) copyResult();
      return;
    }
    if (isDigit(e.key)) {
      e.preventDefault();
      inputDigit(e.key);
      flash(`[data-digit="${e.key}"]`);
      return;
    }
    const fn = keyMap[e.key];
    if (fn) {
      e.preventDefault();
      fn();
      if (keySelector[e.key]) flash(keySelector[e.key]);
    }
  });

  window.addEventListener('resize', fit);

  // ---------- Init ----------
  applyTheme(load(THEME_KEY, null));
  renderHistory();
  setHistoryOpen(load(HISTORY_KEY_OPEN, false));
  render();
})();
