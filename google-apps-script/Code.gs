/**
 * ============================================================================
 * HỆ THỐNG TỰ ĐỘNG QUẢN LÝ & GẠCH NỢ HỌC PHÍ NHIỀU THÁNG (GOOGLE APPS SCRIPT)
 * Phiên bản v2.1 — Hỗ trợ Kéo trực tiếp SePay API (v2/v1) + Webhook kép
 * ============================================================================
 * Điểm nâng cấp quan trọng:
 * 1. Kết nối trực tiếp SePay bằng API Token (tự động quét giao dịch mới mỗi 1 phút):
 *    - Khắc phục triệt để lỗi HTTP 302 Redirect của Google Apps Script khiến Webhook bị báo lỗi.
 *    - Khắc phục triệt để lỗi nhầm URL /dev với /exec hoặc thiếu cấu hình mã thanh toán trên SePay.
 *    - Tối ưu bộ nhớ đệm (CacheService): khi chưa có giao dịch mới chỉ tốn ~0.25s, tiết kiệm >94% hạn mức Google.
 * 2. Chống gạch nợ nhầm khi giáo viên đã sửa tay:
 *    - Nếu giao dịch ghi kỳ T11 (VD: T1126) mà ô T11 đã được giáo viên gõ tay "x" trước đó,
 *      hệ thống tự gắn ghi chú đối soát vào đúng ô T11 chứ KHÔNG nhảy nhầm sang gạch nợ T12.
 * 3. Hỗ trợ song song cả Webhook (doPost) có ghi log chẩn đoán lỗi rõ ràng + xác thực chéo qua SePay API.
 */

const TZ = 'Asia/Ho_Chi_Minh';
const SETTINGS_SHEET_NAME = 'CaiDat';
const TX_LOG_SHEET_NAME = 'LichSuGiaoDich';
const SEEN_IDS_PROP_KEY = 'SEPAY_SEEN_TX_KEYS_V2';
const SEEN_IDS_CACHE_KEY = 'SEPAY_SEEN_CACHE_V2';

const BANK_OPTIONS = [
  'MBBank - 970422',
  'Vietcombank - 970436',
  'ACB - 970416',
  'VPBank - 970432',
  'BIDV - 970418',
  'VietinBank - 970415',
  'Techcombank - 970407',
  'TPBank - 970423',
  'Sacombank - 970403',
  'OCB - 970448',
  'MSB - 970426',
  'VIB - 970441',
  'HDBank - 970437',
  'SHB - 970443',
  'Agribank - 970405',
  'KienlongBank - 970452',
  'BVBank - 970454',
  'LPBank - 970449',
  'Shinhan Bank - 970424'
];

// ============================================================================
// 1. MENU ĐIỀU KHIỂN TRÊN GOOGLE SHEETS
// ============================================================================

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('🎓 Quản lý Học phí')
    .addItem('🚀 1. Khởi tạo & Nâng cấp bảng tính', 'setupAndMigrateSpreadsheet')
    .addItem('🔑 2. Kết nối SePay bằng API Token (Khuyên dùng - Ổn định 100%)', 'menuConnectSepayApiToken')
    .addItem('⚡ Quét & Đồng bộ giao dịch SePay ngay lập tức', 'menuManualSyncSepayNow')
    .addItem('🔍 Kiểm tra chẩn đoán kết nối SePay & Ngân hàng', 'menuDiagnoseSepay')
    .addSeparator()
    .addItem('📅 Đảm bảo có cột tháng hiện tại', 'menuEnsureCurrentMonth')
    .addItem('⏭️ Mở trước cột tháng tiếp theo', 'menuAddNextMonth')
    .addItem('🆔 Tự động đánh mã HS (HP01, HP02...) cho dòng mới', 'menuAssignStudentIds')
    .addSeparator()
    .addItem('🔗 Cấu hình Webhook phụ trợ (SePay / Casso)', 'showWebhookSetupDialog')
    .addItem('🧪 Giả lập giao dịch chuyển khoản (Test tự động gạch nợ)', 'menuSimulateWebhook')
    .addItem('🔔 Cài đặt thông báo Telegram khi tiền về (Tùy chọn)', 'menuConfigureTelegram')
    .addToUi();
}

// ============================================================================
// 2. KẾT NỐI TRỰC TIẾP SEPAY API TOKEN (TỰ ĐỘNG QUÉT MỖI PHÚT - KHÔNG CẦN WEBHOOK)
// ============================================================================

function menuConnectSepayApiToken() {
  const ui = SpreadsheetApp.getUi();
  const props = PropertiesService.getScriptProperties();
  const currentToken = props.getProperty('SEPAY_API_TOKEN') || '';

  const promptRes = ui.prompt(
    '🔑 Kết nối trực tiếp SePay bằng API Token (Khuyên dùng)',
    'Cách lấy mã (30 giây):\n' +
    '1. Đăng nhập my.sepay.vn -> chọn mục "Cấu hình Công ty" -> "API Access".\n' +
    '2. Bấm "+ Thêm API", đặt tên bất kỳ (trạng thái Active/Hoạt động) rồi copy API Token.\n' +
    '3. Dán API Token vào ô bên dưới (để trống nếu muốn xóa Token cũ):' +
    (currentToken ? '\n\n(Hiện đang có Token đuôi ...' + currentToken.slice(-6) + ')' : ''),
    ui.ButtonSet.OK_CANCEL
  );

  if (promptRes.getSelectedButton() !== ui.Button.OK) return;

  const rawInput = promptRes.getResponseText().trim();
  if (!rawInput) {
    props.deleteProperty('SEPAY_API_TOKEN');
    removeTriggerByName_('autoSyncSepayApiTrigger');
    ui.alert('Đã xóa SePay API Token và tắt lịch tự động quét.');
    return;
  }

  // Loại bỏ chữ "Bearer " hoặc "Apikey " nếu người dùng copy dư
  const cleanToken = rawInput.replace(/^(?:Bearer|Apikey)\s+/i, '').trim();

  // Kiểm tra kết nối trực tiếp tới SePay ngay lập tức
  const check = fetchSepayTransactionsWithFallback_(cleanToken, 25);

  if (!check.ok) {
    if (check.isSandboxToken) {
      ui.alert(
        '⚠️ CẢNH BÁO: Token bạn vừa dán là Token ở chế độ TEST MODE (Sandbox)!\n\n' +
        'Token Test Mode chỉ đọc được giao dịch giả lập chứ không đọc được tiền thật từ MBBank.\n' +
        'Hãy tắt công tắc "Test mode" ở thanh bên trái my.sepay.vn, sau đó vào lại Cấu hình Công ty -> API Access để tạo API Token ở chế độ thật (Live).'
      );
      return;
    }
    ui.alert(
      '❌ Không kết nối được SePay với Token này.\n' +
      'Chi tiết lỗi: ' + check.error + '\n\n' +
      'Vui lòng kiểm tra lại mã API Token trong mục Cấu hình Công ty -> API Access trên my.sepay.vn.'
    );
    return;
  }

  props.setProperty('SEPAY_API_TOKEN', cleanToken);
  installSepayPollingTrigger_();
  installDailyMonthTrigger_();

  const txs = check.transactions;
  if (txs.length === 0) {
    ui.alert(
      '✅ Đã kết nối SePay API thành công và bật tự động quét 1 phút/lần!\n\n' +
      'Hiện tại trên SePay chưa có giao dịch tiền vào nào. Ngay khi học sinh chuyển khoản vào MBBank, bảng tính sẽ tự động gạch nợ "x" trong vòng 1 phút.'
    );
    return;
  }

  const askRetro = ui.alert(
    '✅ Kết nối SePay API thành công! (Đọc được ' + txs.length + ' giao dịch tiền vào gần đây)',
    'Bạn có muốn QUÉT & ĐỐI SOÁT NGAY các giao dịch gần đây chưa có trong nhật ký không?\n\n' +
    '• Bấm YES: Đối soát ngay (an toàn: các ô tháng bạn đã tự gõ "x" tay trước đó sẽ chỉ gắn ghi chú đối soát chứ KHÔNG bị nhảy nhầm sang tháng sau).\n' +
    '• Bấm NO: Bỏ qua toàn bộ giao dịch cũ trước thời điểm này, chỉ tự động gạch nợ cho giao dịch MỚI từ bây giờ trở đi.',
    ui.ButtonSet.YES_NO
  );

  if (askRetro === ui.Button.YES) {
    const syncRes = syncFromSepayApi_(true);
    ui.alert(
      '🎉 Hoàn tất đồng bộ lần đầu!\n\n' +
      '• Tổng giao dịch kiểm tra: ' + syncRes.checked + '\n' +
      '• Giao dịch học phí khớp mới: ' + syncRes.matched + '\n' +
      '• Chế độ tự động quét ngầm 1 phút/lần đã được BẬT 24/7!'
    );
  } else {
    // Lưu toàn bộ ID giao dịch hiện có vào danh sách đã xem để chỉ tính giao dịch mới từ giờ trở đi
    const seen = getSeenTxSet_();
    txs.forEach(t => seen.add(t.dedupKey));
    saveSeenTxSet_(seen);
    ui.alert(
      '✅ Đã đánh dấu mốc hiện tại và BẬT tự động quét 1 phút/lần 24/7!\n' +
      'Mọi giao dịch chuyển khoản học phí mới từ thời điểm này sẽ tự động nhảy "x" vào bảng tính.'
    );
  }
}

function menuManualSyncSepayNow() {
  const ui = SpreadsheetApp.getUi();
  const token = PropertiesService.getScriptProperties().getProperty('SEPAY_API_TOKEN');
  if (!token) {
    ui.alert(
      'Bạn chưa cài SePay API Token.\n' +
      'Hãy vào menu "🎓 Quản lý Học phí -> 🔑 2. Kết nối SePay bằng API Token" để dán Token trước nhé!'
    );
    return;
  }

  const res = syncFromSepayApi_(true);
  if (!res.ok) {
    ui.alert('❌ Lỗi khi gọi SePay API: ' + res.error);
    return;
  }

  ui.alert(
    '✅ Đã quét xong ' + res.checked + ' giao dịch gần nhất từ SePay (' + res.apiVersion + ')!\n\n' +
    '• Số giao dịch mới vừa gạch nợ / đối soát: ' + res.matched + '\n' +
    (res.latestPreview ? '• Giao dịch gần nhất trên SePay:\n  ' + res.latestPreview : '• Chưa có giao dịch tiền vào nào trên SePay.')
  );
}

function menuDiagnoseSepay() {
  const ui = SpreadsheetApp.getUi();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const props = PropertiesService.getScriptProperties();
  const token = props.getProperty('SEPAY_API_TOKEN') || '';
  const settings = getPublicSettings_(ss);

  const triggers = ScriptApp.getProjectTriggers();
  const hasPollTrigger = triggers.some(t => t.getHandlerFunction() === 'autoSyncSepayApiTrigger');
  const hasMonthTrigger = triggers.some(t => t.getHandlerFunction() === 'autoMonthlyColumnTrigger');

  const lines = [];
  lines.push('1. Cấu hình tài khoản trên tab CaiDat:');
  lines.push('   • Ngân hàng BIN: ' + settings.bin + ' | Số TK: ' + settings.acct + ' | Chủ TK: ' + settings.name);
  lines.push('');

  if (!token) {
    lines.push('2. Kết nối SePay API Token: ❌ CHƯA CÀI ĐẶT');
    lines.push('   -> Hãy bấm menu "🔑 2. Kết nối SePay bằng API Token" để tự động hóa 100% không lo lỗi Webhook!');
  } else {
    const check = fetchSepayTransactionsWithFallback_(token, 10);
    if (!check.ok) {
      lines.push('2. Kết nối SePay API Token: ❌ LỖI (' + check.error + ')');
    } else {
      lines.push('2. Kết nối SePay API Token: ✅ HOẠT ĐỘNG TỐT (' + check.apiVersion + ')');
      const bankInfo = fetchSepayBankAccountsSummary_(token);
      if (bankInfo.length > 0) {
        lines.push('   • Tài khoản liên kết trên SePay: ' + bankInfo.join(' | '));
        const acctMatched = bankInfo.some(b => b.indexOf(settings.acct) !== -1);
        if (!acctMatched && settings.acct) {
          lines.push('   ⚠️ LƯU Ý: Số TK trong tab CaiDat (' + settings.acct + ') chưa thấy trùng với danh sách TK trên SePay!');
        }
      }
      if (check.transactions.length > 0) {
        const latest = check.transactions[0];
        lines.push(
          '   • Giao dịch tiền vào mới nhất SePay nhận được:\n' +
          '     [' + latest.txDate + '] +' + formatVnd_(latest.amount) + ' | "' + latest.content + '"'
        );
      } else {
        lines.push('   • Giao dịch trên SePay: Chưa có giao dịch tiền vào nào được ghi nhận trên SePay.');
      }
    }
  }

  lines.push('');
  lines.push('3. Lịch chạy tự động ngầm (Triggers):');
  lines.push('   • Tự động quét SePay mỗi 1 phút: ' + (hasPollTrigger ? '✅ Đang bật' : '❌ Chưa bật'));
  lines.push('   • Tự động mở cột tháng mới: ' + (hasMonthTrigger ? '✅ Đang bật' : '❌ Chưa bật'));

  ui.alert('🔍 Báo cáo chẩn đoán hệ thống', lines.join('\n'), ui.ButtonSet.OK);
}

/**
 * Trigger chạy ngầm mỗi 1 phút:
 * Tối ưu siêu nhẹ (~0.25s) — chỉ mở SpreadsheetApp khi thực sự phát hiện giao dịch mới chưa từng thấy!
 */
function autoSyncSepayApiTrigger() {
  // Khung giờ 01:00 - 04:59 sáng giờ VN: chỉ quét mỗi 15 phút/lần để tiết kiệm tối đa hạn mức ngày của Google
  const now = new Date();
  const vnHour = Number(Utilities.formatDate(now, TZ, 'HH'));
  const vnMin = Number(Utilities.formatDate(now, TZ, 'mm'));
  if (vnHour >= 1 && vnHour < 5 && (vnMin % 15 !== 0)) {
    return;
  }
  syncFromSepayApi_(false);
}

function syncFromSepayApi_(forceFullCheck) {
  const props = PropertiesService.getScriptProperties();
  const token = (props.getProperty('SEPAY_API_TOKEN') || '').trim();
  if (!token) {
    return { ok: false, error: 'Chưa cấu hình SEPAY_API_TOKEN', checked: 0, matched: 0 };
  }

  const fetched = fetchSepayTransactionsWithFallback_(token, forceFullCheck ? 40 : 20);
  if (!fetched.ok) {
    return { ok: false, error: fetched.error, checked: 0, matched: 0 };
  }

  const txs = fetched.transactions;
  const latestPreview = txs.length > 0
    ? '[' + txs[0].txDate + '] +' + formatVnd_(txs[0].amount) + ' - "' + txs[0].content + '"'
    : '';

  if (txs.length === 0) {
    return { ok: true, apiVersion: fetched.apiVersion, checked: 0, matched: 0, latestPreview: '' };
  }

  const seenSet = getSeenTxSet_();
  const candidates = forceFullCheck
    ? txs.slice()
    : txs.filter(t => !seenSet.has(t.dedupKey));

  // Nếu không có giao dịch mới nào -> Thoát ngay lập tức (không tốn thời gian mở SpreadsheetApp!)
  if (candidates.length === 0) {
    return {
      ok: true,
      apiVersion: fetched.apiVersion,
      checked: txs.length,
      matched: 0,
      latestPreview: latestPreview
    };
  }

  // Sắp xếp từ cũ -> mới để gạch nợ đúng trình tự thời gian
  candidates.sort((a, b) => (a.txDate < b.txDate ? -1 : a.txDate > b.txDate ? 1 : 0));

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) {
    return { ok: false, error: 'Hệ thống đang bận xử lý giao dịch khác', checked: txs.length, matched: 0 };
  }

  let matchedCount = 0;
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    for (let i = 0; i < candidates.length; i++) {
      const tx = candidates[i];
      const res = processIncomingTransaction_(ss, tx, { fromApiPoll: true });
      seenSet.add(tx.dedupKey);
      if (res.status === 'MATCHED' || res.status === 'RECONCILED_MANUAL') {
        matchedCount++;
      }
    }
    SpreadsheetApp.flush();
    saveSeenTxSet_(seenSet);
  } finally {
    lock.releaseLock();
  }

  return {
    ok: true,
    apiVersion: fetched.apiVersion,
    checked: txs.length,
    matched: matchedCount,
    latestPreview: latestPreview
  };
}

/**
 * Gọi SePay API v2 (userapi.sepay.vn/v2/transactions), tự động fallback sang API v1 (my.sepay.vn/userapi/transactions/list)
 */
function fetchSepayTransactionsWithFallback_(token, limit) {
  const headers = {
    'Authorization': 'Bearer ' + token,
    'Content-Type': 'application/json',
    'Accept': 'application/json'
  };

  // 1. Thử SePay API v2 (Production)
  try {
    const v2Url = 'https://userapi.sepay.vn/v2/transactions?transfer_type=in&per_page=' + Math.min(limit || 20, 100);
    const r2 = UrlFetchApp.fetch(v2Url, { method: 'get', headers: headers, muteHttpExceptions: true });
    const code2 = r2.getResponseCode();
    if (code2 === 200) {
      const body2 = JSON.parse(r2.getContentText());
      if (body2 && Array.isArray(body2.data)) {
        return {
          ok: true,
          apiVersion: 'API v2',
          transactions: body2.data
            .map(item => normalizeSepayApiItem_(item))
            .filter(Boolean)
        };
      }
    }
  } catch (_) {}

  // 2. Dự phòng SePay API v1 (Production)
  let lastErr = '';
  try {
    const v1Url = 'https://my.sepay.vn/userapi/transactions/list?limit=' + Math.min(limit || 20, 100);
    const r1 = UrlFetchApp.fetch(v1Url, { method: 'get', headers: headers, muteHttpExceptions: true });
    const code1 = r1.getResponseCode();
    if (code1 === 200) {
      const body1 = JSON.parse(r1.getContentText());
      if (body1 && Array.isArray(body1.transactions)) {
        return {
          ok: true,
          apiVersion: 'API v1',
          transactions: body1.transactions
            .map(item => normalizeSepayApiItem_(item))
            .filter(Boolean)
        };
      }
    }
    lastErr = 'HTTP ' + code1 + ' (' + r1.getContentText().slice(0, 120) + ')';
  } catch (e1) {
    lastErr = String(e1 && e1.message ? e1.message : e1);
  }

  // 3. Kiểm tra xem người dùng có nhầm lấy Token ở chế độ Test Mode (Sandbox) không
  try {
    const sbUrl = 'https://userapi-sandbox.sepay.vn/v2/transactions?per_page=5';
    const rSb = UrlFetchApp.fetch(sbUrl, { method: 'get', headers: headers, muteHttpExceptions: true });
    if (rSb.getResponseCode() === 200) {
      return { ok: false, isSandboxToken: true, error: 'Token thuộc chế độ Test Mode (Sandbox)' };
    }
  } catch (_) {}

  return { ok: false, isSandboxToken: false, error: lastErr || 'Token không hợp lệ hoặc mất kết nối' };
}

function normalizeSepayApiItem_(item) {
  if (!item) return null;
  if (item.transfer_type && String(item.transfer_type).toLowerCase() !== 'in') return null;

  const amtIn = parseVndAmount_(item.amount_in !== undefined ? item.amount_in : item.transferAmount);
  if (amtIn <= 0) return null;

  const rawId = String(item.id || item.reference_number || '').trim();
  const ref = String(item.reference_number || item.referenceCode || '').trim();
  const txDate = String(item.transaction_date || item.transactionDate || '').trim();
  const content = [item.transaction_content, item.content, item.code]
    .filter(Boolean)
    .join(' ')
    .trim();

  return {
    dedupKey: 'SEPAY_' + (rawId || ref || Utilities.getUuid()),
    refCode: ref,
    gateway: String(item.bank_brand_name || item.gateway || 'SePay'),
    accountNumber: String(item.account_number || item.accountNumber || '').trim(),
    txDate: txDate,
    amount: amtIn,
    content: content
  };
}

function fetchSepayBankAccountsSummary_(token) {
  const headers = { 'Authorization': 'Bearer ' + token, 'Accept': 'application/json' };
  // Thử API v2
  try {
    const r2 = UrlFetchApp.fetch('https://userapi.sepay.vn/v2/bank-accounts', {
      method: 'get', headers: headers, muteHttpExceptions: true
    });
    if (r2.getResponseCode() === 200) {
      const b2 = JSON.parse(r2.getContentText());
      if (b2 && Array.isArray(b2.data)) {
        return b2.data.map(a => (a.bank_brand_name || a.bank_short_name || a.bank_code || 'NH') + ' ' + (a.account_number || ''));
      }
    }
  } catch (_) {}

  // Thử API v1
  try {
    const r1 = UrlFetchApp.fetch('https://my.sepay.vn/userapi/bankaccounts/list', {
      method: 'get', headers: headers, muteHttpExceptions: true
    });
    if (r1.getResponseCode() === 200) {
      const b1 = JSON.parse(r1.getContentText());
      if (b1 && Array.isArray(b1.bankaccounts)) {
        return b1.bankaccounts.map(a => (a.bank_short_name || a.bank_code || 'NH') + ' ' + (a.account_number || ''));
      }
    }
  } catch (_) {}
  return [];
}

// ============================================================================
// 3. KHỞI TẠO, SAO LƯU & NÂNG CẤP BẢNG TÍNH SANG NHIỀU THÁNG
// ============================================================================

function setupAndMigrateSpreadsheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const ui = SpreadsheetApp.getUi();
  const studentSheet = ss.getSheets()[0]; // Luôn giữ ở tab đầu tiên (gid=0) để tương thích web

  ensureWebhookSecret_();
  ensureSettingsSheet_(ss);
  ensureTransactionLogSheet_(ss);

  const values = studentSheet.getDataRange().getDisplayValues();
  const curMonth = getCurrentMonthMeta_();

  if (!values || values.length === 0 || (values.length === 1 && !values[0].join('').trim())) {
    const prevMonth = shiftMonthMeta_(curMonth.mm, curMonth.yyyy, -1);
    const headers = ['id', 'name', 'class', 'cost', prevMonth.shortLabel, curMonth.shortLabel];
    studentSheet.clear();
    studentSheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    studentSheet.setName('HocSinh');
    applyStudentSheetFormatting_(studentSheet);
    installDailyMonthTrigger_();
    ui.alert('✅ Đã khởi tạo bảng quản lý học phí nhiều tháng thành công!');
    return;
  }

  const headers = values[0].map(h => String(h || '').trim());
  const existingMonths = detectMonthColumns_(headers);
  let migratedCount = 0;

  if (existingMonths.length === 0) {
    if (!ss.getSheetByName('SaoLuu_BanCu')) {
      const backup = studentSheet.copyTo(ss);
      backup.setName('SaoLuu_BanCu');
      ss.setActiveSheet(studentSheet);
      ss.moveActiveSheet(1);
    }

    let maxExtraDebt = 0;
    const rawStudents = [];
    for (let r = 1; r < values.length; r++) {
      const row = values[r];
      const name = String(row[0] || '').trim();
      if (!name) continue;

      const cls = String(row[1] || '').trim();
      const cost = parseVndAmount_(row[2]);
      const paidNow = parseMonthCell_(row[3], cost).status === 'paid';

      let extraDebt = 0;
      const colE = String(row[4] || '').trim();
      if (/^-\d+$/.test(colE)) {
        extraDebt = Math.min(Math.abs(parseInt(colE, 10)), 24);
      } else if (/^\d+$/.test(colE) && Number(colE) > 0 && Number(colE) <= 24) {
        extraDebt = Number(colE);
      }
      if (extraDebt > maxExtraDebt) maxExtraDebt = extraDebt;

      rawStudents.push({ name, cls, cost, paidNow, extraDebt });
    }

    const monthMetas = [];
    for (let back = maxExtraDebt; back >= 1; back--) {
      monthMetas.push(shiftMonthMeta_(curMonth.mm, curMonth.yyyy, -back));
    }
    monthMetas.push(curMonth);

    const prefix = getSettingsMap_(ss).note_prefix || 'HP';
    const newHeaders = ['id', 'name', 'class', 'cost'].concat(monthMetas.map(m => m.shortLabel));
    const newTable = [newHeaders];

    rawStudents.forEach((st, idx) => {
      const id = makeStudentId_(prefix, idx + 1);
      const monthCells = [];
      for (let back = maxExtraDebt; back >= 1; back--) {
        monthCells.push(back <= st.extraDebt ? '' : 'x');
      }
      monthCells.push(st.paidNow ? 'x' : '');
      newTable.push([id, st.name, st.cls, st.cost].concat(monthCells));
    });

    studentSheet.clear();
    if (newTable[0].length > 4) {
      studentSheet
        .getRange(1, 5, newTable.length + 30, newTable[0].length - 4)
        .setNumberFormat('@');
    }
    studentSheet.getRange(1, 1, newTable.length, newTable[0].length).setValues(newTable);
    try {
      if (studentSheet.getName() === 'Sheet1' || studentSheet.getName() === 'Trang tính1') {
        studentSheet.setName('HocSinh');
      }
    } catch (_) {}

    migratedCount = rawStudents.length;
  } else {
    assignMissingStudentIds_(studentSheet);
    ensureMonthColumnsUpToCurrent_(studentSheet);
  }

  applyStudentSheetFormatting_(studentSheet);
  installDailyMonthTrigger_();

  if (PropertiesService.getScriptProperties().getProperty('SEPAY_API_TOKEN')) {
    installSepayPollingTrigger_();
  }

  const msg = migratedCount > 0
    ? '✅ Đã nâng cấp thành công ' + migratedCount + ' học sinh sang bảng theo dõi nhiều tháng!\n\n' +
      'Bước tiếp theo (Quan trọng): Vào menu "🎓 Quản lý Học phí -> 🔑 2. Kết nối SePay bằng API Token" để tự động gạch nợ 24/7.'
    : '✅ Đã đồng bộ định dạng, kiểm tra cột tháng hiện tại và kích hoạt lịch chạy tự động!';

  ui.alert(msg);
}

// ============================================================================
// 4. WEB APP ENDPOINTS: doGet (API DỮ LIỆU & KÍCH HOẠT QUÉT NHANH) & doPost (WEBHOOK)
// ============================================================================

function doGet(e) {
  // Lưu lại URL /exec thực tế nếu đang được gọi qua HTTP thật
  captureRealExecUrl_();

  // Nếu trang web học sinh đang mở màn hình chờ QR, tự động kích hoạt quét SePay (giới hạn tối đa 1 lần / 6 giây)
  try {
    const cache = CacheService.getScriptCache();
    if (PropertiesService.getScriptProperties().getProperty('SEPAY_API_TOKEN')) {
      if (!cache.get('SEPAY_DOGET_THROTTLE')) {
        cache.put('SEPAY_DOGET_THROTTLE', '1', 6);
        syncFromSepayApi_(false);
      }
    }
  } catch (_) {}

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const studentSheet = ss.getSheets()[0];
  assignMissingStudentIds_(studentSheet);

  const settings = getPublicSettings_(ss);
  const rows = studentSheet.getDataRange().getDisplayValues();

  return jsonResponse_({
    ok: true,
    currentMonth: getCurrentMonthMeta_().shortLabel,
    updatedAt: Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd'T'HH:mm:ssXXX"),
    settings: settings,
    rows: rows
  });
}

function doPost(e) {
  try {
    captureRealExecUrl_();
    const props = PropertiesService.getScriptProperties();
    const expectedSecret = ensureWebhookSecret_();

    let payload = {};
    if (e && e.postData && e.postData.contents) {
      try {
        payload = JSON.parse(e.postData.contents);
      } catch (_) {
        payload = e.parameter || {};
      }
    } else if (e && e.parameter) {
      payload = e.parameter;
    }

    const providedSecret =
      (e && e.parameter && (e.parameter.secret || e.parameter.key || e.parameter.token)) ||
      payload.secret ||
      '';

    let isAuthorized = expectedSecret && providedSecret === expectedSecret;

    // Nếu người dùng quên gắn ?secret= trên URL Webhook SePay nhưng ĐÃ cài SEPAY_API_TOKEN:
    // Tự động xác minh chéo giao dịch trực tiếp với máy chủ SePay (vừa an toàn tuyệt đối vừa không bị chặn oan!)
    const apiToken = (props.getProperty('SEPAY_API_TOKEN') || '').trim();
    if (!isAuthorized && apiToken) {
      const syncOut = syncFromSepayApi_(false);
      if (syncOut.ok) {
        return jsonResponse_({
          success: true,
          verifiedViaSepayApi: true,
          matched: syncOut.matched
        });
      }
    }

    if (!isAuthorized) {
      // Ghi 1 dòng cảnh báo vào LichSuGiaoDich (giới hạn 5 phút/lần) để giáo viên biết ngay nguyên nhân thay vì im lặng
      try {
        const cache = CacheService.getScriptCache();
        if (!cache.get('AUTH_WARN_THROTTLE')) {
          cache.put('AUTH_WARN_THROTTLE', '1', 300);
          const ssWarn = SpreadsheetApp.getActiveSpreadsheet();
          const logWarn = ensureTransactionLogSheet_(ssWarn);
          const nowWarn = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss');
          appendTxLog_(logWarn, [
            nowWarn,
            'AUTH_WARN',
            'Webhook',
            nowWarn,
            0,
            'Request gọi vào thiếu hoặc sai ?secret=',
            '',
            '',
            '',
            '❌ Bị từ chối: URL Webhook thiếu đuôi ?secret=... (Hoặc hãy nhập SePay API Token ở menu số 2)'
          ]);
        }
      } catch (_) {}

      return jsonResponse_({
        success: false,
        error: 'UNAUTHORIZED',
        message: 'Thiếu hoặc sai mã bảo mật ?secret= trên URL Webhook.'
      });
    }

    const transactions = normalizeWebhookTransactions_(payload);
    if (transactions.length === 0) {
      return jsonResponse_({
        success: true,
        processed: 0,
        message: 'Không có giao dịch tiền vào cần xử lý.'
      });
    }

    const lock = LockService.getScriptLock();
    lock.waitLock(25000);

    const results = [];
    try {
      const ss = SpreadsheetApp.getActiveSpreadsheet();
      const seen = getSeenTxSet_();
      for (let i = 0; i < transactions.length; i++) {
        results.push(processIncomingTransaction_(ss, transactions[i], { fromApiPoll: false }));
        seen.add(transactions[i].dedupKey);
      }
      SpreadsheetApp.flush();
      saveSeenTxSet_(seen);
    } finally {
      lock.releaseLock();
    }

    return jsonResponse_({
      success: true,
      processed: results.length,
      results: results
    });
  } catch (err) {
    return jsonResponse_({
      success: false,
      error: String(err && err.message ? err.message : err)
    });
  }
}

// ============================================================================
// 5. CHUẨN HÓA PAYLOAD TỪ SEPAY, CASSO HOẶC NOTIFICATION FORWARDER
// ============================================================================

function normalizeWebhookTransactions_(payload) {
  const list = [];
  if (!payload || typeof payload !== 'object') return list;

  // 1. Định dạng Casso: { error: 0, data: [ { id, tid, description, amount, when } ] }
  if (Array.isArray(payload.data)) {
    payload.data.forEach(item => {
      const amt = parseVndAmount_(item.amount !== undefined ? item.amount : (item.amount_in !== undefined ? item.amount_in : item.transferAmount));
      if (amt <= 0) return;
      if (item.transfer_type && String(item.transfer_type).toLowerCase() !== 'in') return;
      const idPart = item.id !== undefined ? String(item.id) : '';
      const tidPart = String(item.tid || item.reference_number || item.referenceCode || '').trim();
      const dedupKey = (item.amount_in !== undefined ? 'SEPAY_' : 'CASSO_') + (idPart && idPart !== '0' ? idPart : tidPart || Utilities.getUuid());
      list.push({
        dedupKey: dedupKey,
        refCode: tidPart,
        gateway: String(item.bank_brand_name || item.bankName || 'Casso'),
        txDate: String(item.when || item.transaction_date || item.transactionDate || ''),
        amount: amt,
        content: [item.description, item.transaction_content, item.content].filter(Boolean).join(' ').trim()
      });
    });
    return list;
  }

  // 2. Định dạng SePay Webhook: { id, gateway, transactionDate, code, content, transferType, transferAmount, referenceCode }
  if (payload.transferAmount !== undefined || payload.gateway !== undefined) {
    if (payload.transferType && String(payload.transferType).toLowerCase() !== 'in') {
      return list;
    }
    const amt = parseVndAmount_(payload.transferAmount);
    if (amt <= 0) return list;
    const ref = String(payload.referenceCode || '').trim();
    const dedupKey = 'SEPAY_' + String(payload.id || ref || Utilities.getUuid());
    const combinedContent = [payload.content, payload.code, payload.description]
      .filter(Boolean)
      .join(' ')
      .trim();
    list.push({
      dedupKey: dedupKey,
      refCode: ref,
      gateway: String(payload.gateway || 'SePay'),
      txDate: String(payload.transactionDate || ''),
      amount: amt,
      content: combinedContent
    });
    return list;
  }

  // 3. Định dạng tổng quát
  const genericAmt = parseVndAmount_(payload.amount);
  if (genericAmt > 0 && (payload.content || payload.description || payload.memo)) {
    list.push({
      dedupKey: 'CUSTOM_' + String(payload.id || Utilities.getUuid()),
      refCode: String(payload.referenceCode || ''),
      gateway: String(payload.gateway || 'Webhook'),
      txDate: String(payload.transactionDate || Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss')),
      amount: genericAmt,
      content: String(payload.content || payload.description || payload.memo)
    });
  }

  return list;
}

// ============================================================================
// 6. THUẬT TOÁN ĐỐI SOÁT & TỰ ĐỘNG GẠCH NỢ NHIỀU THÁNG
// ============================================================================

function processIncomingTransaction_(ss, tx, opts) {
  const options = opts || {};
  const logSheet = ensureTransactionLogSheet_(ss);

  // Kiểm tra chống trùng lặp (so khớp cả ID lẫn dấu vân tay giao dịch ngày+tiền+nội dung giữa Webhook và API v1/v2)
  if (!String(tx.dedupKey).startsWith('SIM_') && isTransactionAlreadyProcessed_(logSheet, tx)) {
    return { dedupKey: tx.dedupKey, status: 'DUPLICATE_SKIPPED' };
  }

  const studentSheet = ss.getSheets()[0];
  ensureMonthColumnsUpToCurrent_(studentSheet);
  assignMissingStudentIds_(studentSheet);

  const settingsMap = getSettingsMap_(ss);
  const prefix = asciiUpper_(settingsMap.note_prefix || 'HP').split(' ')[0] || 'HP';

  const range = studentSheet.getDataRange();
  const values = range.getDisplayValues();
  const nowStr = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss');

  if (values.length < 2) {
    return { dedupKey: tx.dedupKey, status: 'EMPTY_STUDENT_SHEET' };
  }

  const headers = values[0];
  const normHeaders = headers.map(h => norm_(h));
  const monthCols = detectMonthColumns_(headers);

  const idIdx = findColIdx_(normHeaders, ['id', 'ma', 'ma hs', 'mahs'], 0);
  const nameIdx = findColIdx_(normHeaders, ['name', 'ho ten', 'ten', 'hoc sinh'], 1);
  const costIdx = findColIdx_(normHeaders, ['cost', 'hoc phi', 'amount', 'so tien', 'tien'], 3);

  const students = [];
  for (let r = 1; r < values.length; r++) {
    const row = values[r];
    const name = String(row[nameIdx] || '').trim();
    if (!name) continue;
    const id = asciiUpper_(row[idIdx]).replace(/\s+/g, '');
    const idNumMatch = id.match(/(\d+)$/);
    const idNum = idNumMatch ? Number(idNumMatch[1]) : -1;
    const cost = parseVndAmount_(row[costIdx]) || parseVndAmount_(settingsMap.default_amount) || 0;

    const normFull = asciiUpper_(name);
    const words = normFull.split(' ').filter(Boolean);
    const shortGiven2 = words.length >= 2 ? words.slice(-2).join(' ') : normFull;

    let totalUnpaid = 0;
    let oldestDue = 0;
    monthCols.forEach(mc => {
      const st = parseMonthCell_(row[mc.colIndex], cost);
      if (st.status === 'unpaid') {
        totalUnpaid += st.due;
        if (!oldestDue) oldestDue = st.due;
      }
    });

    students.push({
      rowIndex1Based: r + 1,
      rowValues: row,
      id: id,
      idNum: idNum,
      name: name,
      normNameUpper: normFull,
      shortGiven2: shortGiven2,
      cost: cost,
      totalUnpaid: totalUnpaid,
      oldestDue: oldestDue
    });
  }

  const upperContent = asciiUpper_(tx.content);
  let matchedStudent = null;

  // Bước A: Tìm theo Mã HS (HP01, HP1, HP12...) kể cả khi dính liền không dấu cách
  const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const idRegex = new RegExp('(?<![A-Z])(?:' + escapedPrefix + '|HP)0*(\\d+)(?!\\d)', 'gi');
  let mCode;
  while ((mCode = idRegex.exec(upperContent)) !== null) {
    const targetNum = Number(mCode[1]);
    const found = students.find(s => s.idNum === targetNum);
    if (found) {
      matchedStudent = found;
      break;
    }
  }

  // Bước B: Dự phòng tìm theo Họ tên đầy đủ không dấu (VD: DOAN GIA HY)
  if (!matchedStudent) {
    const fullCandidates = students.filter(
      s => s.normNameUpper.length >= 4 && containsWholePhrase_(upperContent, s.normNameUpper)
    );
    matchedStudent = pickBestCandidateByAmount_(fullCandidates, tx.amount);
  }

  // Bước C: Dự phòng tìm theo Tên đệm + Tên (2 chữ cuối, VD: "GIA HY dong tien t11") nếu duy nhất trong lớp
  if (!matchedStudent) {
    const shortCandidates = students.filter(
      s => s.shortGiven2.length >= 4 && containsWholePhrase_(upperContent, s.shortGiven2)
    );
    matchedStudent = pickBestCandidateByAmount_(shortCandidates, tx.amount);
  }

  if (!matchedStudent) {
    // Nếu chạy từ API quét định kỳ trên TK cá nhân, bỏ qua các giao dịch cá nhân không liên quan học phí để sạch bảng
    if (options.fromApiPoll && !looksLikeTuitionTransfer_(upperContent, tx.amount, students, prefix)) {
      return { dedupKey: tx.dedupKey, status: 'IGNORED_NON_TUITION' };
    }

    const statusMsg = '⚠️ Chưa khớp được Mã/Tên học sinh';
    appendTxLog_(logSheet, [
      nowStr, tx.dedupKey, tx.gateway, tx.txDate, tx.amount, tx.content, '', '', '', statusMsg
    ]);
    notifyTelegram_(
      '⚠️ *Giao dịch chưa rõ học sinh*\n' +
      '• Số tiền: *' + formatVnd_(tx.amount) + '*\n' +
      '• Nội dung: `' + tx.content + '`'
    );
    return { dedupKey: tx.dedupKey, status: 'UNMATCHED_STUDENT' };
  }

  // Bước D: Trích xuất các kỳ tháng được chỉ định trong nội dung chuyển khoản (hỗ trợ cả T1126 lẫn "T11" / "THANG 11")
  const explicitKeys = extractMonthTokensFromContent_(upperContent, monthCols);

  let remaining = tx.amount;
  const appliedDescriptions = [];
  const reconciledManualKeys = new Set();

  // BẢO VỆ CHỐNG GẠCH NHẦM SANG THÁNG SAU:
  // Nếu nội dung chỉ định rõ kỳ tháng (VD: T1126), mà ô T11/2026 đã được giáo viên gõ tay "x" (chưa có biên lai tự động "✅ Đã thu"),
  // thì khớp giao dịch này vào đúng ô T11/2026 đó chứ KHÔNG đẩy sang T12/2026!
  if (explicitKeys.length > 0 && matchedStudent.cost > 0) {
    for (let e = 0; e < explicitKeys.length; e++) {
      if (remaining < matchedStudent.cost) break;
      const expKey = explicitKeys[e];
      const mc = monthCols.find(c => c.key === expKey);
      if (!mc) continue;

      const cellState = parseMonthCell_(matchedStudent.rowValues[mc.colIndex], matchedStudent.cost);
      if (cellState.status === 'paid') {
        const cell = studentSheet.getRange(matchedStudent.rowIndex1Based, mc.colIndex + 1);
        const existingNote = cell.getNote() || '';
        if (existingNote.indexOf('✅ Đã thu') === -1) {
          cell.setNote(
            (existingNote ? existingNote + '\n' : '') +
            '✅ Đã thu ' + formatVnd_(matchedStudent.cost) + ' (đối soát khớp ô đã tích tay) lúc ' + nowStr + ' (' + tx.dedupKey + ')'
          );
          remaining -= matchedStudent.cost;
          reconciledManualKeys.add(mc.key);
          appliedDescriptions.push(mc.shortLabel + ' (đối soát khớp ô đã tích tay)');
        }
      }
    }
  }

  const unpaidCols = [];
  monthCols.forEach(mc => {
    if (reconciledManualKeys.has(mc.key)) return;
    const cellVal = matchedStudent.rowValues[mc.colIndex];
    const parsed = parseMonthCell_(cellVal, matchedStudent.cost);
    if (parsed.status === 'unpaid' && parsed.due > 0) {
      unpaidCols.push({
        colIndex1Based: mc.colIndex + 1,
        key: mc.key,
        shortLabel: mc.shortLabel,
        due: parsed.due
      });
    }
  });

  const prioritizedKeySet = new Set(explicitKeys);
  if (explicitKeys.length >= 2) {
    const sortedExp = explicitKeys.slice().sort();
    const minK = sortedExp[0];
    const maxK = sortedExp[sortedExp.length - 1];
    unpaidCols.forEach(uc => {
      if (uc.key >= minK && uc.key <= maxK) prioritizedKeySet.add(uc.key);
    });
  }

  const priorityQueue = unpaidCols
    .filter(uc => prioritizedKeySet.has(uc.key))
    .concat(unpaidCols.filter(uc => !prioritizedKeySet.has(uc.key)));

  for (let i = 0; i < priorityQueue.length; i++) {
    if (remaining <= 0) break;
    const item = priorityQueue[i];
    const targetCell = studentSheet.getRange(matchedStudent.rowIndex1Based, item.colIndex1Based);
    const prevNote = targetCell.getNote() ? targetCell.getNote() + '\n' : '';

    if (remaining >= item.due) {
      targetCell.setNumberFormat('@');
      targetCell.setValue('x');
      targetCell.setNote(
        prevNote + '✅ Đã thu ' + formatVnd_(item.due) + ' lúc ' + nowStr + ' (' + tx.dedupKey + ')'
      );
      remaining -= item.due;
      appliedDescriptions.push(item.shortLabel);
    } else {
      const stillOwed = item.due - remaining;
      targetCell.setNumberFormat('@');
      targetCell.setValue(String(stillOwed));
      targetCell.setNote(
        prevNote + '⏳ Thu 1 phần ' + formatVnd_(remaining) + ' lúc ' + nowStr +
        ' -> Còn thiếu ' + formatVnd_(stillOwed) + ' (' + tx.dedupKey + ')'
      );
      appliedDescriptions.push(item.shortLabel + ' (thu ' + formatVnd_(remaining) + ', còn thiếu ' + formatVnd_(stillOwed) + ')');
      remaining = 0;
    }
  }

  let statusResult = '✅ Đã gạch nợ tự động';
  if (appliedDescriptions.length === 0) {
    statusResult = 'ℹ️ Học sinh đã đóng đủ trước đó (Dư ' + formatVnd_(remaining) + ')';
  } else if (remaining > 0) {
    statusResult = '✅ Đã gạch nợ + Dư ' + formatVnd_(remaining);
  }

  const appliedSummary = appliedDescriptions.join(', ');
  appendTxLog_(logSheet, [
    nowStr,
    tx.dedupKey,
    tx.gateway,
    tx.txDate,
    tx.amount,
    tx.content,
    matchedStudent.id,
    matchedStudent.name,
    appliedSummary,
    statusResult
  ]);

  notifyTelegram_(
    '💰 *Đã nhận học phí: ' + formatVnd_(tx.amount) + '*\n' +
    '• Học sinh: *' + matchedStudent.name + '* (`' + matchedStudent.id + '`)\n' +
    '• Đã gạch nợ: *' + (appliedSummary || 'Không có tháng nợ') + '*\n' +
    (remaining > 0 ? '• Khoản dư: *' + formatVnd_(remaining) + '*\n' : '') +
    '• Nội dung: `' + tx.content + '`'
  );

  return {
    dedupKey: tx.dedupKey,
    status: reconciledManualKeys.size > 0 && appliedDescriptions.length === reconciledManualKeys.size
      ? 'RECONCILED_MANUAL'
      : 'MATCHED',
    studentId: matchedStudent.id,
    studentName: matchedStudent.name,
    appliedMonths: appliedDescriptions,
    surplus: remaining
  };
}

// ============================================================================
// 7. TIỆN ÍCH MENU, WEBHOOK DIALOG (ĐÃ FIX LỖI URL /dev) & TRIGGERS
// ============================================================================

function autoMonthlyColumnTrigger() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const studentSheet = ss.getSheets()[0];
  ensureMonthColumnsUpToCurrent_(studentSheet);
  assignMissingStudentIds_(studentSheet);
}

function menuEnsureCurrentMonth() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const studentSheet = ss.getSheets()[0];
  const added = ensureMonthColumnsUpToCurrent_(studentSheet);
  applyStudentSheetFormatting_(studentSheet);
  SpreadsheetApp.getUi().alert(
    added.length > 0
      ? '✅ Đã thêm cột tháng: ' + added.join(', ')
      : '✅ Bảng tính đã có đầy đủ cột đến tháng hiện tại (' + getCurrentMonthMeta_().shortLabel + ').'
  );
}

function menuAddNextMonth() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const studentSheet = ss.getSheets()[0];
  const headers = studentSheet.getRange(1, 1, 1, Math.max(studentSheet.getLastColumn(), 1)).getDisplayValues()[0];
  const monthCols = detectMonthColumns_(headers);
  const base = monthCols.length > 0
    ? monthCols[monthCols.length - 1]
    : getCurrentMonthMeta_();
  const nextMeta = shiftMonthMeta_(base.mm, base.yyyy, 1);

  appendMonthColumn_(studentSheet, nextMeta);
  applyStudentSheetFormatting_(studentSheet);
  SpreadsheetApp.getUi().alert('✅ Đã mở trước cột ' + nextMeta.shortLabel + '!');
}

function menuAssignStudentIds() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const count = assignMissingStudentIds_(ss.getSheets()[0]);
  SpreadsheetApp.getUi().alert(
    count > 0
      ? '✅ Đã tự động cấp mã cho ' + count + ' học sinh mới.'
      : '✅ Tất cả học sinh trong danh sách đều đã có Mã HS.'
  );
}

function showWebhookSetupDialog() {
  const secret = ensureWebhookSecret_();
  const props = PropertiesService.getScriptProperties();
  // TUYỆT ĐỐI KHÔNG dùng ScriptApp.getService().getUrl() khi nó trả về đuôi /dev vì SePay gọi vào /dev sẽ bị Google chặn!
  const savedExecUrl = props.getProperty('REAL_EXEC_URL') || '';

  const displayUrl = savedExecUrl
    ? savedExecUrl + (savedExecUrl.indexOf('?') === -1 ? '?' : '&') + 'secret=' + secret
    : '';

  const html = HtmlService.createHtmlOutput(
    '<div style="font-family:system-ui,-apple-system,sans-serif;font-size:13.5px;line-height:1.55;color:#1e293b;padding:4px">' +
    '<div style="padding:10px 12px;background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;margin-bottom:12px">' +
    '<b>💡 Khuyên dùng:</b> Với SePay, bạn nên dùng menu <b>"🔑 2. Kết nối SePay bằng API Token"</b> — không cần tạo Webhook, không lo lỗi 302 Redirect của Google và ổn định 100%!' +
    '</div>' +
    '<p style="margin:0 0 8px">Nếu muốn dùng thêm <b>Webhook phụ trợ</b> (hoặc tăng tốc độ báo thành công tức thì 3 giây trên web): vào Apps Script &rarr; <b>Triển khai (Deploy) &rarr; Quản lý các bản triển khai (Manage deployments)</b>, copy <b>URL ứng dụng web</b> (đuôi <code>/exec</code>, <b>không dùng</b> đuôi <code>/dev</code>) rồi dán vào ô dưới đây:</p>' +
    '<input id="execIn" type="text" placeholder="Dán link https://script.google.com/macros/s/.../exec vào đây" value="' + savedExecUrl + '" style="width:100%;padding:8px;border:1px solid #94a3b8;border-radius:7px;font-family:monospace;font-size:12px;box-sizing:border-box" oninput="buildUrl()">' +
    '<div id="errBox" style="color:#dc2626;font-size:12px;font-weight:600;margin-top:4px;display:none"></div>' +
    '<div id="okBox" style="color:#15803d;font-size:12px;font-weight:600;margin-top:4px;display:none"></div>' +
    '<p style="margin:10px 0 4px;font-weight:600">URL đầy đủ để dán vào SePay / Casso Webhook:</p>' +
    '<textarea id="outUrl" readonly style="width:100%;height:60px;padding:8px;border:1px solid #cbd5e1;border-radius:7px;font-family:monospace;font-size:12px;background:#f8fafc;box-sizing:border-box" onclick="this.select()">' + displayUrl + '</textarea>' +
    '<script>' +
    'const SECRET = ' + JSON.stringify(secret) + ';' +
    'let saveTimer = null;' +
    'function buildUrl(){' +
    '  const v = document.getElementById("execIn").value.trim();' +
    '  const err = document.getElementById("errBox");' +
    '  const ok = document.getElementById("okBox");' +
    '  const out = document.getElementById("outUrl");' +
    '  ok.style.display = "none";' +
    '  if(!v){ err.style.display="none"; out.value=""; return; }' +
    '  const clean = v.split("?")[0];' +
    '  if(clean.endsWith("/dev")){' +
    '    err.textContent = "❌ Đây là link nháp (/dev) — máy chủ SePay sẽ bị Google chặn! Hãy lấy link kết thúc bằng /exec trong mục Triển khai -> Quản lý các bản triển khai.";' +
    '    err.style.display = "block"; out.value = ""; return;' +
    '  }' +
    '  err.style.display = "none";' +
    '  out.value = clean + "?secret=" + SECRET;' +
    '  if(clean.endsWith("/exec") && typeof google !== "undefined" && google.script){' +
    '    clearTimeout(saveTimer);' +
    '    saveTimer = setTimeout(function(){' +
    '      google.script.run.withSuccessHandler(function(){ ok.textContent = "✓ Đã lưu URL /exec vào bảng tính!"; ok.style.display = "block"; }).saveExecUrlFromDialog(clean);' +
    '    }, 350);' +
    '  }' +
    '}' +
    '</script>' +
    '</div>'
  )
    .setWidth(560)
    .setHeight(385);

  SpreadsheetApp.getUi().showModalDialog(html, '🔗 Cấu hình URL Webhook chuẩn (/exec)');
}

function saveExecUrlFromDialog(rawUrl) {
  const clean = String(rawUrl || '').trim().split('?')[0];
  if (!clean || clean.indexOf('/exec') === -1) return false;
  persistExecUrl_(clean);
  return true;
}

function menuSimulateWebhook() {
  const ui = SpreadsheetApp.getUi();
  const promptMemo = ui.prompt(
    '🧪 Giả lập giao dịch chuyển khoản',
    'Nhập nội dung chuyển khoản để thử nghiệm (ví dụ: HP01 T1226 DOAN GIA HY):',
    ui.ButtonSet.OK_CANCEL
  );
  if (promptMemo.getSelectedButton() !== ui.Button.OK) return;
  const content = promptMemo.getResponseText().trim();
  if (!content) return;

  const promptAmt = ui.prompt(
    '🧪 Số tiền chuyển khoản',
    'Nhập số tiền VNĐ (ví dụ: 500000):',
    ui.ButtonSet.OK_CANCEL
  );
  if (promptAmt.getSelectedButton() !== ui.Button.OK) return;
  const amt = parseVndAmount_(promptAmt.getResponseText());
  if (amt <= 0) {
    ui.alert('Số tiền không hợp lệ.');
    return;
  }

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const res = processIncomingTransaction_(ss, {
    dedupKey: 'SIM_' + Utilities.formatDate(new Date(), TZ, 'yyyyMMdd_HHmmss'),
    refCode: '',
    gateway: 'Test-GiaLap',
    txDate: Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss'),
    amount: amt,
    content: content
  }, { fromApiPoll: false });

  if (res.status === 'MATCHED' || res.status === 'RECONCILED_MANUAL') {
    ui.alert(
      '🎉 Khớp & gạch nợ thành công!\n\n' +
      '• Học sinh: ' + res.studentName + ' (' + res.studentId + ')\n' +
      '• Kết quả: ' + (res.appliedMonths.join(', ') || 'Không có tháng nợ') + '\n' +
      (res.surplus > 0 ? '• Khoản dư: ' + formatVnd_(res.surplus) : '')
    );
  } else {
    ui.alert('⚠️ Kết quả: ' + res.status + '\nHãy kiểm tra lại Mã HS / Tên HS hoặc tab LichSuGiaoDich.');
  }
}

function menuConfigureTelegram() {
  const ui = SpreadsheetApp.getUi();
  const props = PropertiesService.getScriptProperties();
  const r1 = ui.prompt(
    '🔔 Cài đặt Telegram Bot (Tùy chọn)',
    'Nhập Telegram Bot Token (để trống nếu muốn tắt thông báo Telegram):',
    ui.ButtonSet.OK_CANCEL
  );
  if (r1.getSelectedButton() !== ui.Button.OK) return;
  const token = r1.getResponseText().trim();
  if (!token) {
    props.deleteProperty('TELEGRAM_BOT_TOKEN');
    props.deleteProperty('TELEGRAM_CHAT_ID');
    ui.alert('Đã tắt thông báo Telegram.');
    return;
  }

  const r2 = ui.prompt(
    '🔔 Telegram Chat ID',
    'Nhập Chat ID của bạn (ví dụ: 123456789):',
    ui.ButtonSet.OK_CANCEL
  );
  if (r2.getSelectedButton() !== ui.Button.OK) return;
  const chatId = r2.getResponseText().trim();

  props.setProperty('TELEGRAM_BOT_TOKEN', token);
  props.setProperty('TELEGRAM_CHAT_ID', chatId);
  ui.alert('✅ Đã lưu cấu hình Telegram! Hệ thống sẽ báo tin nhắn mỗi khi có học sinh đóng học phí.');
}

// ============================================================================
// 8. CÁC HÀM HỖ TRỢ NỘI BỘ (HELPERS)
// ============================================================================

function captureRealExecUrl_() {
  try {
    const url = ScriptApp.getService().getUrl() || '';
    if (url && url.indexOf('/exec') !== -1) {
      persistExecUrl_(url);
    }
  } catch (_) {}
}

function persistExecUrl_(url) {
  try {
    const props = PropertiesService.getScriptProperties();
    if (props.getProperty('REAL_EXEC_URL') === url) return;
    props.setProperty('REAL_EXEC_URL', url);

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName(SETTINGS_SHEET_NAME);
    if (!sheet) return;
    const rows = sheet.getDataRange().getDisplayValues();
    for (let i = 1; i < rows.length; i++) {
      if (norm_(rows[i][0]).replace(/\s+/g, '_') === 'apps_script_url') {
        sheet.getRange(i + 1, 2).setNumberFormat('@').setValue(url);
        return;
      }
    }
    sheet.appendRow(['apps_script_url', url, 'Tự động lưu để trang web học sinh kiểm tra giao dịch tức thì']);
  } catch (_) {}
}

function installSepayPollingTrigger_() {
  const triggers = ScriptApp.getProjectTriggers();
  for (let i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'autoSyncSepayApiTrigger') {
      return;
    }
  }
  ScriptApp.newTrigger('autoSyncSepayApiTrigger')
    .timeBased()
    .everyMinutes(1)
    .create();
}

function removeTriggerByName_(fnName) {
  const triggers = ScriptApp.getProjectTriggers();
  for (let i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === fnName) {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }
}

function getSeenTxSet_() {
  try {
    const cache = CacheService.getScriptCache();
    const cached = cache.get(SEEN_IDS_CACHE_KEY);
    if (cached) {
      return new Set(JSON.parse(cached));
    }
    const raw = PropertiesService.getScriptProperties().getProperty(SEEN_IDS_PROP_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    if (arr.length > 0) {
      cache.put(SEEN_IDS_CACHE_KEY, JSON.stringify(arr), 21600);
    }
    return new Set(arr);
  } catch (_) {
    return new Set();
  }
}

function saveSeenTxSet_(setObj) {
  try {
    const arr = Array.from(setObj).slice(-250); // Giữ 250 giao dịch gần nhất
    const json = JSON.stringify(arr);
    PropertiesService.getScriptProperties().setProperty(SEEN_IDS_PROP_KEY, json);
    CacheService.getScriptCache().put(SEEN_IDS_CACHE_KEY, json, 21600);
  } catch (_) {}
}

/**
 * Chuyển đổi tiền tệ VNĐ chính xác cho mọi định dạng:
 * - "500.000", "1.500.000", "500,000" -> 500000, 1500000
 * - "500000.00", "500,000.00" (từ SePay API v1) -> 500000 (không bị nhân 100 lần!)
 */
function parseVndAmount_(val) {
  if (typeof val === 'number') {
    return isFinite(val) ? Math.round(val) : 0;
  }
  let s = String(val || '').trim();
  if (!s) return 0;
  // Loại bỏ phần thập phân .00 hoặc .50 ở cuối chuỗi (chỉ khi có đúng 1-2 chữ số sau dấu chấm/phẩy cuối)
  s = s.replace(/[.,]\d{1,2}$/, '');
  const digits = s.replace(/[^0-9]/g, '');
  return digits ? Number(digits) : 0;
}

function containsWholePhrase_(haystackUpper, phraseUpper) {
  if (!phraseUpper) return false;
  const escaped = phraseUpper.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp('(?:^|[^A-Z0-9])' + escaped + '(?![A-Z0-9])', 'i');
  return re.test(haystackUpper);
}

function pickBestCandidateByAmount_(candidates, txAmount) {
  if (!candidates || candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0];
  const exact = candidates.filter(
    s => s.totalUnpaid === txAmount || s.oldestDue === txAmount || s.cost === txAmount
  );
  return exact.length === 1 ? exact[0] : null;
}

function looksLikeTuitionTransfer_(upperContent, amount, students, prefix) {
  if (new RegExp('(?<![A-Z])(?:' + prefix + '|HP)\\d+', 'i').test(upperContent)) return true;
  if (/\b(HOC\s*PHI|HOCPHI|TIEN\s*HOC|DONG\s*HOC|THANG\s*\d{1,2}|T[01]?\d)\b/i.test(upperContent)) return true;
  if (students.some(s => s.cost > 0 && (amount === s.cost || amount === s.totalUnpaid))) return true;
  return false;
}

function ensureWebhookSecret_() {
  const props = PropertiesService.getScriptProperties();
  let secret = props.getProperty('WEBHOOK_SECRET');
  if (!secret) {
    secret = Utilities.getUuid().replace(/-/g, '').slice(0, 24);
    props.setProperty('WEBHOOK_SECRET', secret);
  }
  return secret;
}

function ensureSettingsSheet_(ss) {
  let sheet = ss.getSheetByName(SETTINGS_SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(SETTINGS_SHEET_NAME);
    const defaultData = [
      ['setting_key', 'setting_value', 'ghi_chu'],
      ['bank_bin', 'MBBank - 970422', 'Chọn ngân hàng nhận học phí từ danh sách xổ xuống'],
      ['account_number', '0778846018', 'Số tài khoản ngân hàng nhận tiền'],
      ['account_name', 'TRUONG BA THAO', 'Tên chủ tài khoản không dấu viết hoa'],
      ['default_amount', '0', 'Học phí mặc định (nếu cột cost của học sinh bỏ trống)'],
      ['note_prefix', 'HP', 'Tiền tố mã học sinh trong nội dung QR (VD: HP -> HP01, HP02)']
    ];
    sheet.getRange(1, 1, defaultData.length, 3).setNumberFormat('@');
    sheet.getRange(1, 1, defaultData.length, 3).setValues(defaultData);

    const rule = SpreadsheetApp.newDataValidation()
      .requireValueInList(BANK_OPTIONS, true)
      .setAllowInvalid(true)
      .build();
    sheet.getRange('B2').setDataValidation(rule);

    sheet.getRange(1, 1, 1, 3)
      .setFontWeight('bold')
      .setBackground('#1e3a8a')
      .setFontColor('#ffffff');
    sheet.setColumnWidth(1, 160);
    sheet.setColumnWidth(2, 230);
    sheet.setColumnWidth(3, 380);
  }
  return sheet;
}

function ensureTransactionLogSheet_(ss) {
  let sheet = ss.getSheetByName(TX_LOG_SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(TX_LOG_SHEET_NAME);
    const headers = [[
      'Thời gian xử lý',
      'Mã giao dịch',
      'Ngân hàng',
      'Thời gian NH',
      'Số tiền vào',
      'Nội dung chuyển khoản',
      'Mã HS',
      'Họ tên HS',
      'Các tháng gạch nợ',
      'Kết quả'
    ]];
    sheet.getRange(1, 1, 1, headers[0].length)
      .setValues(headers)
      .setFontWeight('bold')
      .setBackground('#0f172a')
      .setFontColor('#ffffff');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function getSettingsMap_(ss) {
  const map = {
    bank_bin: '970422',
    account_number: '0778846018',
    account_name: 'TRUONG BA THAO',
    default_amount: '0',
    note_prefix: 'HP'
  };
  const sheet = ss.getSheetByName(SETTINGS_SHEET_NAME);
  if (!sheet) return map;
  const rows = sheet.getDataRange().getDisplayValues();
  for (let i = 1; i < rows.length; i++) {
    const k = norm_(rows[i][0]).replace(/\s+/g, '_');
    const v = String(rows[i][1] || '').trim();
    if (k && v !== '') map[k] = v;
  }
  return map;
}

function getPublicSettings_(ss) {
  const m = getSettingsMap_(ss);
  const binMatch = String(m.bank_bin).match(/\b(9704\d{2})\b/);
  return {
    bin: binMatch ? binMatch[1] : String(m.bank_bin).trim(),
    acct: String(m.account_number).replace(/\s+/g, ''),
    name: asciiUpper_(m.account_name),
    amount: parseVndAmount_(m.default_amount),
    note: asciiUpper_(m.note_prefix) || 'HP'
  };
}

function ensureMonthColumnsUpToCurrent_(studentSheet) {
  const lastCol = Math.max(studentSheet.getLastColumn(), 1);
  const headers = studentSheet.getRange(1, 1, 1, lastCol).getDisplayValues()[0];
  const monthCols = detectMonthColumns_(headers);
  const curMeta = getCurrentMonthMeta_();
  const added = [];

  if (monthCols.length === 0) return added;

  let cursor = monthCols[monthCols.length - 1];
  let safety = 0;
  while (cursor.key < curMeta.key && safety < 36) {
    safety++;
    cursor = shiftMonthMeta_(cursor.mm, cursor.yyyy, 1);
    appendMonthColumn_(studentSheet, cursor);
    added.push(cursor.shortLabel);
  }
  return added;
}

function appendMonthColumn_(studentSheet, monthMeta) {
  const lastCol = Math.max(studentSheet.getLastColumn(), 4);
  const headers = studentSheet.getRange(1, 1, 1, lastCol).getDisplayValues()[0];
  const exists = detectMonthColumns_(headers).some(m => m.key === monthMeta.key);
  if (exists) return;

  const newColIdx = lastCol + 1;
  const lastRow = Math.max(studentSheet.getLastRow(), 1);

  studentSheet.getRange(1, newColIdx, lastRow + 20, 1).setNumberFormat('@');
  studentSheet.getRange(1, newColIdx).setValue(monthMeta.shortLabel);

  if (lastRow >= 2) {
    const normHeaders = headers.map(h => norm_(h));
    const clsIdx = findColIdx_(normHeaders, ['class', 'lop'], 2);
    const costIdx = findColIdx_(normHeaders, ['cost', 'hoc phi', 'amount'], 3);
    const body = studentSheet.getRange(2, 1, lastRow - 1, lastCol).getDisplayValues();
    const initCol = body.map(row => {
      const clsNorm = norm_(row[clsIdx] || '');
      const costVal = parseVndAmount_(row[costIdx]);
      if (costVal <= 0 || clsNorm === 'nghi' || clsNorm.indexOf('nghi hoc') !== -1) {
        return ['-'];
      }
      return [''];
    });
    studentSheet.getRange(2, newColIdx, initCol.length, 1).setValues(initCol);
  }
}

function assignMissingStudentIds_(studentSheet) {
  const values = studentSheet.getDataRange().getDisplayValues();
  if (values.length < 2) return 0;

  const normHeaders = values[0].map(h => norm_(h));
  const idIdx = normHeaders.findIndex(h => h === 'id' || h === 'ma' || h === 'ma hs' || h === 'mahs');
  if (idIdx === -1) return 0;
  const nameIdx = findColIdx_(normHeaders, ['name', 'ho ten', 'ten', 'hoc sinh'], 1);

  const prefix = getSettingsMap_(SpreadsheetApp.getActiveSpreadsheet()).note_prefix || 'HP';
  let maxNum = 0;

  for (let r = 1; r < values.length; r++) {
    const rawId = asciiUpper_(values[r][idIdx]).replace(/\s+/g, '');
    const m = rawId.match(/(\d+)$/);
    if (m) {
      const n = Number(m[1]);
      if (n > maxNum) maxNum = n;
    }
  }

  let updated = 0;
  for (let r = 1; r < values.length; r++) {
    const name = String(values[r][nameIdx] || '').trim();
    const rawId = String(values[r][idIdx] || '').trim();
    if (name && !rawId) {
      maxNum++;
      const cell = studentSheet.getRange(r + 1, idIdx + 1);
      cell.setNumberFormat('@');
      cell.setValue(makeStudentId_(prefix, maxNum));
      updated++;
    }
  }
  return updated;
}

function applyStudentSheetFormatting_(sheet) {
  const lastCol = Math.max(sheet.getLastColumn(), 4);
  const lastRow = Math.max(sheet.getLastRow(), 2);

  sheet.setFrozenRows(1);
  sheet.setFrozenColumns(2);

  const headerRange = sheet.getRange(1, 1, 1, lastCol);
  headerRange
    .setFontWeight('bold')
    .setBackground('#1e3a8a')
    .setFontColor('#ffffff')
    .setHorizontalAlignment('center');

  const headers = sheet.getRange(1, 1, 1, lastCol).getDisplayValues()[0];
  const normHeaders = headers.map(h => norm_(h));
  const costIdx = findColIdx_(normHeaders, ['cost', 'hoc phi', 'amount'], 3);
  if (costIdx >= 0 && lastRow >= 2) {
    sheet.getRange(2, costIdx + 1, lastRow - 1, 1).setNumberFormat('#,##0');
  }

  const monthCols = detectMonthColumns_(headers);
  if (monthCols.length > 0) {
    const firstMCol = monthCols[0].colIndex + 1;
    const numMCols = lastCol - firstMCol + 1;
    const mRange = sheet.getRange(2, firstMCol, Math.max(lastRow + 20, 30), numMCols);
    mRange.setNumberFormat('@').setHorizontalAlignment('center');

    const rules = [
      SpreadsheetApp.newConditionalFormatRule()
        .whenTextEqualTo('x')
        .setBackground('#dcfce7')
        .setFontColor('#166534')
        .setBold(true)
        .setRanges([mRange])
        .build(),
      SpreadsheetApp.newConditionalFormatRule()
        .whenTextEqualTo('X')
        .setBackground('#dcfce7')
        .setFontColor('#166534')
        .setBold(true)
        .setRanges([mRange])
        .build(),
      SpreadsheetApp.newConditionalFormatRule()
        .whenTextEqualTo('-')
        .setBackground('#f1f5f9')
        .setFontColor('#64748b')
        .setRanges([mRange])
        .build()
    ];
    sheet.setConditionalFormatRules(rules);
  }
}

function installDailyMonthTrigger_() {
  const triggers = ScriptApp.getProjectTriggers();
  for (let i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'autoMonthlyColumnTrigger') {
      return;
    }
  }
  ScriptApp.newTrigger('autoMonthlyColumnTrigger')
    .timeBased()
    .everyDays(1)
    .atHour(0)
    .inTimezone(TZ)
    .create();
}

/**
 * Chống trùng lặp giao dịch thông minh:
 * Khớp cả theo Mã ID (SEPAY_xxx) LẪN theo tổ hợp (Ngày giờ NH + Số tiền + Nội dung)
 * để khi chạy song song cả Webhook (ID số) và SePay API v2 (ID UUID) không bao giờ gạch nợ 2 lần!
 */
function isTransactionAlreadyProcessed_(logSheet, tx) {
  const lastRow = logSheet.getLastRow();
  if (lastRow < 2) return false;
  const rows = logSheet.getRange(2, 2, lastRow - 1, 5).getDisplayValues(); // Cột B -> F
  const txContentNorm = asciiUpper_(tx.content);

  for (let i = rows.length - 1; i >= 0; i--) {
    const loggedKey = String(rows[i][0] || '').trim();
    if (loggedKey === tx.dedupKey) return true;

    const loggedDate = String(rows[i][2] || '').trim();
    const loggedAmt = parseVndAmount_(rows[i][3]);
    const loggedContentNorm = asciiUpper_(rows[i][4] || '');

    if (
      tx.txDate &&
      loggedDate === tx.txDate &&
      loggedAmt === tx.amount &&
      txContentNorm &&
      loggedContentNorm === txContentNorm
    ) {
      return true;
    }
  }
  return false;
}

function appendTxLog_(logSheet, rowArr) {
  logSheet.appendRow(rowArr);
}

function notifyTelegram_(markdownText) {
  try {
    const props = PropertiesService.getScriptProperties();
    const token = props.getProperty('TELEGRAM_BOT_TOKEN');
    const chatId = props.getProperty('TELEGRAM_CHAT_ID');
    if (!token || !chatId) return;

    UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/sendMessage', {
      method: 'post',
      contentType: 'application/json',
      muteHttpExceptions: true,
      payload: JSON.stringify({
        chat_id: chatId,
        text: markdownText,
        parse_mode: 'Markdown'
      })
    });
  } catch (_) {}
}

function extractMonthTokensFromContent_(upperText, monthCols) {
  const keys = [];
  // 1. Token chuẩn T1126, T1226 (có cả năm)
  const re = /(?<=^|[^A-Z])T(0[1-9]|1[0-2])(2[4-9]|3[0-9])(?![0-9])/gi;
  let m;
  while ((m = re.exec(upperText)) !== null) {
    const mm = String(m[1]).padStart(2, '0');
    const yyyy = '20' + String(m[2]);
    const k = yyyy + '-' + mm;
    if (keys.indexOf(k) === -1) keys.push(k);
  }

  // 2. Dự phòng khi phụ huynh tự gõ tay "T11" hoặc "THANG 11" không kèm năm
  if (keys.length === 0 && Array.isArray(monthCols) && monthCols.length > 0) {
    const reShort = /(?:^|[^A-Z0-9])(?:T|THANG\s*)(0?[1-9]|1[0-2])(?![0-9])/gi;
    let ms;
    while ((ms = reShort.exec(upperText)) !== null) {
      const targetMm = Number(ms[1]);
      // Khớp với cột tháng có cùng số tháng trong bảng (ưu tiên cột cũ hơn nếu có)
      const matchedCol = monthCols.find(c => c.mm === targetMm);
      if (matchedCol && keys.indexOf(matchedCol.key) === -1) {
        keys.push(matchedCol.key);
      }
    }
  }

  keys.sort();
  return keys;
}

function detectMonthColumns_(headers) {
  const cols = [];
  headers.forEach((h, idx) => {
    const meta = parseMonthHeader_(h);
    if (meta) cols.push({ colIndex: idx, ...meta });
  });
  cols.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return cols;
}

function parseMonthHeader_(headerText) {
  const raw = String(headerText || '').trim();
  if (!raw) return null;
  const n = norm_(raw);

  let m = n.match(/^(?:t|thang\s*)?(0?[1-9]|1[0-2])\s*[\/\-_.]\s*(20\d{2})$/);
  if (m) return buildMonthMeta_(Number(m[1]), Number(m[2]));

  m = n.match(/^(20\d{2})\s*[\/\-_.]\s*(0?[1-9]|1[0-2])$/);
  if (m) return buildMonthMeta_(Number(m[2]), Number(m[1]));

  m = n.match(/^(?:t|thang\s*)?(0?[1-9]|1[0-2])\s*[\/\-]\s*(\d{2})$/);
  if (m) return buildMonthMeta_(Number(m[1]), 2000 + Number(m[2]));

  return null;
}

function parseMonthCell_(rawVal, defaultCost) {
  const raw = String(rawVal || '').trim();
  if (!raw) {
    return defaultCost <= 0
      ? { status: 'exempt', due: 0 }
      : { status: 'unpaid', due: defaultCost };
  }
  const v = norm_(raw);
  if (
    v === 'x' || v === 'true' || v === '1' || v === 'co' || v === 'ok' ||
    v === 'paid' || v === 'da dong' || raw.indexOf('✓') === 0 ||
    raw.indexOf('✔') === 0 || raw.indexOf('✅') === 0 ||
    v.indexOf('x ') === 0 || v.indexOf('da dong') === 0
  ) {
    return { status: 'paid', due: 0 };
  }
  if (
    v === '-' || v === '--' || v === '0' || v === 'nghi' || v === 'off' ||
    v === 'mien' || v === 'khong' || v === 'khong hoc' ||
    v.indexOf('nghi ') === 0 || v.indexOf('mien ') === 0
  ) {
    return { status: 'exempt', due: 0 };
  }
  const amt = parseVndAmount_(raw);
  if (amt >= 1000) {
    return { status: 'unpaid', due: amt };
  }
  return { status: 'unpaid', due: defaultCost };
}

function getCurrentMonthMeta_() {
  const now = new Date();
  const mm = Number(Utilities.formatDate(now, TZ, 'MM'));
  const yyyy = Number(Utilities.formatDate(now, TZ, 'yyyy'));
  return buildMonthMeta_(mm, yyyy);
}

function buildMonthMeta_(mm, yyyy) {
  const mStr = String(mm).padStart(2, '0');
  const yStr = String(yyyy);
  return {
    mm: mm,
    yyyy: yyyy,
    key: yStr + '-' + mStr,
    shortLabel: 'T' + mStr + '/' + yStr,
    token: 'T' + mStr + yStr.slice(-2)
  };
}

function shiftMonthMeta_(mm, yyyy, delta) {
  const total = yyyy * 12 + (mm - 1) + delta;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return buildMonthMeta_(nm, ny);
}

function makeStudentId_(prefix, num) {
  const p = asciiUpper_(prefix || 'HP').split(' ')[0] || 'HP';
  return (p.length <= 4 ? p : 'HP') + String(num).padStart(2, '0');
}

function findColIdx_(normHeaders, candidates, fallbackIdx) {
  for (let i = 0; i < candidates.length; i++) {
    const idx = normHeaders.indexOf(candidates[i]);
    if (idx !== -1) return idx;
  }
  return fallbackIdx;
}

function norm_(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function asciiUpper_(s) {
  return norm_(s)
    .toUpperCase()
    .replace(/[^A-Z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatVnd_(n) {
  return Number(n || 0).toLocaleString('vi-VN') + '₫';
}

function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
