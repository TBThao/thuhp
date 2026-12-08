(() => {
  'use strict';

  const BANKS = {
    '970436': { name: 'Vietcombank', short: 'VCB' },
    '970422': { name: 'MBBank', short: 'MB' },
    '970416': { name: 'ACB', short: 'ACB' },
    '970432': { name: 'VPBank', short: 'VPB' },
    '970418': { name: 'BIDV', short: 'BIDV' },
    '970415': { name: 'VietinBank', short: 'CTG' },
    '970407': { name: 'Techcombank', short: 'TCB' },
    '970423': { name: 'TPBank', short: 'TPB' },
    '970403': { name: 'Sacombank', short: 'STB' },
    '970448': { name: 'OCB', short: 'OCB' },
    '970426': { name: 'MSB', short: 'MSB' },
    '970441': { name: 'VIB', short: 'VIB' },
    '970437': { name: 'HDBank', short: 'HDB' },
    '970443': { name: 'SHB', short: 'SHB' },
    '970405': { name: 'Agribank', short: 'VBA' },
    '970452': { name: 'KienlongBank', short: 'KLB' },
    '970454': { name: 'BVBank', short: 'BVB' },
    '970449': { name: 'LPBank', short: 'LPB' },
    '970424': { name: 'Shinhan Bank', short: 'SHBVN' }
  };

  const rawConfig = JSON.parse(document.getElementById('app-config').textContent);

  const STATE = {
    sheetId: rawConfig.sheetId || '',
    appsScriptUrl: (rawConfig.appsScriptUrl || '').trim(),
    settings: { ...rawConfig.settings },
    currentPeriod: getCurrentVietnamMonth(),
    months: [],
    students: [],
    activeStudentId: null,
    selectedCount: 0,
    payAdvanceMode: false,
    justConfirmedMonths: [],
    isLoading: true,
    pollTimer: null,
    pollInFlight: false
  };

  const RECENT_STORAGE_KEY = 'thuhp_recent_queries_v2';
  const THEME_STORAGE_KEY = 'thuhp_theme';

  // --- Utility functions ---

  function esc(s) {
    return String(s ?? '').replace(/[&<>"]/g, c => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]
    ));
  }

  function norm(s) {
    return String(s ?? '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'D')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();
  }

  function asciiUpper(s) {
    return norm(s)
      .toUpperCase()
      .replace(/[^A-Z0-9 ]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function formatMoney(n) {
    return Number(n || 0).toLocaleString('vi-VN') + ' ₫';
  }

  function parseVndAmount(val) {
    if (typeof val === 'number') {
      return Number.isFinite(val) ? Math.round(val) : 0;
    }
    let s = String(val ?? '').trim();
    if (!s) return 0;
    s = s.replace(/[.,]\d{1,2}$/, '');
    const digits = s.replace(/[^0-9]/g, '');
    return digits ? Number(digits) : 0;
  }

  function resolveBankBin(raw) {
    const val = String(raw || '').trim();
    if (!val) return STATE.settings.bin || '970436';
    const digitsMatch = val.match(/\b(9704\d{2})\b/);
    if (digitsMatch) return digitsMatch[1];
    const normalized = norm(val).replace(/[^a-z0-9]/g, '');
    for (const [bin, info] of Object.entries(BANKS)) {
      const nName = norm(info.name).replace(/[^a-z0-9]/g, '');
      const nShort = norm(info.short).replace(/[^a-z0-9]/g, '');
      if (normalized === nName || normalized === nShort || nName.includes(normalized)) {
        return bin;
      }
    }
    return val;
  }

  function getBankDisplayName(bin) {
    return BANKS[bin] ? BANKS[bin].name : bin;
  }

  function getCurrentVietnamMonth() {
    try {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Ho_Chi_Minh',
        year: 'numeric',
        month: '2-digit'
      }).formatToParts(new Date());
      const mm = Number(parts.find(p => p.type === 'month')?.value || (new Date().getMonth() + 1));
      const yyyy = Number(parts.find(p => p.type === 'year')?.value || new Date().getFullYear());
      return buildMonthMeta(mm, yyyy);
    } catch (_) {
      const d = new Date();
      return buildMonthMeta(d.getMonth() + 1, d.getFullYear());
    }
  }

  function buildMonthMeta(mm, yyyy, rawHeader) {
    const mStr = String(mm).padStart(2, '0');
    const yStr = String(yyyy);
    return {
      mm,
      yyyy,
      key: `${yStr}-${mStr}`,
      shortLabel: `T${mStr}/${yStr}`,
      label: `Tháng ${mStr}/${yStr}`,
      token: `T${mStr}${yStr.slice(-2)}`,
      rawHeader: rawHeader || `T${mStr}/${yStr}`
    };
  }

  function shiftMonth(mm, yyyy, deltaMonths) {
    const total = yyyy * 12 + (mm - 1) + deltaMonths;
    const ny = Math.floor(total / 12);
    const nm = (total % 12) + 1;
    return buildMonthMeta(nm, ny);
  }

  /**
   * Recognizes flexible month header formats:
   * "T11/2026", "11/2026", "Tháng 11/2026", "T11-2026", "2026-11", "T1/2027"
   */
  function parseMonthHeader(headerText) {
    const raw = String(headerText ?? '').trim();
    if (!raw) return null;
    const n = norm(raw);

    // Format: T11/2026, Thang 11/2026, 11/2026, T11-2026
    let m = n.match(/^(?:t|thang\s*)?(0?[1-9]|1[0-2])\s*[\/\-_.]\s*(20\d{2})$/);
    if (m) {
      return buildMonthMeta(Number(m[1]), Number(m[2]), raw);
    }

    // Format: 2026-11, 2026/11
    m = n.match(/^(20\d{2})\s*[\/\-_.]\s*(0?[1-9]|1[0-2])$/);
    if (m) {
      return buildMonthMeta(Number(m[2]), Number(m[1]), raw);
    }

    // Format: T11/26, 11/26
    m = n.match(/^(?:t|thang\s*)?(0?[1-9]|1[0-2])\s*[\/\-]\s*(\d{2})$/);
    if (m) {
      return buildMonthMeta(Number(m[1]), 2000 + Number(m[2]), raw);
    }

    return null;
  }

  /**
   * Evaluates a month cell value:
   * - Empty "" -> Unpaid (defaultCost), or exempt if defaultCost <= 0
   * - "x", "true", "1", "co", "✓...", "paid...", "da dong..." -> Paid
   * - "-", "0", "nghi", "mien", "off" -> Exempt (no tuition owed)
   * - Positive number >= 1000 (e.g. "350000", "200.000") -> Unpaid custom/remaining amount
   */
  function parseMonthCell(rawVal, defaultCost) {
    const raw = String(rawVal ?? '').trim();
    if (!raw) {
      if (defaultCost <= 0) {
        return { status: 'exempt', due: 0, raw };
      }
      return { status: 'unpaid', due: defaultCost, isPartial: false, isCustom: false, raw };
    }

    const v = norm(raw);

    // Paid markers
    if (
      v === 'x' ||
      v === 'true' ||
      v === '1' ||
      v === 'co' ||
      v === 'ok' ||
      v === 'paid' ||
      v === 'da dong' ||
      raw.startsWith('✓') ||
      raw.startsWith('✔') ||
      raw.startsWith('✅') ||
      v.startsWith('x ') ||
      v.startsWith('x(') ||
      v.startsWith('da dong') ||
      v.startsWith('paid')
    ) {
      return { status: 'paid', due: 0, raw };
    }

    // Exempt / off markers
    if (
      v === '-' ||
      v === '--' ||
      v === '0' ||
      v === 'nghi' ||
      v === 'off' ||
      v === 'mien' ||
      v === 'khong' ||
      v === 'khong hoc' ||
      v.startsWith('nghi ') ||
      v.startsWith('mien ')
    ) {
      return { status: 'exempt', due: 0, raw };
    }

    // Numeric custom amount or remaining partial balance
    const numericAmount = parseVndAmount(raw);
    if (numericAmount >= 1000) {
      return {
        status: 'unpaid',
        due: numericAmount,
        isCustom: true,
        isPartial: defaultCost > 0 && numericAmount < defaultCost,
        raw
      };
    }

    return {
      status: 'unpaid',
      due: defaultCost,
      isPartial: false,
      isCustom: false,
      raw
    };
  }

  /**
   * RFC-4180 compliant CSV parser (handles commas inside quoted fields and CRLF)
   */
  function parseCSV(text) {
    const rows = [];
    let row = [];
    let field = '';
    let inQuotes = false;

    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inQuotes) {
        if (ch === '"') {
          if (text[i + 1] === '"') {
            field += '"';
            i++;
          } else {
            inQuotes = false;
          }
        } else {
          field += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(field);
        field = '';
      } else if (ch === '\r') {
        if (text[i + 1] === '\n') i++;
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
      } else if (ch === '\n') {
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }
    if (field.length > 0 || row.length > 0) {
      row.push(field);
      rows.push(row);
    }
    return rows;
  }

  // --- VietQR EMVCo CRC16 Generator ---

  function crc16(str) {
    let crc = 0xFFFF;
    for (let i = 0; i < str.length; i++) {
      crc ^= str.charCodeAt(i) << 8;
      for (let j = 0; j < 8; j++) {
        crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xFFFF : (crc << 1) & 0xFFFF;
      }
    }
    return crc.toString(16).toUpperCase().padStart(4, '0');
  }

  function tlv(id, val) {
    const s = String(val);
    return id + String(s.length).padStart(2, '0') + s;
  }

  function buildVietQRPayload(bin, acct, amount, memo) {
    const cleanAcct = String(acct).replace(/\s+/g, '');
    const cleanBin = String(bin).replace(/\s+/g, '');
    const cleanMemo = asciiUpper(memo).slice(0, 50);
    const amt = Math.round(Number(amount) || 0);

    const merchantInfo =
      tlv('00', 'A000000727') +
      tlv('01', tlv('00', cleanBin) + tlv('01', cleanAcct)) +
      tlv('02', 'QRIBFTTA');

    const payload =
      tlv('00', '01') +
      tlv('01', amt > 0 ? '12' : '11') +
      tlv('38', merchantInfo) +
      tlv('53', '704') +
      (amt > 0 ? tlv('54', String(amt)) : '') +
      tlv('58', 'VN') +
      (cleanMemo ? tlv('62', tlv('08', cleanMemo)) : '') +
      '6304';

    return payload + crc16(payload);
  }

  function buildTransferMemo(student, selectedMonths) {
    const code = asciiUpper(student.id);
    let monthPart = '';
    if (selectedMonths.length > 0 && selectedMonths.length <= 3) {
      monthPart = selectedMonths.map(m => m.token).join(' ');
    } else if (selectedMonths.length > 3) {
      const first = selectedMonths[0].token;
      const last = selectedMonths[selectedMonths.length - 1].token;
      monthPart = `${first} ${last}`;
    }
    const cleanName = asciiUpper(student.name);
    const combined = [code, monthPart, cleanName].filter(Boolean).join(' ');
    return combined.slice(0, 48).trim();
  }

  // --- Data Parsing (Supports both New Multi-Month & Existing Legacy Sheet) ---

  function makeStudentCode(index1Based) {
    const prefix = asciiUpper(STATE.settings.note || 'HP').split(' ')[0] || 'HP';
    const shortPrefix = prefix.length <= 4 ? prefix : 'HP';
    return shortPrefix + String(index1Based).padStart(2, '0');
  }

  function parseStudentRows(rows) {
    if (!rows || rows.length < 2) {
      return { months: [], students: [] };
    }

    const headers = rows[0].map(h => String(h || '').trim());
    const normHeaders = headers.map(h => norm(h));

    // Detect month columns
    const monthCols = [];
    headers.forEach((h, idx) => {
      const parsed = parseMonthHeader(h);
      if (parsed) {
        monthCols.push({ colIndex: idx, ...parsed });
      }
    });

    const curKey = STATE.currentPeriod.key;

    // CASE 1: Upgraded Multi-Month Sheet
    if (monthCols.length > 0) {
      monthCols.sort((a, b) => a.key.localeCompare(b.key));

      const idIdx = normHeaders.findIndex(h => h === 'id' || h === 'ma' || h === 'ma hs' || h === 'mahs');
      const nameIdx = normHeaders.findIndex(h => h === 'name' || h === 'ho ten' || h === 'ten' || h === 'hoc sinh');
      const clsIdx = normHeaders.findIndex(h => h === 'class' || h === 'lop');
      const costIdx = normHeaders.findIndex(h => h === 'cost' || h === 'hoc phi' || h === 'amount' || h === 'so tien' || h === 'tien');

      const resolvedNameIdx = nameIdx !== -1 ? nameIdx : (idIdx === 0 ? 1 : 0);
      const resolvedClsIdx = clsIdx !== -1 ? clsIdx : resolvedNameIdx + 1;
      const resolvedCostIdx = costIdx !== -1 ? costIdx : resolvedClsIdx + 1;

      const students = [];
      let seq = 0;

      for (let r = 1; r < rows.length; r++) {
        const cols = rows[r];
        const name = String(cols[resolvedNameIdx] ?? '').trim();
        if (!name) continue;
        seq++;

        let id = idIdx !== -1 ? asciiUpper(cols[idIdx]).replace(/\s+/g, '') : '';
        if (!id) id = makeStudentCode(seq);

        const cls = String(cols[resolvedClsIdx] ?? '').trim();
        const defaultCost = parseVndAmount(cols[resolvedCostIdx]) || parseVndAmount(STATE.settings.amount) || 0;

        const monthRecords = monthCols.map(mc => {
          const cellInfo = parseMonthCell(cols[mc.colIndex], defaultCost);
          return {
            key: mc.key,
            mm: mc.mm,
            yyyy: mc.yyyy,
            label: mc.label,
            shortLabel: mc.shortLabel,
            token: mc.token,
            status: cellInfo.status,
            due: cellInfo.due,
            isPartial: !!cellInfo.isPartial,
            isCustom: !!cellInfo.isCustom,
            isOverdue: mc.key < curKey,
            isCurrent: mc.key === curKey,
            isFuture: mc.key > curKey
          };
        });

        students.push(enrichStudent({ id, name, cls, cost: defaultCost, monthRecords }));
      }

      return { months: monthCols, students };
    }

    // CASE 2: Legacy 4/5-column Sheet (name, class, cost, paid, [extraArrears like -1])
    const students = [];
    let seq = 0;

    for (let r = 1; r < rows.length; r++) {
      const cols = rows[r];
      const name = String(cols[0] ?? '').trim();
      if (!name) continue;
      seq++;

      const id = makeStudentCode(seq);
      const cls = String(cols[1] ?? '').trim();
      const defaultCost = parseVndAmount(cols[2]) || parseVndAmount(STATE.settings.amount) || 0;
      const paidVal = norm(cols[3] ?? '');
      const currentPaid = paidVal === 'x' || paidVal === 'true' || paidVal === '1' || paidVal === 'co';

      // Check column E (index 4) for negative debt count like "-1", "-2"
      let extraDebtMonths = 0;
      const rawDebt = String(cols[4] ?? '').trim();
      if (/^-\d+$/.test(rawDebt)) {
        extraDebtMonths = Math.min(Math.abs(parseInt(rawDebt, 10)), 24);
      } else if (/^\d+$/.test(rawDebt) && Number(rawDebt) > 0 && Number(rawDebt) <= 24) {
        extraDebtMonths = Number(rawDebt);
      }

      const monthRecords = [];
      for (let back = extraDebtMonths; back >= 1; back--) {
        const pm = shiftMonth(STATE.currentPeriod.mm, STATE.currentPeriod.yyyy, -back);
        monthRecords.push({
          ...pm,
          status: 'unpaid',
          due: defaultCost,
          isPartial: false,
          isCustom: false,
          isOverdue: true,
          isCurrent: false,
          isFuture: false
        });
      }

      const cur = STATE.currentPeriod;
      monthRecords.push({
        ...cur,
        status: currentPaid ? 'paid' : (defaultCost > 0 ? 'unpaid' : 'exempt'),
        due: currentPaid ? 0 : defaultCost,
        isPartial: false,
        isCustom: false,
        isOverdue: false,
        isCurrent: true,
        isFuture: false
      });

      students.push(enrichStudent({ id, name, cls, cost: defaultCost, monthRecords }));
    }

    return { months: [STATE.currentPeriod], students };
  }

  function enrichStudent(student) {
    const dueUnpaid = student.monthRecords.filter(m => m.status === 'unpaid' && !m.isFuture);
    const futureUnpaid = student.monthRecords.filter(m => m.status === 'unpaid' && m.isFuture);
    const paidMonths = student.monthRecords.filter(m => m.status === 'paid');
    const historyMonths = student.monthRecords.filter(m => m.status === 'paid' || m.status === 'exempt');
    const totalDueAmount = dueUnpaid.reduce((sum, m) => sum + m.due, 0);

    return {
      ...student,
      dueUnpaid,
      futureUnpaid,
      paidMonths,
      historyMonths,
      totalDueAmount,
      dueCount: dueUnpaid.length
    };
  }

  function applySettingsSheetRows(rows) {
    if (!rows || rows.length < 2) return;
    const h0 = norm(rows[0][0] ?? '');
    if (h0 !== 'setting_key' && h0 !== 'key' && h0 !== 'cai_dat') return;

    const map = {};
    for (let i = 1; i < rows.length; i++) {
      const k = norm(rows[i][0] ?? '').replace(/\s+/g, '_');
      const v = String(rows[i][1] ?? '').trim();
      if (k) map[k] = v;
    }

    if (map.bank || map.bank_bin || map.ngan_hang) {
      STATE.settings.bin = resolveBankBin(map.bank_bin || map.bank || map.ngan_hang);
    }
    if (map.account_number || map.acct || map.so_tai_khoan) {
      STATE.settings.acct = (map.account_number || map.acct || map.so_tai_khoan).replace(/\s+/g, '');
    }
    if (map.account_name || map.chu_tai_khoan) {
      STATE.settings.name = asciiUpper(map.account_name || map.chu_tai_khoan);
    }
    if (map.default_amount || map.hoc_phi_mac_dinh) {
      const amt = parseVndAmount(map.default_amount || map.hoc_phi_mac_dinh);
      if (amt >= 0) STATE.settings.amount = amt;
    }
    if (map.note_prefix || map.tien_to) {
      STATE.settings.note = asciiUpper(map.note_prefix || map.tien_to) || 'HP';
    }
    if (!STATE.appsScriptUrl && map.apps_script_url && map.apps_script_url.includes('/exec')) {
      STATE.appsScriptUrl = map.apps_script_url.split('?')[0].trim();
    }
  }

  // --- Network Fetching ---

  async function fetchSheetData() {
    if (STATE.appsScriptUrl) {
      try {
        const sep = STATE.appsScriptUrl.includes('?') ? '&' : '?';
        const resp = await fetch(`${STATE.appsScriptUrl}${sep}action=data&t=${Date.now()}`, {
          cache: 'no-store'
        });
        if (!resp.ok) throw new Error('Apps Script HTTP ' + resp.status);
        const json = await resp.json();
        if (json.settings) {
          STATE.settings = {
            ...STATE.settings,
            ...json.settings,
            bin: resolveBankBin(json.settings.bin)
          };
        }
        if (Array.isArray(json.rows)) {
          const parsed = parseStudentRows(json.rows);
          STATE.months = parsed.months;
          STATE.students = parsed.students;
          return;
        }
      } catch (_) {
        // Nếu URL Web App bị thay đổi hoặc chưa cấp quyền, tự động quay về đọc trực tiếp CSV từ Google Sheets
        STATE.appsScriptUrl = '';
      }
    }

    if (!STATE.sheetId) {
      throw new Error('Missing Google Sheet ID');
    }

    const csvUrl = `https://docs.google.com/spreadsheets/d/${STATE.sheetId}/export?format=csv&gid=0&t=${Date.now()}`;
    const settingsUrl = `https://docs.google.com/spreadsheets/d/${STATE.sheetId}/gviz/tq?tqx=out:csv&sheet=CaiDat&t=${Date.now()}`;

    const [csvResp, settingsResp] = await Promise.all([
      fetch(csvUrl, { cache: 'no-store' }),
      fetch(settingsUrl, { cache: 'no-store' }).catch(() => null)
    ]);

    if (!csvResp.ok) {
      throw new Error('Không thể tải Google Sheets (' + csvResp.status + ')');
    }

    if (settingsResp && settingsResp.ok) {
      const settingsText = await settingsResp.text();
      applySettingsSheetRows(parseCSV(settingsText));
    }

    const csvText = await csvResp.text();
    const rows = parseCSV(csvText);
    const parsed = parseStudentRows(rows);
    STATE.months = parsed.months;
    STATE.students = parsed.students;
  }

  // --- Recent Searches ---

  function getRecentQueries() {
    try {
      const arr = JSON.parse(localStorage.getItem(RECENT_STORAGE_KEY) || '[]');
      return Array.isArray(arr) ? arr.slice(0, 4) : [];
    } catch (_) {
      return [];
    }
  }

  function saveRecentStudent(student) {
    try {
      const prev = getRecentQueries().filter(item => norm(item.name) !== norm(student.name));
      prev.unshift({ id: student.id, name: student.name });
      localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(prev.slice(0, 4)));
      renderRecentBar();
    } catch (_) {}
  }

  // --- Theme Management ---

  function initTheme() {
    try {
      const saved = localStorage.getItem(THEME_STORAGE_KEY);
      if (saved === 'light' || saved === 'dark') {
        document.documentElement.setAttribute('data-theme', saved);
      }
    } catch (_) {}
  }

  function toggleTheme() {
    const root = document.documentElement;
    const currentAttr = root.getAttribute('data-theme');
    const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    const isCurrentlyDark = currentAttr ? currentAttr === 'dark' : prefersDark;
    const next = isCurrentlyDark ? 'light' : 'dark';
    root.setAttribute('data-theme', next);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch (_) {}
  }

  // --- UI Rendering ---

  function renderShell() {
    const app = document.getElementById('app');
    app.innerHTML = `
      <header class="app-header">
        <div>
          <h1 class="brand-title">Thu học phí</h1>
          <p class="brand-subtitle">Tra cứu công nợ các tháng & quét mã VietQR tự động xác nhận</p>
        </div>
        <div class="header-actions">
          <button type="button" class="icon-btn" id="btn-refresh" title="Làm mới dữ liệu" aria-label="Làm mới dữ liệu">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/></svg>
          </button>
          <button type="button" class="icon-btn" id="btn-theme" title="Đổi giao diện sáng/tối" aria-label="Đổi giao diện sáng/tối">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>
          </button>
        </div>
      </header>

      <section class="card" aria-label="Tìm kiếm học sinh">
        <div class="search-label">
          <label for="search-input">Họ tên hoặc Mã học sinh</label>
          <span class="period-tag">Kỳ ${esc(STATE.currentPeriod.shortLabel)}</span>
        </div>
        <div class="search-form">
          <div class="input-wrap">
            <span class="input-icon">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
            </span>
            <input
              id="search-input"
              class="search-input"
              type="text"
              placeholder="Ví dụ: Đoàn Gia Hy hoặc HP01"
              autocomplete="off"
              spellcheck="false"
            >
            <button type="button" class="clear-btn" id="btn-clear" aria-label="Xóa ô tìm kiếm">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
            </button>
          </div>
          <button type="button" class="btn btn-primary" id="btn-search">Kiểm tra</button>
        </div>
        <div id="recent-container"></div>
      </section>

      <main id="result-area" aria-live="polite"></main>
    `;

    const input = document.getElementById('search-input');
    const clearBtn = document.getElementById('btn-clear');

    const syncClearBtn = () => {
      clearBtn.classList.toggle('visible', input.value.trim().length > 0);
    };

    input.addEventListener('input', syncClearBtn);
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleSearch(input.value);
      }
    });

    clearBtn.addEventListener('click', () => {
      input.value = '';
      syncClearBtn();
      stopPaymentWatcher();
      STATE.activeStudentId = null;
      document.getElementById('result-area').innerHTML = '';
      input.focus();
    });

    document.getElementById('btn-search').addEventListener('click', () => {
      handleSearch(input.value);
    });

    document.getElementById('btn-refresh').addEventListener('click', () => {
      manualRefreshData();
    });

    document.getElementById('btn-theme').addEventListener('click', toggleTheme);

    renderRecentBar();
  }

  function renderRecentBar() {
    const box = document.getElementById('recent-container');
    if (!box) return;
    const recents = getRecentQueries();
    if (!recents.length) {
      box.innerHTML = '';
      return;
    }

    box.innerHTML = `
      <div class="recent-bar">
        <span class="recent-label">Gần đây:</span>
        ${recents.map((item, idx) => `
          <button type="button" class="recent-chip" data-recent-idx="${idx}">
            ${esc(item.name)}
          </button>
        `).join('')}
      </div>
    `;

    box.querySelectorAll('.recent-chip').forEach(btn => {
      btn.addEventListener('click', () => {
        const item = recents[Number(btn.dataset.recentIdx)];
        if (!item) return;
        const input = document.getElementById('search-input');
        input.value = item.name;
        document.getElementById('btn-clear').classList.add('visible');
        handleSearch(item.name);
      });
    });
  }

  function handleSearch(rawQuery) {
    stopPaymentWatcher();
    STATE.justConfirmedMonths = [];
    STATE.payAdvanceMode = false;

    const resultArea = document.getElementById('result-area');
    if (STATE.isLoading) return;

    const q = norm(rawQuery);
    if (!q) {
      STATE.activeStudentId = null;
      resultArea.innerHTML = '';
      return;
    }

    const qUpper = asciiUpper(rawQuery).replace(/\s+/g, '');

    // 1. Exact student code match (e.g. HP01 or HP1)
    let matches = STATE.students.filter(s => {
      const sCode = s.id.toUpperCase();
      if (sCode === qUpper) return true;
      const m1 = sCode.match(/^([A-Z]+)0*(\d+)$/);
      const m2 = qUpper.match(/^([A-Z]+)0*(\d+)$/);
      return !!(m1 && m2 && m1[1] === m2[1] && m1[2] === m2[2]);
    });

    // 2. Exact normalized full name match
    if (!matches.length) {
      matches = STATE.students.filter(s => norm(s.name) === q);
    }

    // 3. Partial name match
    if (!matches.length) {
      matches = STATE.students.filter(s => norm(s.name).includes(q));
    }

    if (!matches.length) {
      STATE.activeStudentId = null;
      resultArea.innerHTML = `
        <div class="card error-card animate-in">
          <strong>Không tìm thấy học sinh.</strong><br>
          Vui lòng kiểm tra lại họ tên (có dấu hoặc không dấu) hoặc nhập mã học sinh.
        </div>
      `;
      return;
    }

    if (matches.length > 1) {
      STATE.activeStudentId = null;
      renderDisambiguation(matches);
      return;
    }

    selectStudent(matches[0]);
  }

  function renderDisambiguation(matches) {
    const resultArea = document.getElementById('result-area');
    resultArea.innerHTML = `
      <div class="card animate-in">
        <p class="results-heading">Tìm thấy ${matches.length} học sinh trùng tên — chọn đúng học sinh:</p>
        <div class="pick-list">
          ${matches.map(s => {
            const badgeHtml = s.dueCount === 0
              ? '<span class="badge badge-ok">Đã đóng đủ</span>'
              : `<span class="badge ${s.dueCount > 1 ? 'badge-danger' : 'badge-warn'}">${s.dueCount > 1 ? `Nợ ${s.dueCount} tháng` : 'Cần đóng 1 tháng'}</span>`;
            return `
              <button type="button" class="pick-item" data-sid="${esc(s.id)}">
                <div>
                  <div class="pick-name">${esc(s.name)}</div>
                  <div class="pick-meta">Mã ${esc(s.id)}${s.cls ? ' · Lớp ' + esc(s.cls) : ''}</div>
                </div>
                ${badgeHtml}
              </button>
            `;
          }).join('')}
        </div>
      </div>
    `;

    resultArea.querySelectorAll('.pick-item').forEach(btn => {
      btn.addEventListener('click', () => {
        const student = STATE.students.find(x => x.id === btn.dataset.sid);
        if (student) selectStudent(student);
      });
    });
  }

  function selectStudent(student) {
    STATE.activeStudentId = student.id;
    STATE.payAdvanceMode = false;
    STATE.justConfirmedMonths = [];
    STATE.selectedCount = student.dueUnpaid.length;
    saveRecentStudent(student);
    renderActiveStudent();
  }

  function renderActiveStudent() {
    const resultArea = document.getElementById('result-area');
    const student = STATE.students.find(s => s.id === STATE.activeStudentId);
    if (!student) return;

    const payableList = student.dueUnpaid.length > 0
      ? [...student.dueUnpaid, ...student.futureUnpaid]
      : (STATE.payAdvanceMode ? [...student.futureUnpaid] : []);

    // Clamp selectedCount safely
    if (payableList.length > 0) {
      if (STATE.selectedCount <= 0) {
        STATE.selectedCount = student.dueUnpaid.length > 0 ? student.dueUnpaid.length : 1;
      }
      if (STATE.selectedCount > payableList.length) {
        STATE.selectedCount = payableList.length;
      }
    } else {
      STATE.selectedCount = 0;
    }

    // Confirmed toast banner if live watcher just detected a payment
    const confirmedBanner = STATE.justConfirmedMonths.length > 0
      ? `
        <div class="card animate-in" style="background:var(--success-bg);border-color:var(--success-border);color:var(--success)">
          <strong>🎉 Đã tự động ghi nhận thanh toán!</strong>
          <div style="font-size:13.5px;margin-top:3px">
            Hệ thống vừa cập nhật hoàn tất: <b>${STATE.justConfirmedMonths.map(esc).join(', ')}</b>.
          </div>
        </div>
      `
      : '';

    // CASE A: All due months are paid (and not in advance-pay mode)
    if (payableList.length === 0) {
      stopPaymentWatcher();
      resultArea.innerHTML = `
        ${confirmedBanner}
        <div class="card animate-in">
          <div class="paid-hero">
            <div class="paid-icon">
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>
            </div>
            <h2 class="paid-title">Đã đóng đủ học phí</h2>
            <p class="paid-desc">
              <strong>${esc(student.name)}</strong>
              · Mã <span class="mono">${esc(student.id)}</span>${student.cls ? ' · Lớp ' + esc(student.cls) : ''}
            </p>
            <p class="paid-desc" style="margin-top:4px">
              Không còn khoản học phí nào tồn đọng tính đến ${esc(STATE.currentPeriod.label)}.
            </p>
            ${student.futureUnpaid.length > 0 ? `
              <div style="margin-top:14px">
                <button type="button" class="btn btn-secondary" id="btn-pay-advance">
                  Đóng trước ${esc(student.futureUnpaid[0].label)}
                </button>
              </div>
            ` : ''}
          </div>
          ${renderHistoryBlock(student.historyMonths)}
        </div>
      `;

      const advBtn = document.getElementById('btn-pay-advance');
      if (advBtn) {
        advBtn.addEventListener('click', () => {
          STATE.payAdvanceMode = true;
          STATE.selectedCount = 1;
          renderActiveStudent();
        });
      }
      return;
    }

    // CASE B: Unpaid months exist -> Show breakdown + interactive selector + VietQR
    const selectedMonths = payableList.slice(0, STATE.selectedCount);
    const totalSelectedAmount = selectedMonths.reduce((sum, m) => sum + m.due, 0);
    const memo = buildTransferMemo(student, selectedMonths);
    const st = STATE.settings;
    const bankName = getBankDisplayName(st.bin);

    const statusBadge = student.dueCount > 1
      ? `<span class="badge badge-danger">Đang nợ ${student.dueCount} tháng</span>`
      : (student.dueCount === 1
          ? '<span class="badge badge-warn">Cần đóng 1 tháng</span>'
          : '<span class="badge badge-ok">Đóng trước kỳ tới</span>');

    resultArea.innerHTML = `
      ${confirmedBanner}
      <div class="card animate-in">
        <div class="student-header">
          <div>
            <h2 class="student-name">${esc(student.name)}</h2>
            <div class="student-meta">
              <span class="code-pill">${esc(student.id)}</span>
              ${student.cls ? `<span>Lớp <strong>${esc(student.cls)}</strong></span>` : ''}
              ${student.cost ? `<span>Mức thu: <strong class="mono">${formatMoney(student.cost)}</strong>/tháng</span>` : ''}
            </div>
          </div>
          ${statusBadge}
        </div>

        <div class="section-bar">
          <h3 class="section-title">
            ${payableList.length > 1 ? 'Chọn các tháng muốn thanh toán' : 'Chi tiết kỳ thanh toán'}
          </h3>
          ${student.dueCount > 1 ? `
            <div class="preset-group">
              <button type="button" class="preset-btn ${STATE.selectedCount === student.dueCount ? 'active' : ''}" id="preset-all">
                Tất cả (${student.dueCount} tháng)
              </button>
              <button type="button" class="preset-btn ${STATE.selectedCount === 1 ? 'active' : ''}" id="preset-oldest">
                1 tháng cũ nhất
              </button>
            </div>
          ` : ''}
        </div>

        <div class="month-list" role="group" aria-label="Danh sách các tháng chưa đóng">
          ${payableList.map((m, idx) => {
            const isSelected = idx < STATE.selectedCount;
            let subLabel = 'Kỳ hiện tại';
            let subClass = '';
            if (m.isOverdue) {
              subLabel = m.isPartial ? 'Nợ kỳ trước · Còn thiếu' : 'Nợ kỳ trước';
              subClass = 'overdue';
            } else if (m.isFuture) {
              subLabel = 'Kỳ tiếp theo (chưa đến hạn)';
            } else if (m.isPartial) {
              subLabel = 'Kỳ hiện tại · Đã đóng một phần, còn thiếu';
            } else if (m.isCustom) {
              subLabel = 'Mức thu điều chỉnh riêng cho tháng này';
            }

            return `
              <div class="month-row ${isSelected ? 'selected' : ''}" data-m-idx="${idx}" role="checkbox" aria-checked="${isSelected}" tabindex="0">
                <div class="month-left">
                  <span class="check-box" aria-hidden="true">
                    ${isSelected ? '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>' : ''}
                  </span>
                  <div>
                    <div class="month-title">${esc(m.label)}</div>
                    <div class="month-sub ${subClass}">${esc(subLabel)}</div>
                  </div>
                </div>
                <div class="month-amount">${formatMoney(m.due)}</div>
              </div>
            `;
          }).join('')}
        </div>

        ${payableList.length > 1 ? `
          <p class="helper-hint">
            Hệ thống ưu tiên thanh toán theo thứ tự từ tháng cũ nhất để tránh sót nợ tồn đọng.
          </p>
        ` : ''}

        ${renderHistoryBlock(student.historyMonths)}
      </div>

      ${!st.acct ? `
        <div class="card error-card">
          Giáo viên chưa cấu hình số tài khoản nhận học phí.
        </div>
      ` : `
        <div class="card animate-in" id="payment-qr-card">
          <div class="qr-summary">
            <div class="qr-total-label">Tổng số tiền thanh toán (${selectedMonths.length} tháng)</div>
            <div class="qr-total-amount">${formatMoney(totalSelectedAmount)}</div>
            <div class="qr-months-caption">
              Kỳ thanh toán: <strong>${selectedMonths.map(m => esc(m.shortLabel)).join(', ')}</strong>
            </div>
          </div>

          <div class="qr-stage">
            <div class="qr-frame">
              <div class="qr-brand-bar">
                <span>VIETQR</span>
                <span class="qr-brand-napas">NAPAS 247</span>
              </div>
              <div class="qr-canvas-box" id="qr-mount"></div>
            </div>

            <div class="qr-actions">
              <button type="button" class="btn btn-secondary" id="btn-download-qr">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/></svg>
                Tải ảnh QR về máy
              </button>
              ${STATE.payAdvanceMode && student.dueCount === 0 ? `
                <button type="button" class="btn btn-secondary" id="btn-cancel-advance">Quay lại</button>
              ` : ''}
            </div>
          </div>

          <div class="transfer-table">
            <div class="transfer-row">
              <div class="transfer-info">
                <div class="transfer-key">Ngân hàng</div>
                <div class="transfer-val">${esc(bankName)}</div>
              </div>
            </div>
            <div class="transfer-row">
              <div class="transfer-info">
                <div class="transfer-key">Số tài khoản</div>
                <div class="transfer-val mono">${esc(st.acct)}</div>
              </div>
              <button type="button" class="copy-btn" data-copy="${esc(st.acct)}">Sao chép</button>
            </div>
            <div class="transfer-row">
              <div class="transfer-info">
                <div class="transfer-key">Chủ tài khoản</div>
                <div class="transfer-val">${esc(st.name)}</div>
              </div>
            </div>
            <div class="transfer-row">
              <div class="transfer-info">
                <div class="transfer-key">Số tiền</div>
                <div class="transfer-val mono highlight">${formatMoney(totalSelectedAmount)}</div>
              </div>
              <button type="button" class="copy-btn" data-copy="${totalSelectedAmount}">Sao chép</button>
            </div>
            <div class="transfer-row">
              <div class="transfer-info">
                <div class="transfer-key">Nội dung chuyển khoản (tự động gạch nợ)</div>
                <div class="transfer-val mono highlight">${esc(memo)}</div>
              </div>
              <button type="button" class="copy-btn" data-copy="${esc(memo)}">Sao chép</button>
            </div>
          </div>

          <div class="memo-notice">
            <strong>Lưu ý:</strong> Khi quét mã QR, số tiền và nội dung <code>${esc(memo)}</code> đã được điền sẵn. Vui lòng <strong>giữ nguyên nội dung</strong> để hệ thống tự động đánh dấu đã đóng ngay sau khi chuyển khoản.
          </div>

          <div class="live-watcher">
            <div class="watcher-left">
              <span class="pulse-dot" aria-hidden="true"></span>
              <span id="watcher-text">Đang chờ nhận chuyển khoản — trang tự động cập nhật sau vài giây...</span>
            </div>
            <button type="button" class="btn btn-secondary" id="btn-check-now">Kiểm tra ngay</button>
          </div>
        </div>
      `}
    `;

    // Bind month selection events (enforces oldest-first prefix selection)
    resultArea.querySelectorAll('.month-row').forEach(row => {
      const toggleRow = () => {
        const idx = Number(row.dataset.mIdx);
        if (idx + 1 === STATE.selectedCount && STATE.selectedCount > 1) {
          STATE.selectedCount = idx;
        } else {
          STATE.selectedCount = idx + 1;
        }
        renderActiveStudent();
      };
      row.addEventListener('click', toggleRow);
      row.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          toggleRow();
        }
      });
    });

    const presetAll = document.getElementById('preset-all');
    if (presetAll) {
      presetAll.addEventListener('click', () => {
        STATE.selectedCount = student.dueCount;
        renderActiveStudent();
      });
    }

    const presetOldest = document.getElementById('preset-oldest');
    if (presetOldest) {
      presetOldest.addEventListener('click', () => {
        STATE.selectedCount = 1;
        renderActiveStudent();
      });
    }

    const cancelAdv = document.getElementById('btn-cancel-advance');
    if (cancelAdv) {
      cancelAdv.addEventListener('click', () => {
        STATE.payAdvanceMode = false;
        renderActiveStudent();
      });
    }

    // Generate VietQR image
    if (st.acct) {
      const qrMount = document.getElementById('qr-mount');
      try {
        const qrPayload = buildVietQRPayload(st.bin, st.acct, totalSelectedAmount, memo);
        new QRCode(qrMount, {
          text: qrPayload,
          width: 224,
          height: 224,
          colorDark: '#0f172a',
          colorLight: '#ffffff',
          correctLevel: QRCode.CorrectLevel.M
        });
      } catch (_) {
        qrMount.textContent = 'Không tạo được mã QR';
      }

      const dlBtn = document.getElementById('btn-download-qr');
      if (dlBtn) {
        dlBtn.addEventListener('click', () => {
          downloadQrCard({
            student,
            selectedMonths,
            amount: totalSelectedAmount,
            bankName,
            acct: st.acct,
            holder: st.name,
            memo
          });
        });
      }

      const checkNowBtn = document.getElementById('btn-check-now');
      if (checkNowBtn) {
        checkNowBtn.addEventListener('click', () => checkPaymentUpdateNow(true));
      }

      // Copy buttons
      resultArea.querySelectorAll('.copy-btn').forEach(btn => {
        btn.addEventListener('click', async () => {
          const val = btn.dataset.copy;
          try {
            await navigator.clipboard.writeText(val);
            const old = btn.textContent;
            btn.textContent = '✓ Đã chép';
            btn.classList.add('copied');
            setTimeout(() => {
              btn.textContent = old;
              btn.classList.remove('copied');
            }, 1600);
          } catch (_) {
            prompt('Sao chép thông tin:', val);
          }
        });
      });

      startPaymentWatcher();
    }
  }

  function renderHistoryBlock(historyMonths) {
    if (!historyMonths || !historyMonths.length) return '';
    return `
      <div class="history-block">
        <div class="section-title">Lịch sử các tháng đã ghi nhận</div>
        <div class="history-pills">
          ${historyMonths.map(m => (
            m.status === 'paid'
              ? `<span class="history-pill paid">✓ ${esc(m.shortLabel)} · Đã đóng</span>`
              : `<span class="history-pill exempt">— ${esc(m.shortLabel)} · Nghỉ/Miễn</span>`
          )).join('')}
        </div>
      </div>
    `;
  }

  // --- Downloadable QR Payment Card PNG ---

  function downloadQrCard({ student, selectedMonths, amount, bankName, acct, holder, memo }) {
    const qrMount = document.getElementById('qr-mount');
    if (!qrMount) return;
    const srcCanvas = qrMount.querySelector('canvas');
    const srcImg = qrMount.querySelector('img');
    const qrSource = srcCanvas || srcImg;
    if (!qrSource) return;

    const W = 720;
    const H = 940;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');

    // Outer background
    ctx.fillStyle = '#f1f5f9';
    ctx.fillRect(0, 0, W, H);

    // White card
    ctx.fillStyle = '#ffffff';
    roundRect(ctx, 36, 36, W - 72, H - 72, 28);
    ctx.fill();
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Header text
    ctx.fillStyle = '#1d4ed8';
    ctx.font = '700 22px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('MÃ VIETQR ĐÓNG HỌC PHÍ', W / 2, 96);

    ctx.fillStyle = '#0f172a';
    ctx.font = '700 30px system-ui, -apple-system, sans-serif';
    ctx.fillText(student.name, W / 2, 144);

    ctx.fillStyle = '#475569';
    ctx.font = '500 20px system-ui, -apple-system, sans-serif';
    const metaLine = [`Mã ${student.id}`, student.cls ? `Lớp ${student.cls}` : ''].filter(Boolean).join(' · ');
    ctx.fillText(metaLine, W / 2, 178);

    // Amount & months
    ctx.fillStyle = '#1d4ed8';
    ctx.font = '700 42px ui-monospace, monospace';
    ctx.fillText(formatMoney(amount), W / 2, 238);

    ctx.fillStyle = '#334155';
    ctx.font = '600 19px system-ui, -apple-system, sans-serif';
    ctx.fillText('Kỳ: ' + selectedMonths.map(m => m.shortLabel).join(', '), W / 2, 272);

    // QR Code centered
    const qrSize = 340;
    const qrX = (W - qrSize) / 2;
    const qrY = 304;
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 2;
    roundRect(ctx, qrX - 18, qrY - 18, qrSize + 36, qrSize + 36, 18);
    ctx.stroke();
    ctx.drawImage(qrSource, qrX, qrY, qrSize, qrSize);

    // Bank details footer
    const details = [
      ['Ngân hàng', bankName],
      ['Số tài khoản', acct],
      ['Chủ tài khoản', holder],
      ['Nội dung CK', memo]
    ];
    let y = 716;
    details.forEach(([k, v]) => {
      ctx.textAlign = 'left';
      ctx.fillStyle = '#64748b';
      ctx.font = '500 19px system-ui, -apple-system, sans-serif';
      ctx.fillText(k, 84, y);

      ctx.textAlign = 'right';
      ctx.fillStyle = '#0f172a';
      ctx.font = '700 20px system-ui, -apple-system, sans-serif';
      ctx.fillText(String(v), W - 84, y);
      y += 42;
    });

    const link = document.createElement('a');
    link.download = `VietQR_${student.id}_${amount}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  // --- Live Auto-Confirmation Polling ---

  function startPaymentWatcher() {
    stopPaymentWatcher();
    STATE.pollTimer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        checkPaymentUpdateNow(false);
      }
    }, 6000);
  }

  function stopPaymentWatcher() {
    if (STATE.pollTimer) {
      clearInterval(STATE.pollTimer);
      STATE.pollTimer = null;
    }
  }

  async function checkPaymentUpdateNow(isManual) {
    if (STATE.pollInFlight || !STATE.activeStudentId) return;
    const prevStudent = STATE.students.find(s => s.id === STATE.activeStudentId);
    if (!prevStudent) return;

    const prevUnpaidMap = new Map(
      prevStudent.monthRecords
        .filter(m => m.status === 'unpaid')
        .map(m => [m.key, m])
    );
    if (prevUnpaidMap.size === 0) return;

    STATE.pollInFlight = true;
    const watcherText = document.getElementById('watcher-text');
    if (isManual && watcherText) {
      watcherText.textContent = 'Đang kiểm tra trạng thái mới nhất từ bảng tính...';
    }

    try {
      await fetchSheetData();
      const updated = STATE.students.find(
        s => s.id === prevStudent.id || norm(s.name) === norm(prevStudent.name)
      );
      if (!updated) return;

      STATE.activeStudentId = updated.id;
      const newlyPaidLabels = [];
      let debtChanged = false;

      for (const [key, oldM] of prevUnpaidMap.entries()) {
        const newM = updated.monthRecords.find(m => m.key === key);
        if (!newM || newM.status === 'paid') {
          newlyPaidLabels.push(oldM.shortLabel);
          debtChanged = true;
        } else if (newM.due !== oldM.due) {
          newlyPaidLabels.push(`${oldM.shortLabel} (đã trừ ${formatMoney(oldM.due - newM.due)})`);
          debtChanged = true;
        }
      }

      if (debtChanged) {
        STATE.justConfirmedMonths = newlyPaidLabels;
        STATE.selectedCount = updated.dueUnpaid.length;
        renderActiveStudent();
      } else if (isManual && watcherText) {
        watcherText.textContent = 'Chưa ghi nhận giao dịch mới — hệ thống vẫn đang tự động theo dõi...';
      }
    } catch (_) {
      if (isManual && watcherText) {
        watcherText.textContent = 'Không thể kết nối tạm thời. Hệ thống sẽ tự thử lại sau vài giây.';
      }
    } finally {
      STATE.pollInFlight = false;
    }
  }

  async function manualRefreshData() {
    const btn = document.getElementById('btn-refresh');
    if (btn) btn.classList.add('spinning');
    try {
      if (STATE.activeStudentId) {
        await checkPaymentUpdateNow(true);
      } else {
        await fetchSheetData();
      }
    } catch (_) {}
    if (btn) btn.classList.remove('spinning');
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && STATE.activeStudentId && STATE.pollTimer) {
      checkPaymentUpdateNow(false);
    }
  });

  // --- Bootstrap ---

  async function bootstrap() {
    initTheme();
    renderShell();
    const resultArea = document.getElementById('result-area');
    resultArea.innerHTML = '<div class="card status-card">⏳ Đang đồng bộ danh sách học sinh từ Google Sheets...</div>';

    try {
      await fetchSheetData();
      STATE.isLoading = false;
      resultArea.innerHTML = '';

      // Support deep-linking via ?hs=HP01 or ?q=Doan+Gia+Hy
      const params = new URLSearchParams(window.location.search);
      const prefill = params.get('hs') || params.get('q');
      if (prefill) {
        const input = document.getElementById('search-input');
        input.value = prefill;
        document.getElementById('btn-clear').classList.add('visible');
        handleSearch(prefill);
      }
    } catch (_) {
      STATE.isLoading = false;
      resultArea.innerHTML = `
        <div class="card error-card">
          <strong>Không tải được dữ liệu Google Sheets.</strong><br>
          Hãy đảm bảo file Google Sheets đã bật quyền chia sẻ <em>"Anyone with the link / Bất kỳ ai có liên kết đều có thể xem"</em>, sau đó bấm nút làm mới ở góc trên.
        </div>
      `;
    }
  }

  bootstrap();
})();
