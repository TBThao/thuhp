/**
 * ============================================================================
 * HỆ THỐNG TỰ ĐỘNG QUẢN LÝ & GẠCH NỢ HỌC PHÍ NHIỀU THÁNG (GOOGLE APPS SCRIPT)
 * ============================================================================
 * Tính năng chính:
 * 1. Nâng cấp bảng tính cũ (4 cột) sang bảng nhiều tháng (id, name, class, cost, T11/2026, T12/2026...)
 *    mà vẫn giữ nguyên toàn bộ dữ liệu cũ (tự chuyển đổi cột nợ -1, -2 và tạo bản sao lưu).
 * 2. Nhận Webhook tự động 24/7 từ SePay hoặc Casso khi học sinh quét VietQR chuyển khoản:
 *    - Tự động nhận diện Mã HS (HP01, HP02...) hoặc Họ tên học sinh.
 *    - Tự động gạch nợ nhiều tháng theo đúng các tháng đã chọn hoặc từ tháng nợ cũ nhất (FIFO).
 *    - Xử lý chính xác cả trường hợp đóng thiếu (ghi số tiền còn thiếu vào ô) và đóng dư.
 *    - Chống trùng lặp giao dịch và lưu nhật ký chi tiết tại tab "LichSuGiaoDich".
 * 3. Tự động mở cột tháng mới vào ngày 1 đầu mỗi tháng (Time-driven Trigger).
 * 4. Tùy chọn gửi thông báo Telegram tức thì cho giáo viên mỗi khi có tiền học phí về.
 */

const TZ = 'Asia/Ho_Chi_Minh';
const SETTINGS_SHEET_NAME = 'CaiDat';
const TX_LOG_SHEET_NAME = 'LichSuGiaoDich';

const BANK_OPTIONS = [
  'Vietcombank - 970436',
  'MBBank - 970422',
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
    .addSeparator()
    .addItem('📅 Đảm bảo có cột tháng hiện tại', 'menuEnsureCurrentMonth')
    .addItem('⏭️ Mở trước cột tháng tiếp theo', 'menuAddNextMonth')
    .addItem('🆔 Tự động đánh mã HS (HP01, HP02...) cho dòng mới', 'menuAssignStudentIds')
    .addSeparator()
    .addItem('🔗 Xem URL & Mã bảo mật Webhook (SePay / Casso)', 'showWebhookSetupDialog')
    .addItem('🧪 Giả lập giao dịch chuyển khoản (Test tự động gạch nợ)', 'menuSimulateWebhook')
    .addItem('🔄 Đối soát từ tab SePay OAuth (nếu dùng tích hợp trực tiếp)', 'menuSyncFromSepaySheet')
    .addItem('🔔 Cài đặt thông báo Telegram khi tiền về (Tùy chọn)', 'menuConfigureTelegram')
    .addToUi();
}

// ============================================================================
// 2. KHỞI TẠO, SAO LƯU & NÂNG CẤP BẢNG TÍNH SANG NHIỀU THÁNG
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
    // Bảng trống -> Tạo khung mẫu chuẩn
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
    // Đang ở cấu trúc cũ: name, class, cost, paid, [nợ cũ -1, -2...]
    if (!ss.getSheetByName('SaoLuu_BanCu')) {
      const backup = studentSheet.copyTo(ss);
      backup.setName('SaoLuu_BanCu');
      // Đảm bảo studentSheet vẫn nằm ở vị trí đầu tiên (index 0)
      ss.setActiveSheet(studentSheet);
      ss.moveActiveSheet(1);
    }

    // Tìm số tháng nợ cũ tối đa ở cột E (ví dụ -1 -> nợ thêm 1 tháng trước)
    let maxExtraDebt = 0;
    const rawStudents = [];
    for (let r = 1; r < values.length; r++) {
      const row = values[r];
      const name = String(row[0] || '').trim();
      if (!name) continue;

      const cls = String(row[1] || '').trim();
      const cost = Number(String(row[2] || '').replace(/[^0-9]/g, '')) || 0;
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
        // Nếu học sinh có nợ tháng trước (back <= st.extraDebt) -> để trống (chưa đóng), ngược lại -> 'x'
        monthCells.push(back <= st.extraDebt ? '' : 'x');
      }
      monthCells.push(st.paidNow ? 'x' : '');

      newTable.push([id, st.name, st.cls, st.cost].concat(monthCells));
    });

    studentSheet.clear();
    // Định dạng cột tháng là Plain Text trước khi ghi dữ liệu để tránh tự đổi kiểu ngày tháng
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

  const msg = migratedCount > 0
    ? '✅ Đã nâng cấp thành công ' + migratedCount + ' học sinh sang bảng theo dõi nhiều tháng!\n\n' +
      '• Bản cũ đã được sao lưu an toàn tại tab "SaoLuu_BanCu".\n' +
      '• Đã tạo tab "CaiDat" (để đổi Ngân hàng / Số TK ngay trên Sheet) và "LichSuGiaoDich".\n' +
      '• Đã bật chế độ tự động mở cột tháng mới vào ngày 1 hàng tháng.\n\n' +
      'Bước tiếp theo: Vào menu "🎓 Quản lý Học phí -> 🔗 Xem URL & Mã bảo mật Webhook" để kết nối SePay/Casso.'
    : '✅ Đã đồng bộ định dạng, kiểm tra cột tháng hiện tại và kích hoạt lịch tự động mở tháng mới hàng tháng!';

  ui.alert(msg);
}

// ============================================================================
// 3. WEB APP ENDPOINTS: doGet (API DỮ LIỆU) & doPost (NHẬN WEBHOOK SEPAY/CASSO)
// ============================================================================

function doGet(e) {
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
    const props = PropertiesService.getScriptProperties();
    const expectedSecret = ensureWebhookSecret_();

    let payload = {};
    if (e && e.postData && e.postData.contents) {
      const rawBody = e.postData.contents;
      try {
        payload = JSON.parse(rawBody);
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

    if (expectedSecret && providedSecret !== expectedSecret) {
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
      for (let i = 0; i < transactions.length; i++) {
        results.push(processIncomingTransaction_(ss, transactions[i]));
      }
      SpreadsheetApp.flush();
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
// 4. CHUẨN HÓA PAYLOAD TỪ SEPAY, CASSO HOẶC NOTIFICATION FORWARDER
// ============================================================================

function normalizeWebhookTransactions_(payload) {
  const list = [];
  if (!payload || typeof payload !== 'object') return list;

  // 1. Định dạng Casso: { error: 0, data: [ { id, tid, description, amount, when } ] }
  if (Array.isArray(payload.data)) {
    payload.data.forEach(item => {
      const amt = Number(item.amount || item.transferAmount || 0);
      if (amt <= 0) return;
      const idPart = item.id !== undefined ? String(item.id) : '';
      const tidPart = item.tid || item.referenceCode || '';
      const dedupKey = 'CASSO_' + (idPart && idPart !== '0' ? idPart : tidPart || Utilities.getUuid());
      list.push({
        dedupKey: dedupKey,
        gateway: item.bankName || 'Casso',
        txDate: String(item.when || item.transactionDate || ''),
        amount: Math.round(amt),
        content: [item.description, item.content].filter(Boolean).join(' ').trim()
      });
    });
    return list;
  }

  // 2. Định dạng SePay: { id, gateway, transactionDate, code, content, transferType, transferAmount, referenceCode }
  if (payload.transferAmount !== undefined || payload.gateway !== undefined) {
    if (payload.transferType && String(payload.transferType).toLowerCase() !== 'in') {
      return list; // Bỏ qua giao dịch tiền ra
    }
    const amt = Math.round(Number(payload.transferAmount || 0));
    if (amt <= 0) return list;
    const dedupKey = 'SEPAY_' + String(payload.id || payload.referenceCode || Utilities.getUuid());
    const combinedContent = [payload.content, payload.code, payload.description]
      .filter(Boolean)
      .join(' ')
      .trim();
    list.push({
      dedupKey: dedupKey,
      gateway: String(payload.gateway || 'SePay'),
      txDate: String(payload.transactionDate || ''),
      amount: amt,
      content: combinedContent
    });
    return list;
  }

  // 3. Định dạng tổng quát (Android Notification Forwarder / Test thủ công)
  const genericAmt = Math.round(Number(String(payload.amount || '').replace(/[^0-9]/g, '')) || 0);
  if (genericAmt > 0 && (payload.content || payload.description || payload.memo)) {
    list.push({
      dedupKey: 'CUSTOM_' + String(payload.id || Utilities.getUuid()),
      gateway: String(payload.gateway || 'Webhook'),
      txDate: String(payload.transactionDate || Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss')),
      amount: genericAmt,
      content: String(payload.content || payload.description || payload.memo)
    });
  }

  return list;
}

// ============================================================================
// 5. THUẬT TOÁN ĐỐI SOÁT & TỰ ĐỘNG GẠCH NỢ NHIỀU THÁNG
// ============================================================================

function processIncomingTransaction_(ss, tx) {
  const logSheet = ensureTransactionLogSheet_(ss);

  // Kiểm tra chống trùng lặp giao dịch
  if (!String(tx.dedupKey).startsWith('SIM_') && isTransactionAlreadyProcessed_(logSheet, tx.dedupKey)) {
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
    appendTxLog_(logSheet, [
      nowStr, tx.dedupKey, tx.gateway, tx.txDate, tx.amount, tx.content, '', '', '', '⚠️ Bảng học sinh trống'
    ]);
    return { dedupKey: tx.dedupKey, status: 'EMPTY_STUDENT_SHEET' };
  }

  const headers = values[0];
  const normHeaders = headers.map(h => norm_(h));
  const monthCols = detectMonthColumns_(headers);

  const idIdx = findColIdx_(normHeaders, ['id', 'ma', 'ma hs', 'mahs'], 0);
  const nameIdx = findColIdx_(normHeaders, ['name', 'ho ten', 'ten', 'hoc sinh'], 1);
  const costIdx = findColIdx_(normHeaders, ['cost', 'hoc phi', 'amount', 'so tien', 'tien'], 3);

  // Danh sách học sinh trong bảng
  const students = [];
  for (let r = 1; r < values.length; r++) {
    const row = values[r];
    const name = String(row[nameIdx] || '').trim();
    if (!name) continue;
    const id = asciiUpper_(row[idIdx]).replace(/\s+/g, '');
    const idNumMatch = id.match(/(\d+)$/);
    const idNum = idNumMatch ? Number(idNumMatch[1]) : -1;
    const cost = Number(String(row[costIdx] || '').replace(/[^0-9]/g, '')) || Number(settingsMap.default_amount || 0) || 0;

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
      normNameUpper: asciiUpper_(name),
      cost: cost,
      totalUnpaid: totalUnpaid,
      oldestDue: oldestDue
    });
  }

  // Bước A: Tìm học sinh theo Mã HS (VD: HP01, HP1, HP12...) ngay cả khi ngân hàng xóa khoảng trắng
  const upperContent = asciiUpper_(tx.content);
  let matchedStudent = null;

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

  // Bước B: Dự phòng tìm theo Họ tên học sinh không dấu nếu phụ huynh tự nhập tay không ghi mã HP01
  if (!matchedStudent) {
    const nameCandidates = students.filter(s => s.normNameUpper.length >= 4 && upperContent.indexOf(s.normNameUpper) !== -1);
    if (nameCandidates.length === 1) {
      matchedStudent = nameCandidates[0];
    } else if (nameCandidates.length > 1) {
      const exactAmountMatches = nameCandidates.filter(
        s => s.totalUnpaid === tx.amount || s.oldestDue === tx.amount || s.cost === tx.amount
      );
      if (exactAmountMatches.length === 1) {
        matchedStudent = exactAmountMatches[0];
      }
    }
  }

  if (!matchedStudent) {
    const statusMsg = '⚠️ Chưa khớp được Mã/Tên học sinh';
    appendTxLog_(logSheet, [
      nowStr, tx.dedupKey, tx.gateway, tx.txDate, tx.amount, tx.content, '', '', '', statusMsg
    ]);
    notifyTelegram_(
      '⚠️ *Giao dịch chưa rõ học sinh*\n' +
      '• Số tiền: *' + formatVnd_(tx.amount) + '*\n' +
      '• Nội dung: `' + tx.content + '`\n' +
      '• Vui lòng kiểm tra tab LichSuGiaoDich.'
    );
    return { dedupKey: tx.dedupKey, status: 'UNMATCHED_STUDENT' };
  }

  // Bước C: Xác định thứ tự các tháng cần gạch nợ cho học sinh này
  const explicitKeys = extractMonthTokensFromContent_(upperContent);
  const unpaidCols = [];
  monthCols.forEach(mc => {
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

  // Nếu nội dung có khoảng token (VD: T0926 T1226 khi đóng >= 4 tháng), mở rộng toàn bộ các tháng nằm giữa
  const prioritizedKeySet = new Set(explicitKeys);
  if (explicitKeys.length >= 2) {
    const sortedExp = explicitKeys.slice().sort();
    const minK = sortedExp[0];
    const maxK = sortedExp[sortedExp.length - 1];
    unpaidCols.forEach(uc => {
      if (uc.key >= minK && uc.key <= maxK) prioritizedKeySet.add(uc.key);
    });
  }

  // Ưu tiên tháng ghi trong nội dung CK trước (theo thứ tự cũ -> mới), sau đó đến các tháng nợ cũ nhất còn lại (FIFO)
  const priorityQueue = unpaidCols
    .filter(uc => prioritizedKeySet.has(uc.key))
    .concat(unpaidCols.filter(uc => !prioritizedKeySet.has(uc.key)));

  let remaining = tx.amount;
  const appliedDescriptions = [];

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
      // Đóng một phần -> Cập nhật số tiền còn thiếu trực tiếp vào ô tháng đó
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
    status: 'MATCHED',
    studentId: matchedStudent.id,
    studentName: matchedStudent.name,
    appliedMonths: appliedDescriptions,
    surplus: remaining
  };
}

// ============================================================================
// 6. TỰ ĐỘNG THÊM CỘT THÁNG MỚI HÀNG THÁNG & TIỆN ÍCH MENU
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
  let deployedUrl = '';
  try {
    deployedUrl = ScriptApp.getService().getUrl() || '';
  } catch (_) {}

  const fullUrl = deployedUrl
    ? deployedUrl + (deployedUrl.indexOf('?') === -1 ? '?' : '&') + 'secret=' + secret
    : 'https://script.google.com/macros/s/<MÃ_DEPLOY_CỦA_BẠN>/exec?secret=' + secret;

  const html = HtmlService.createHtmlOutput(
    '<div style="font-family:system-ui,-apple-system,sans-serif;font-size:14px;line-height:1.55;color:#1e293b;padding:4px">' +
    '<h3 style="margin:0 0 8px;color:#1d4ed8">Kết nối Webhook tự động gạch nợ (SePay / Casso)</h3>' +
    '<p style="margin:0 0 8px"><b>Bước 1:</b> Trên cửa sổ Apps Script, bấm <b>Triển khai (Deploy) &rarr; Triển khai mới (New deployment)</b>:</p>' +
    '<ul style="margin:0 0 10px;padding-left:20px">' +
    '<li>Loại: <b>Ứng dụng web (Web app)</b></li>' +
    '<li>Thực thi dưới tên (Execute as): <b>Tôi (Me)</b></li>' +
    '<li>Ai có quyền truy cập (Who has access): <b>Bất kỳ ai (Anyone)</b></li>' +
    '</ul>' +
    '<p style="margin:0 0 6px"><b>Bước 2:</b> Dán URL bên dưới (có kèm sẵn đuôi bảo mật <code>?secret=...</code>) vào mục <b>Webhooks</b> trên <a href="https://my.sepay.vn" target="_blank">my.sepay.vn</a> (chọn sự kiện <i>Có tiền vào</i>, chứng thực <i>Không chứng thực</i> vì đã xác thực bằng secret trên URL):</p>' +
    '<textarea readonly style="width:100%;height:74px;padding:8px;border:1px solid #cbd5e1;border-radius:8px;font-family:monospace;font-size:12.5px;background:#f8fafc" onclick="this.select()">' +
    fullUrl +
    '</textarea>' +
    '<p style="margin:8px 0 0;font-size:12.5px;color:#64748b">Mã secret riêng của bảng tính này: <code>' + secret + '</code> (được lưu ẩn trong ScriptProperties, người xem file Sheet không thể thấy).</p>' +
    '</div>'
  )
    .setWidth(540)
    .setHeight(340);

  SpreadsheetApp.getUi().showModalDialog(html, '🔗 Cấu hình Webhook SePay / Casso');
}

function menuSimulateWebhook() {
  const ui = SpreadsheetApp.getUi();
  const promptMemo = ui.prompt(
    '🧪 Giả lập giao dịch chuyển khoản',
    'Nhập nội dung chuyển khoản để thử nghiệm (ví dụ: HP01 T1126 T1226 DOAN GIA HY):',
    ui.ButtonSet.OK_CANCEL
  );
  if (promptMemo.getSelectedButton() !== ui.Button.OK) return;
  const content = promptMemo.getResponseText().trim();
  if (!content) return;

  const promptAmt = ui.prompt(
    '🧪 Số tiền chuyển khoản',
    'Nhập số tiền VNĐ (ví dụ: 500000 hoặc 1000000):',
    ui.ButtonSet.OK_CANCEL
  );
  if (promptAmt.getSelectedButton() !== ui.Button.OK) return;
  const amt = Number(promptAmt.getResponseText().replace(/[^0-9]/g, '')) || 0;
  if (amt <= 0) {
    ui.alert('Số tiền không hợp lệ.');
    return;
  }

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const res = processIncomingTransaction_(ss, {
    dedupKey: 'SIM_' + Utilities.formatDate(new Date(), TZ, 'yyyyMMdd_HHmmss'),
    gateway: 'Test-GiaLap',
    txDate: Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss'),
    amount: amt,
    content: content
  });

  if (res.status === 'MATCHED') {
    ui.alert(
      '🎉 Khớp & gạch nợ thành công!\n\n' +
      '• Học sinh: ' + res.studentName + ' (' + res.studentId + ')\n' +
      '• Đã gạch nợ: ' + (res.appliedMonths.join(', ') || 'Không có tháng nợ') + '\n' +
      (res.surplus > 0 ? '• Khoản dư: ' + formatVnd_(res.surplus) : '')
    );
  } else {
    ui.alert('⚠️ Kết quả: ' + res.status + '\nHãy kiểm tra lại Mã HS / Tên HS hoặc tab LichSuGiaoDich.');
  }
}

function menuSyncFromSepaySheet() {
  const ui = SpreadsheetApp.getUi();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheets = ss.getSheets();
  let sepaySheet = null;

  for (let i = 1; i < sheets.length; i++) {
    const n = norm_(sheets[i].getName());
    if (n.indexOf('sepay') !== -1 || n.indexOf('giao dich') !== -1 || n.indexOf('giaodich') !== -1) {
      if (sheets[i].getName() !== TX_LOG_SHEET_NAME) {
        sepaySheet = sheets[i];
        break;
      }
    }
  }

  if (!sepaySheet) {
    ui.alert('Không tìm thấy tab giao dịch trực tiếp từ SePay OAuth (tên tab chứa "SePay" hoặc "Giao dịch"). Nếu bạn dùng Webhook thì giao dịch sẽ tự động xử lý tức thì không cần bấm nút này.');
    return;
  }

  const rows = sepaySheet.getDataRange().getDisplayValues();
  if (rows.length < 2) {
    ui.alert('Tab ' + sepaySheet.getName() + ' chưa có dòng giao dịch nào.');
    return;
  }

  const headers = rows[0].map(h => norm_(h));
  const idCol = findColIdx_(headers, ['id', 'ma giao dich', 'ma tham chieu'], 0);
  const amtCol = findColIdx_(headers, ['so tien vao', 'tien vao', 'transferamount', 'amount'], 3);
  const contentCol = findColIdx_(headers, ['noi dung', 'noi dung thanh toan', 'content', 'mo ta'], 4);
  const dateCol = findColIdx_(headers, ['ngay giao dich', 'thoi gian', 'transactiondate'], 1);

  let matchedCount = 0;
  for (let r = 1; r < rows.length; r++) {
    const amt = Number(String(rows[r][amtCol] || '').replace(/[^0-9]/g, '')) || 0;
    const content = String(rows[r][contentCol] || '').trim();
    const txId = String(rows[r][idCol] || ('ROW_' + r)).trim();
    if (amt <= 0 || !content) continue;

    const out = processIncomingTransaction_(ss, {
      dedupKey: 'SEPAY_SHEET_' + txId,
      gateway: 'SePay-Sheet',
      txDate: String(rows[r][dateCol] || ''),
      amount: amt,
      content: content
    });
    if (out.status === 'MATCHED') matchedCount++;
  }

  ui.alert('✅ Đối soát hoàn tất! Đã gạch nợ mới ' + matchedCount + ' giao dịch.');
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
// 7. CÁC HÀM HỖ TRỢ NỘI BỘ (HELPERS)
// ============================================================================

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
      ['bank_bin', 'Vietcombank - 970436', 'Chọn ngân hàng nhận học phí từ danh sách xổ xuống'],
      ['account_number', '9778846018', 'Số tài khoản ngân hàng nhận tiền'],
      ['account_name', 'TRUONG BA THAO', 'Tên chủ tài khoản không dấu viết hoa'],
      ['default_amount', '0', 'Học phí mặc định (nếu cột cost của học sinh bỏ trống)'],
      ['note_prefix', 'HP', 'Tiền tố mã học sinh trong nội dung QR (VD: HP -> HP01, HP02)']
    ];
    sheet.getRange(1, 1, defaultData.length, 3).setNumberFormat('@');
    sheet.getRange(1, 1, defaultData.length, 3).setValues(defaultData);

    // Tạo dropdown chọn Ngân hàng tại ô B2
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
    bank_bin: '970436',
    account_number: '9778846018',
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
    amount: Number(String(m.default_amount).replace(/[^0-9]/g, '')) || 0,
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

  // Nếu học sinh có cost = 0 hoặc ghi "nghỉ" ở cột lớp thì tự động điền "-" để không tính nợ
  if (lastRow >= 2) {
    const normHeaders = headers.map(h => norm_(h));
    const clsIdx = findColIdx_(normHeaders, ['class', 'lop'], 2);
    const costIdx = findColIdx_(normHeaders, ['cost', 'hoc phi', 'amount'], 3);
    const body = studentSheet.getRange(2, 1, lastRow - 1, lastCol).getDisplayValues();
    const initCol = body.map(row => {
      const clsNorm = norm_(row[clsIdx] || '');
      const costVal = Number(String(row[costIdx] || '').replace(/[^0-9]/g, '')) || 0;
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

  // Định dạng cột cost (cột 4) và các cột tháng (từ cột 5 trở đi)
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

    // Tô màu tự động: 'x' màu xanh lá, '-' màu xám nhạt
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
      return; // Đã cài đặt
    }
  }
  ScriptApp.newTrigger('autoMonthlyColumnTrigger')
    .timeBased()
    .everyDays(1)
    .atHour(0)
    .inTimezone(TZ)
    .create();
}

function isTransactionAlreadyProcessed_(logSheet, dedupKey) {
  const lastRow = logSheet.getLastRow();
  if (lastRow < 2) return false;
  const keys = logSheet.getRange(2, 2, lastRow - 1, 1).getDisplayValues();
  for (let i = keys.length - 1; i >= 0; i--) {
    if (String(keys[i][0]).trim() === dedupKey) return true;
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

function extractMonthTokensFromContent_(upperText) {
  const keys = [];
  // Nhận diện token dạng T1126, T1226 (kể cả khi dính liền không dấu cách như HP01T1126T1226, nhưng bỏ qua mã ngân hàng như FT1226...)
  const re = /(?<=^|[^A-Z])T(0[1-9]|1[0-2])(2[4-9]|3[0-9])(?![0-9])/gi;
  let m;
  while ((m = re.exec(upperText)) !== null) {
    const mm = String(m[1]).padStart(2, '0');
    const yyyy = '20' + String(m[2]);
    const k = yyyy + '-' + mm;
    if (keys.indexOf(k) === -1) keys.push(k);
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
  const digits = raw.replace(/[^0-9]/g, '');
  if (digits && Number(digits) >= 1000) {
    return { status: 'unpaid', due: Number(digits) };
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
