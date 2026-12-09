(() => {
  "use strict";

  const STORAGE_KEY = "baito_salary_calc_v1";

  let pendingConfirmCallback = null;

  // デフォルト定数
  const DEFAULT_INITIAL_WAGE = 1650;
  const DEFAULT_ANNUAL_RAISE = 50;
  const DEFAULT_MAX_WAGE = 1700;
  const DEFAULT_TRANSPORT_ROUTE = "津田沼ー船橋";
  const DEFAULT_TRANSPORT_ONE_WAY = 199;
  const DEFAULT_TRANSPORT_TRIP_MULT = 2; // 1回の勤務につき1往復

  // 固定シフト定義
  const FIXED_SHIFTS = [
    { id: "asa", name: "朝", start: "07:10", end: "08:40", colorClass: "shift-asa" },
    { id: "nichi1", name: "日1", start: "10:00", end: "14:30", colorClass: "shift-nichi1" },
    { id: "nichi2", name: "日2", start: "13:30", end: "18:00", colorClass: "shift-nichi2" },
    { id: "nichi3", name: "日3", start: "12:00", end: "17:00", colorClass: "shift-nichi3" },
    { id: "tan", name: "短", start: "17:00", end: "20:00", colorClass: "shift-tan" },
    { id: "yuu", name: "夕", start: "17:00", end: "21:30", colorClass: "shift-yuu" },
    { id: "yoru", name: "夜", start: "18:30", end: "21:30", colorClass: "shift-yoru" },
    { id: "shin", name: "深", start: "00:00", end: "05:00", colorClass: "shift-shin" },
  ];

  const FIXED_SHIFT_MAP = Object.fromEntries(FIXED_SHIFTS.map((s) => [s.id, s]));

  // 時間帯別割増テーブル (mult100 = 倍率 × 100 で浮動小数点誤差を完全防止)
  const RATE_BANDS = [
    { id: "b0", label: "0:00〜5:00", startMin: 0, endMin: 300, mult100: 145, multText: "×1.45" },
    { id: "b1", label: "5:00〜7:00", startMin: 300, endMin: 420, mult100: 130, multText: "×1.30" },
    { id: "b2", label: "7:00〜9:00", startMin: 420, endMin: 540, mult100: 115, multText: "×1.15" },
    { id: "b3", label: "9:00〜18:00", startMin: 540, endMin: 1080, mult100: 100, multText: "×1.00" },
    { id: "b4", label: "18:00〜20:00", startMin: 1080, endMin: 1200, mult100: 115, multText: "×1.15" },
    { id: "b5", label: "20:00〜22:00", startMin: 1200, endMin: 1320, mult100: 130, multText: "×1.30" },
    { id: "b6", label: "22:00〜24:00", startMin: 1320, endMin: 1440, mult100: 145, multText: "×1.45" },
  ];

  const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

  const now = new Date();
  const todayYear = now.getFullYear();
  const todayMonth = now.getMonth() + 1;
  const todayDate = now.getDate();

  const defaultPeriodStartYear = todayMonth === 12 ? todayYear : todayYear - 1;
  const defaultBaseFiscalYear = todayMonth >= 4 ? todayYear : todayYear - 1;

  // アプリ状態
  const state = {
    periodStartYear: defaultPeriodStartYear,
    selectedYear: todayYear,
    selectedMonth: todayMonth,
    activeStamp: "detail", // "detail" | shiftId | "erase"
    viewMode: "calendar", // "calendar" | "list"
    mobileTab: "shift", // "shift" | "monthly" | "annual" | "settings"
    annualExpanded: true,
    editingDateKey: null, // "YYYY-MM-DD"
    settings: {
      initialWage: DEFAULT_INITIAL_WAGE,
      autoRaiseEnabled: true,
      annualRaiseAmount: DEFAULT_ANNUAL_RAISE,
      maxWage: DEFAULT_MAX_WAGE,
      baseFiscalYear: defaultBaseFiscalYear,
      premiumEnabled: true,
      roundingMode: "monthly_round", // monthly_round | monthly_ceil | monthly_floor | shift_round
      targetWall: 1230000,
      wallIncludeTransport: "wage_only", // "wage_only" | "with_transport"
      transportRoute: DEFAULT_TRANSPORT_ROUTE,
      transportOneWay: DEFAULT_TRANSPORT_ONE_WAY,
      transportTripMult: DEFAULT_TRANSPORT_TRIP_MULT, // 2 = 往復, 1 = 片道, 0 = なし
    },
    // 月別の任意時給上書き: { "YYYY-MM": 1800 }
    monthWageOverrides: {},
    // 月別の追加・調整交通費: { "YYYY-MM": 0 }
    monthExtraTransport: {},
    // 月別の実際にもらった金額（実支給額）: { "YYYY-MM": 95800 }
    monthActualPay: {},
    // shiftsByDate: {
    //   "YYYY-MM-DD": [
    //     {
    //       uid, type, start, end, note,
    //       overtimeMinutes: 0 | number,
    //       customWage: null | number,
    //       transportMode: "default" | "oneway" | "zero" | "custom",
    //       customTransport: null | number
    //     }
    //   ]
    // }
    shiftsByDate: {},
  };

  // --- ユーティリティ関数 ---

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function makeMonthKey(year, month) {
    return `${year}-${pad2(month)}`;
  }

  function makeDateKey(year, month, day) {
    return `${year}-${pad2(month)}-${pad2(day)}`;
  }

  function parseTimeToMinutes(hhmm) {
    if (!hhmm || typeof hhmm !== "string") return 0;
    const [hStr, mStr] = hhmm.split(":");
    const h = Number(hStr);
    const m = Number(mStr);
    if (Number.isNaN(h) || Number.isNaN(m)) return 0;
    return h * 60 + m;
  }

  function formatYen(amount) {
    const rounded = Math.round(amount);
    if (rounded < 0) {
      return "-¥" + Math.abs(rounded).toLocaleString("ja-JP");
    }
    return "¥" + rounded.toLocaleString("ja-JP");
  }

  function formatExactYen(numerator) {
    const exact = numerator / 6000;
    if (Number.isInteger(exact)) {
      return `¥${exact.toLocaleString("ja-JP")}`;
    }
    return `¥${exact.toLocaleString("ja-JP", { minimumFractionDigits: 1, maximumFractionDigits: 2 })}`;
  }

  function formatDuration(totalMinutes) {
    const h = Math.floor(totalMinutes / 60);
    const m = totalMinutes % 60;
    return `${h}時間${pad2(m)}分`;
  }

  function formatMinutesToHHMM(mins) {
    const norm = ((Math.round(mins) % 1440) + 1440) % 1440;
    return `${pad2(Math.floor(norm / 60))}:${pad2(norm % 60)}`;
  }

  /**
   * 終了時刻から延長した超勤（overtimeMinutes分）の時間帯区間配列を返す（24:00跨ぎ対応）
   */
  function getOvertimeIntervals(endStr, overtimeMinutes) {
    const otMins = Math.max(0, Math.min(720, Math.round(Number(overtimeMinutes) || 0)));
    if (otMins <= 0) return [];
    let cur = parseTimeToMinutes(endStr);
    let rem = otMins;
    const intervals = [];
    while (rem > 0) {
      const chunk = Math.min(rem, 1440 - cur);
      intervals.push([cur, cur + chunk]);
      rem -= chunk;
      cur = (cur + chunk) % 1440;
    }
    return intervals;
  }

  function generateUid() {
    return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  /**
   * 自動計算による指定年月の基本時給（月別上書きを除く）
   */
  function getAutoWageForMonth(year, month) {
    const initWage = Math.max(0, Number(state.settings.initialWage) || 0);
    if (!state.settings.autoRaiseEnabled) {
      return initWage;
    }
    const raise = Math.max(0, Number(state.settings.annualRaiseAmount) || 0);
    const maxW = Math.max(initWage, Number(state.settings.maxWage) || initWage);
    const fiscalYear = month >= 4 ? year : year - 1;
    const yearsElapsed = Math.max(0, fiscalYear - Number(state.settings.baseFiscalYear));
    return Math.min(maxW, initWage + yearsElapsed * raise);
  }

  /**
   * 指定年月の有効な基本時給（月別の任意上書きがあればそちらを優先）
   */
  function getBaseWageForDate(year, month) {
    const mk = makeMonthKey(year, month);
    if (state.monthWageOverrides[mk] != null && state.monthWageOverrides[mk] !== "") {
      return Math.max(0, Number(state.monthWageOverrides[mk]) || 0);
    }
    return getAutoWageForMonth(year, month);
  }

  function hasMonthWageOverride(year, month) {
    const mk = makeMonthKey(year, month);
    return state.monthWageOverrides[mk] != null && state.monthWageOverrides[mk] !== "";
  }

  /**
   * 1回の勤務あたりの基本交通費（デフォルト: 片道199円 × 2 = 398円）
   */
  function getDefaultShiftTransport() {
    const oneWay = Math.max(0, Number(state.settings.transportOneWay) || 0);
    const mult = Math.max(0, Number(state.settings.transportTripMult));
    return Math.round(oneWay * (Number.isNaN(mult) ? 2 : mult));
  }

  /**
   * シフト1件に適用される交通費（円）を返す
   */
  function getShiftTransportFee(shift) {
    const mode = shift.transportMode || "default";
    const oneWay = Math.max(0, Number(state.settings.transportOneWay) || 0);
    if (mode === "custom" && shift.customTransport != null && shift.customTransport !== "") {
      return Math.max(0, Math.round(Number(shift.customTransport) || 0));
    }
    if (mode === "oneway") {
      return Math.round(oneWay);
    }
    if (mode === "zero") {
      return 0;
    }
    return getDefaultShiftTransport();
  }

  /**
   * シフト1件に適用される時給（個別指定があれば優先、なければ月の基本時給）
   */
  function getEffectiveShiftWage(shift, monthBaseWage) {
    if (shift && shift.customWage != null && shift.customWage !== "") {
      const cw = Number(shift.customWage);
      if (!Number.isNaN(cw) && cw >= 0) return cw;
    }
    return monthBaseWage;
  }

  /**
   * 開始〜終了時刻を当日区間（日またぎの場合は分割）に変換
   */
  function getTimeIntervals(startStr, endStr) {
    const s = parseTimeToMinutes(startStr);
    const e = parseTimeToMinutes(endStr);
    if (e > s) {
      return [[s, e]];
    }
    const intervals = [];
    if (s < 1440) intervals.push([s, 1440]);
    if (e > 0) intervals.push([0, e]);
    return intervals;
  }

  /**
   * シフト1件に対して時間帯割増を適用するかどうか（個別設定があれば優先、なければ全体設定）
   */
  function isShiftPremiumActive(shift) {
    if (shift && shift.premiumMode === "on") return true;
    if (shift && shift.premiumMode === "off") return false;
    return Boolean(state.settings.premiumEnabled);
  }

  /**
   * 1件のシフトについて労働分数（基本＋超勤）・時間帯別内訳・正確な給与分子(1円=6000単位)・交通費を計算
   */
  function calculateShiftDetail(shift, monthBaseWage) {
    const appliedWage = getEffectiveShiftWage(shift, monthBaseWage);
    const premiumActive = isShiftPremiumActive(shift);
    const startStr =
      shift.type !== "custom" && FIXED_SHIFT_MAP[shift.type]
        ? FIXED_SHIFT_MAP[shift.type].start
        : shift.start;
    const endStr =
      shift.type !== "custom" && FIXED_SHIFT_MAP[shift.type]
        ? FIXED_SHIFT_MAP[shift.type].end
        : shift.end;

    const overtimeMinutes = Math.max(0, Math.min(720, Math.round(Number(shift.overtimeMinutes) || 0)));
    const baseIntervals = getTimeIntervals(startStr, endStr);
    const otIntervals = getOvertimeIntervals(endStr, overtimeMinutes);

    let baseMinutes = 0;
    let baseNumerator = 0;
    let otNumerator = 0;
    const bandMinutes = {};
    const bandNumerators = {};

    for (const band of RATE_BANDS) {
      bandMinutes[band.id] = 0;
      bandNumerators[band.id] = 0;
    }

    for (const [ivStart, ivEnd] of baseIntervals) {
      for (const band of RATE_BANDS) {
        const overlapStart = Math.max(ivStart, band.startMin);
        const overlapEnd = Math.min(ivEnd, band.endMin);
        if (overlapEnd > overlapStart) {
          const mins = overlapEnd - overlapStart;
          const effectiveMult100 = premiumActive ? band.mult100 : 100;
          const num = appliedWage * effectiveMult100 * mins;
          baseMinutes += mins;
          bandMinutes[band.id] += mins;
          bandNumerators[band.id] += num;
          baseNumerator += num;
        }
      }
    }

    for (const [ivStart, ivEnd] of otIntervals) {
      for (const band of RATE_BANDS) {
        const overlapStart = Math.max(ivStart, band.startMin);
        const overlapEnd = Math.min(ivEnd, band.endMin);
        if (overlapEnd > overlapStart) {
          const mins = overlapEnd - overlapStart;
          const effectiveMult100 = premiumActive ? band.mult100 : 100;
          const num = appliedWage * effectiveMult100 * mins;
          bandMinutes[band.id] += mins;
          bandNumerators[band.id] += num;
          otNumerator += num;
        }
      }
    }

    const totalMinutes = baseMinutes + overtimeMinutes;
    const totalNumerator = baseNumerator + otNumerator;
    const shiftRoundedWageYen = Math.floor((totalNumerator + 3000) / 6000);
    const transportFee = getShiftTransportFee(shift);
    const overtimeEndStr =
      overtimeMinutes > 0 ? formatMinutesToHHMM(parseTimeToMinutes(endStr) + overtimeMinutes) : endStr;

    return {
      appliedWage,
      premiumActive,
      hasCustomPremium: shift.premiumMode === "on" || shift.premiumMode === "off",
      hasCustomWage: shift.customWage != null && shift.customWage !== "",
      startStr,
      endStr,
      overtimeMinutes,
      overtimeEndStr,
      baseMinutes,
      baseNumerator,
      overtimeNumerator: otNumerator,
      totalMinutes,
      totalNumerator,
      exactWageYen: totalNumerator / 6000,
      shiftRoundedWageYen,
      transportFee,
      bandMinutes,
      bandNumerators,
    };
  }

  function applyMonthlyRounding(totalNumerator, sumOfShiftRoundedYen) {
    switch (state.settings.roundingMode) {
      case "monthly_ceil":
        return Math.floor((totalNumerator + 5999) / 6000);
      case "monthly_floor":
        return Math.floor(totalNumerator / 6000);
      case "shift_round":
        return sumOfShiftRoundedYen;
      case "monthly_round":
      default:
        return Math.floor((totalNumerator + 3000) / 6000);
    }
  }

  /**
   * 指定年月の月間集計を計算する
   */
  function calculateMonthSummary(year, month) {
    const mk = makeMonthKey(year, month);
    const baseWage = getBaseWageForDate(year, month);
    const autoWage = getAutoWageForMonth(year, month);
    const isWageOverridden = hasMonthWageOverride(year, month);
    const extraTransport = Math.round(Number(state.monthExtraTransport[mk] || 0) || 0);
    const daysInMonth = new Date(year, month, 0).getDate();

    let workDays = 0;
    let shiftCount = 0;
    let totalMinutes = 0;
    let overtimeMinutes = 0;
    let totalNumerator = 0;
    let overtimeNumerator = 0;
    let sumShiftRounded = 0;
    let shiftTransportTotal = 0;

    const byType = {};
    for (const fs of FIXED_SHIFTS) {
      byType[fs.id] = {
        id: fs.id,
        name: fs.name,
        colorClass: fs.colorClass,
        count: 0,
        minutes: 0,
        numerator: 0,
        transport: 0,
      };
    }
    byType.custom = {
      id: "custom",
      name: "任意時間",
      colorClass: "shift-custom",
      count: 0,
      minutes: 0,
      numerator: 0,
      transport: 0,
    };

    const byBand = {};
    for (const band of RATE_BANDS) {
      byBand[band.id] = { ...band, minutes: 0, numerator: 0 };
    }

    const dailyMap = {};

    for (let d = 1; d <= daysInMonth; d++) {
      const dateKey = makeDateKey(year, month, d);
      const shifts = state.shiftsByDate[dateKey] || [];
      let dayMinutes = 0;
      let dayNumerator = 0;
      let dayShiftRounded = 0;
      let dayTransport = 0;

      const detailedShifts = shifts.map((sh) => {
        const detail = calculateShiftDetail(sh, baseWage);
        shiftCount += 1;
        totalMinutes += detail.totalMinutes;
        overtimeMinutes += detail.overtimeMinutes;
        totalNumerator += detail.totalNumerator;
        overtimeNumerator += detail.overtimeNumerator;
        sumShiftRounded += detail.shiftRoundedWageYen;
        shiftTransportTotal += detail.transportFee;

        dayMinutes += detail.totalMinutes;
        dayNumerator += detail.totalNumerator;
        dayShiftRounded += detail.shiftRoundedWageYen;
        dayTransport += detail.transportFee;

        const typeBucket = byType[sh.type] || byType.custom;
        typeBucket.count += 1;
        typeBucket.minutes += detail.totalMinutes;
        typeBucket.numerator += detail.totalNumerator;
        typeBucket.transport += detail.transportFee;

        for (const band of RATE_BANDS) {
          const bm = detail.bandMinutes[band.id];
          if (bm > 0) {
            byBand[band.id].minutes += bm;
            byBand[band.id].numerator += detail.bandNumerators[band.id];
          }
        }

        return { ...sh, detail };
      });

      if (shifts.length > 0) {
        workDays += 1;
      }

      const dayWageDisplay =
        state.settings.roundingMode === "shift_round"
          ? dayShiftRounded
          : Math.floor((dayNumerator + 3000) / 6000);

      dailyMap[d] = {
        dateKey,
        shifts: detailedShifts,
        dayMinutes,
        dayNumerator,
        dayWageDisplay,
        dayTransport,
        dayTotalDisplay: dayWageDisplay + dayTransport,
      };
    }

    const wagePay = applyMonthlyRounding(totalNumerator, sumShiftRounded);
    const transportPay = shiftTransportTotal + extraTransport;
    const totalPay = wagePay + transportPay;

    const rawActual = state.monthActualPay[mk];
    const hasActualPay = rawActual != null && rawActual !== "" && !Number.isNaN(Number(rawActual));
    const actualPay = hasActualPay ? Math.max(0, Math.round(Number(rawActual))) : null;
    const effectiveTotalPay = hasActualPay ? actualPay : totalPay;
    const effectiveWagePay = hasActualPay ? Math.max(0, actualPay - transportPay) : wagePay;
    const actualDiff = hasActualPay ? actualPay - totalPay : 0;

    return {
      year,
      month,
      baseWage,
      autoWage,
      isWageOverridden,
      daysInMonth,
      workDays,
      shiftCount,
      totalMinutes,
      overtimeMinutes,
      overtimeNumerator,
      totalNumerator,
      wagePay,
      shiftTransportTotal,
      extraTransport,
      transportPay,
      totalPay,
      hasActualPay,
      actualPay,
      actualDiff,
      effectiveTotalPay,
      effectiveWagePay,
      byType,
      byBand,
      dailyMap,
    };
  }

  function getPeriodMonths(periodStartYear) {
    const months = [{ year: periodStartYear, month: 12 }];
    for (let m = 1; m <= 11; m++) {
      months.push({ year: periodStartYear + 1, month: m });
    }
    return months;
  }

  function calculateAnnualSummary(periodStartYear) {
    const months = getPeriodMonths(periodStartYear);
    const monthSummaries = months.map(({ year, month }) => calculateMonthSummary(year, month));

    let wagePay = 0;
    let transportPay = 0;
    let totalPay = 0;
    let effectiveTotalPay = 0;
    let effectiveWagePay = 0;
    let actualMonthsCount = 0;
    let totalMinutes = 0;
    let overtimeMinutes = 0;
    let workDays = 0;
    let shiftCount = 0;
    let activeMonths = 0;

    for (const ms of monthSummaries) {
      wagePay += ms.wagePay;
      transportPay += ms.transportPay;
      totalPay += ms.totalPay;
      effectiveTotalPay += ms.effectiveTotalPay;
      effectiveWagePay += ms.effectiveWagePay;
      if (ms.hasActualPay) actualMonthsCount += 1;
      totalMinutes += ms.totalMinutes;
      overtimeMinutes += ms.overtimeMinutes;
      workDays += ms.workDays;
      shiftCount += ms.shiftCount;
      if (ms.shiftCount > 0 || ms.extraTransport !== 0 || ms.hasActualPay) activeMonths += 1;
    }

    return {
      periodStartYear,
      periodEndYear: periodStartYear + 1,
      monthSummaries,
      wagePay,
      transportPay,
      totalPay,
      effectiveTotalPay,
      effectiveWagePay,
      actualMonthsCount,
      totalMinutes,
      overtimeMinutes,
      workDays,
      shiftCount,
      activeMonths,
      avgMonthlyPay: activeMonths > 0 ? Math.round(effectiveTotalPay / activeMonths) : 0,
    };
  }

  // --- ストレージ保存・読込（ブラウザ LocalStorage 自動保存） ---

  function buildPayloadObject() {
    return {
      settings: state.settings,
      monthWageOverrides: state.monthWageOverrides,
      monthExtraTransport: state.monthExtraTransport,
      monthActualPay: state.monthActualPay,
      shiftsByDate: state.shiftsByDate,
    };
  }

  function applyParsedPayload(parsed) {
    if (!parsed || typeof parsed !== "object") return false;
    if (parsed.settings && typeof parsed.settings === "object") {
      state.settings = { ...state.settings, ...parsed.settings };
      state.settings.initialWage = Number(state.settings.initialWage ?? DEFAULT_INITIAL_WAGE);
      state.settings.autoRaiseEnabled =
        state.settings.autoRaiseEnabled === false || state.settings.autoRaiseEnabled === "false"
          ? false
          : true;
      state.settings.premiumEnabled =
        state.settings.premiumEnabled === false || state.settings.premiumEnabled === "false"
          ? false
          : true;
      state.settings.annualRaiseAmount = Number(state.settings.annualRaiseAmount ?? DEFAULT_ANNUAL_RAISE);
      state.settings.maxWage = Number(state.settings.maxWage ?? DEFAULT_MAX_WAGE);
      state.settings.baseFiscalYear = Number(state.settings.baseFiscalYear ?? defaultBaseFiscalYear);
      state.settings.targetWall = Number(state.settings.targetWall ?? 1230000);
      state.settings.transportOneWay = Number(state.settings.transportOneWay ?? DEFAULT_TRANSPORT_ONE_WAY);
      state.settings.transportTripMult = Number(state.settings.transportTripMult ?? DEFAULT_TRANSPORT_TRIP_MULT);
    }
    if (parsed.monthWageOverrides && typeof parsed.monthWageOverrides === "object") {
      state.monthWageOverrides = parsed.monthWageOverrides;
    }
    if (parsed.monthExtraTransport && typeof parsed.monthExtraTransport === "object") {
      state.monthExtraTransport = parsed.monthExtraTransport;
    }
    if (parsed.monthActualPay && typeof parsed.monthActualPay === "object") {
      state.monthActualPay = parsed.monthActualPay;
    }
    if (parsed.shiftsByDate && typeof parsed.shiftsByDate === "object") {
      state.shiftsByDate = parsed.shiftsByDate;
    }
    return true;
  }

  function setSyncBadge(mode, text) {
    if (!els || !els.syncStatusBadge) return;
    els.syncStatusBadge.className = "sync-badge" + (mode ? ` ${mode}` : "");
    els.syncStatusBadge.textContent = text;
  }

  function saveState() {
    try {
      const jsonStr = JSON.stringify(buildPayloadObject());
      localStorage.setItem(STORAGE_KEY, jsonStr);
      setSyncBadge("synced", "💾 自動保存済");
    } catch (err) {
      console.error("Failed to save state:", err);
      setSyncBadge("error", "⚠ 保存エラー");
    }
  }

  function initStorage() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        applyParsedPayload(JSON.parse(raw));
      }
      setSyncBadge("synced", "💾 自動保存済");
    } catch (err) {
      console.error("Failed to load state:", err);
      setSyncBadge("error", "⚠ 読込エラー");
    }
  }

  // --- シフト操作 ---

  function addFixedShiftToDate(dateKey, shiftId, overrides = {}) {
    const preset = FIXED_SHIFT_MAP[shiftId];
    if (!preset) return;
    if (!state.shiftsByDate[dateKey]) {
      state.shiftsByDate[dateKey] = [];
    }
    state.shiftsByDate[dateKey].push({
      uid: generateUid(),
      type: preset.id,
      start: preset.start,
      end: preset.end,
      note: "",
      overtimeMinutes: Math.max(0, Math.min(720, Math.round(Number(overrides.overtimeMinutes) || 0))),
      customWage: overrides.customWage != null && overrides.customWage !== "" ? Number(overrides.customWage) : null,
      premiumMode: overrides.premiumMode || "default",
      transportMode: overrides.transportMode || "default",
      customTransport:
        overrides.transportMode === "custom" && overrides.customTransport != null && overrides.customTransport !== ""
          ? Number(overrides.customTransport)
          : null,
    });
    saveState();
  }

  function addCustomShiftToDate(dateKey, start, end, note, overrides = {}) {
    if (!state.shiftsByDate[dateKey]) {
      state.shiftsByDate[dateKey] = [];
    }
    state.shiftsByDate[dateKey].push({
      uid: generateUid(),
      type: "custom",
      start,
      end,
      note: (note || "").trim(),
      overtimeMinutes: Math.max(0, Math.min(720, Math.round(Number(overrides.overtimeMinutes) || 0))),
      customWage: overrides.customWage != null && overrides.customWage !== "" ? Number(overrides.customWage) : null,
      premiumMode: overrides.premiumMode || "default",
      transportMode: overrides.transportMode || "default",
      customTransport:
        overrides.transportMode === "custom" && overrides.customTransport != null && overrides.customTransport !== ""
          ? Number(overrides.customTransport)
          : null,
    });
    saveState();
  }

  function updateShiftFields(dateKey, uid, patch) {
    const list = state.shiftsByDate[dateKey];
    if (!list) return;
    const target = list.find((s) => s.uid === uid);
    if (!target) return;
    Object.assign(target, patch);
    saveState();
  }

  function removeShiftByUid(dateKey, uid) {
    const list = state.shiftsByDate[dateKey];
    if (!list) return;
    state.shiftsByDate[dateKey] = list.filter((s) => s.uid !== uid);
    if (state.shiftsByDate[dateKey].length === 0) {
      delete state.shiftsByDate[dateKey];
    }
    saveState();
  }

  function popLastShiftOnDate(dateKey) {
    const list = state.shiftsByDate[dateKey];
    if (!list || list.length === 0) return;
    list.pop();
    if (list.length === 0) {
      delete state.shiftsByDate[dateKey];
    }
    saveState();
  }

  function clearDateShifts(dateKey) {
    delete state.shiftsByDate[dateKey];
    saveState();
  }

  function clearMonthShifts(year, month) {
    const daysInMonth = new Date(year, month, 0).getDate();
    for (let d = 1; d <= daysInMonth; d++) {
      delete state.shiftsByDate[makeDateKey(year, month, d)];
    }
    delete state.monthExtraTransport[makeMonthKey(year, month)];
    saveState();
  }

  // --- DOM参照 ---

  const els = {
    periodLabel: document.getElementById("periodLabel"),
    prevPeriodBtn: document.getElementById("prevPeriodBtn"),
    nextPeriodBtn: document.getElementById("nextPeriodBtn"),
    syncStatusBadge: document.getElementById("syncStatusBadge"),
    openSettingsBtn: document.getElementById("openSettingsBtn"),

    // スマホ専用UI要素
    mobileHeroTitle: document.getElementById("mobileHeroTitle"),
    mobileHeroMeta: document.getElementById("mobileHeroMeta"),
    mobileHeroTotal: document.getElementById("mobileHeroTotal"),
    mobileHeroWage: document.getElementById("mobileHeroWage"),
    mobileHeroTransport: document.getElementById("mobileHeroTransport"),
    mobileHeroWagePill: document.getElementById("mobileHeroWagePill"),
    mobileHeroPremPill: document.getElementById("mobileHeroPremPill"),
    mobileHeroTrPill: document.getElementById("mobileHeroTrPill"),
    mobileHeroOtPill: document.getElementById("mobileHeroOtPill"),
    mobileHeroActualPill: document.getElementById("mobileHeroActualPill"),
    mobilePrevPeriodBtn: document.getElementById("mobilePrevPeriodBtn"),
    mobileNextPeriodBtn: document.getElementById("mobileNextPeriodBtn"),
    mobilePeriodLabel: document.getElementById("mobilePeriodLabel"),
    mobileExportCsvBtn: document.getElementById("mobileExportCsvBtn"),
    mobileOpenFullSettingsBtn: document.getElementById("mobileOpenFullSettingsBtn"),
    mobileSettingsCsvBtn: document.getElementById("mobileSettingsCsvBtn"),
    mobileBottomNav: document.getElementById("mobileBottomNav"),

    annualTitlePeriod: document.getElementById("annualTitlePeriod"),
    toggleAnnualDetailBtn: document.getElementById("toggleAnnualDetailBtn"),
    annualDetailContainer: document.getElementById("annualDetailContainer"),
    annualTotalPay: document.getElementById("annualTotalPay"),
    annualPayBreakdown: document.getElementById("annualPayBreakdown"),
    annualWageOnlyPay: document.getElementById("annualWageOnlyPay"),
    annualWageNote: document.getElementById("annualWageNote"),
    annualTotalHours: document.getElementById("annualTotalHours"),
    annualShiftAndTransport: document.getElementById("annualShiftAndTransport"),
    wallIncludeTransportSelect: document.getElementById("wallIncludeTransportSelect"),
    targetWallSelect: document.getElementById("targetWallSelect"),
    wallRemaining: document.getElementById("wallRemaining"),
    wallProgressBar: document.getElementById("wallProgressBar"),
    annualMonthsGrid: document.getElementById("annualMonthsGrid"),

    monthTabs: document.getElementById("monthTabs"),

    monthBaseWageBadge: document.getElementById("monthBaseWageBadge"),
    monthRaiseBadge: document.getElementById("monthRaiseBadge"),
    monthPremiumBadge: document.getElementById("monthPremiumBadge"),
    monthTransportBadge: document.getElementById("monthTransportBadge"),
    monthlyHeading: document.getElementById("monthlyHeading"),
    openQuickSimBtn: document.getElementById("openQuickSimBtn"),
    clearMonthBtn: document.getElementById("clearMonthBtn"),

    stampButtons: document.getElementById("stampButtons"),
    stampHintText: document.getElementById("stampHintText"),

    viewCalendarBtn: document.getElementById("viewCalendarBtn"),
    viewListBtn: document.getElementById("viewListBtn"),
    calendarView: document.getElementById("calendarView"),
    calendarGrid: document.getElementById("calendarGrid"),
    listView: document.getElementById("listView"),

    // サイドバー：時給・割増・交通費クイック設定
    openWageDetailSettingsBtn: document.getElementById("openWageDetailSettingsBtn"),
    monthWageOverrideInput: document.getElementById("monthWageOverrideInput"),
    resetMonthWageBtn: document.getElementById("resetMonthWageBtn"),
    monthWageRuleHint: document.getElementById("monthWageRuleHint"),
    premiumEnabledToggle: document.getElementById("premiumEnabledToggle"),
    premiumSwitchLabel: document.getElementById("premiumSwitchLabel"),
    premiumStatusHint: document.getElementById("premiumStatusHint"),
    resetDefaultTransportBtn: document.getElementById("resetDefaultTransportBtn"),
    transportRouteInput: document.getElementById("transportRouteInput"),
    transportOneWayInput: document.getElementById("transportOneWayInput"),
    transportRoundTripPreview: document.getElementById("transportRoundTripPreview"),
    monthExtraTransportInput: document.getElementById("monthExtraTransportInput"),

    // サイドバー：月間集計
    summaryMonthName: document.getElementById("summaryMonthName"),
    monthTotalBoxLabel: document.getElementById("monthTotalBoxLabel"),
    monthTotalPay: document.getElementById("monthTotalPay"),
    monthWageSubtotal: document.getElementById("monthWageSubtotal"),
    monthTransportSubtotal: document.getElementById("monthTransportSubtotal"),
    monthExactPay: document.getElementById("monthExactPay"),
    actualPayBox: document.getElementById("actualPayBox"),
    monthActualPayInput: document.getElementById("monthActualPayInput"),
    clearMonthActualPayBtn: document.getElementById("clearMonthActualPayBtn"),
    monthActualDiffText: document.getElementById("monthActualDiffText"),
    monthDaysAndShifts: document.getElementById("monthDaysAndShifts"),
    monthTotalHours: document.getElementById("monthTotalHours"),
    monthOvertimeText: document.getElementById("monthOvertimeText"),
    monthBaseWageText: document.getElementById("monthBaseWageText"),
    monthTransportDetailText: document.getElementById("monthTransportDetailText"),
    shiftTypeBreakdown: document.getElementById("shiftTypeBreakdown"),
    rateBandBreakdown: document.getElementById("rateBandBreakdown"),

    refWageLabel: document.getElementById("refWageLabel"),
    shiftReferenceBody: document.getElementById("shiftReferenceBody"),
    rateReferenceList: document.getElementById("rateReferenceList"),

    // 日別モーダル
    dayModalBackdrop: document.getElementById("dayModalBackdrop"),
    dayModalTitle: document.getElementById("dayModalTitle"),
    dayModalWageInfo: document.getElementById("dayModalWageInfo"),
    closeDayModalBtn: document.getElementById("closeDayModalBtn"),
    doneDayModalBtn: document.getElementById("doneDayModalBtn"),
    clearDayShiftsBtn: document.getElementById("clearDayShiftsBtn"),
    modalOvertimeInput: document.getElementById("modalOvertimeInput"),
    modalShiftWageInput: document.getElementById("modalShiftWageInput"),
    modalPremiumModeSelect: document.getElementById("modalPremiumModeSelect"),
    modalTransportModeSelect: document.getElementById("modalTransportModeSelect"),
    modalCustomTransportWrap: document.getElementById("modalCustomTransportWrap"),
    modalShiftTransportInput: document.getElementById("modalShiftTransportInput"),
    modalPresetGrid: document.getElementById("modalPresetGrid"),
    customShiftForm: document.getElementById("customShiftForm"),
    customStartInput: document.getElementById("customStartInput"),
    customEndInput: document.getElementById("customEndInput"),
    customNoteInput: document.getElementById("customNoteInput"),
    customShiftPreview: document.getElementById("customShiftPreview"),
    dayModalTotal: document.getElementById("dayModalTotal"),
    dayRegisteredList: document.getElementById("dayRegisteredList"),

    // 一括追加モーダル
    bulkModalBackdrop: document.getElementById("bulkModalBackdrop"),
    closeBulkModalBtn: document.getElementById("closeBulkModalBtn"),
    cancelBulkBtn: document.getElementById("cancelBulkBtn"),
    bulkAddForm: document.getElementById("bulkAddForm"),
    bulkInputsContainer: document.getElementById("bulkInputsContainer"),
    bulkPreviewTotal: document.getElementById("bulkPreviewTotal"),

    // 設定モーダル
    settingsModalBackdrop: document.getElementById("settingsModalBackdrop"),
    closeSettingsModalBtn: document.getElementById("closeSettingsModalBtn"),
    saveSettingsBtn: document.getElementById("saveSettingsBtn"),
    initialWageInput: document.getElementById("initialWageInput"),
    autoRaiseEnabledSelect: document.getElementById("autoRaiseEnabledSelect"),
    autoRaiseDetailGroup: document.getElementById("autoRaiseDetailGroup"),
    annualRaiseInput: document.getElementById("annualRaiseInput"),
    maxWageInput: document.getElementById("maxWageInput"),
    baseFiscalYearField: document.getElementById("baseFiscalYearField"),
    baseFiscalYearSelect: document.getElementById("baseFiscalYearSelect"),
    settingsPremiumSelect: document.getElementById("settingsPremiumSelect"),
    roundingModeSelect: document.getElementById("roundingModeSelect"),
    settingsRouteInput: document.getElementById("settingsRouteInput"),
    settingsOneWayInput: document.getElementById("settingsOneWayInput"),
    settingsTripMultSelect: document.getElementById("settingsTripMultSelect"),
    exportCsvBtn: document.getElementById("exportCsvBtn"),
    exportDataBtn: document.getElementById("exportDataBtn"),
    copyJsonBtn: document.getElementById("copyJsonBtn"),
    importDataInput: document.getElementById("importDataInput"),
    pasteJsonDetails: document.getElementById("pasteJsonDetails"),
    pasteJsonTextarea: document.getElementById("pasteJsonTextarea"),
    applyPasteJsonBtn: document.getElementById("applyPasteJsonBtn"),
    resetAllDataBtn: document.getElementById("resetAllDataBtn"),

    confirmModalBackdrop: document.getElementById("confirmModalBackdrop"),
    confirmModalMessage: document.getElementById("confirmModalMessage"),
    confirmCancelBtn: document.getElementById("confirmCancelBtn"),
    confirmOkBtn: document.getElementById("confirmOkBtn"),
    toastContainer: document.getElementById("toastContainer"),
  };

  // --- トースト通知 ＆ カスタム確認モーダル ---

  function showToast(message, isError = false) {
    if (!els.toastContainer) return;
    const div = document.createElement("div");
    div.className = "toast" + (isError ? " error" : "");
    div.textContent = message;
    els.toastContainer.appendChild(div);
    setTimeout(() => {
      div.remove();
    }, 3000);
  }

  function showConfirmModal(message, onOk) {
    pendingConfirmCallback = onOk;
    els.confirmModalMessage.textContent = message;
    els.confirmModalBackdrop.hidden = false;
  }

  function closeConfirmModal() {
    pendingConfirmCallback = null;
    els.confirmModalBackdrop.hidden = true;
  }

  function exportAnnualCsv() {
    const annual = calculateAnnualSummary(state.periodStartYear);
    const rows = [
      [
        "年月",
        "日付",
        "曜日",
        "シフト種別",
        "開始",
        "終了",
        "超勤(分)",
        "総労働時間(分)",
        "適用時給",
        "割増",
        "給与(円)",
        "交通費(円)",
        "メモ",
      ],
    ];

    for (const ms of annual.monthSummaries) {
      for (let d = 1; d <= ms.daysInMonth; d++) {
        const dayInfo = ms.dailyMap[d];
        const dow = WEEKDAYS[new Date(ms.year, ms.month - 1, d).getDay()];
        for (const sh of dayInfo.shifts) {
          const meta = getShiftBadgeMeta(sh);
          rows.push([
            `${ms.year}/${pad2(ms.month)}`,
            `${ms.year}-${pad2(ms.month)}-${pad2(d)}`,
            dow,
            meta.label,
            sh.detail.startStr,
            sh.detail.overtimeMinutes > 0 ? `${sh.detail.endStr}(超勤→${sh.detail.overtimeEndStr})` : sh.detail.endStr,
            String(sh.detail.overtimeMinutes),
            String(sh.detail.totalMinutes),
            String(sh.detail.appliedWage),
            sh.detail.premiumActive ? "ON" : "OFF",
            String(Math.round((sh.detail.totalNumerator / 6000) * 100) / 100),
            String(sh.detail.transportFee),
            sh.note || "",
          ]);
        }
      }
      if (ms.extraTransport !== 0) {
        rows.push([
          `${ms.year}/${pad2(ms.month)}`,
          "",
          "",
          "月別交通費調整",
          "",
          "",
          "0",
          "0",
          "",
          "",
          "0",
          String(ms.extraTransport),
          "",
        ]);
      }
    }

    rows.push([]);
    rows.push([
      "【月別集計】",
      "出勤日数",
      "勤務回数",
      "総労働時間",
      "うち超勤時間",
      "給与見込(円)",
      "交通費見込(円)",
      "計算見込総額(円)",
      "実際にもらった金額(円)",
      "差額(実額-見込)",
    ]);
    for (const ms of annual.monthSummaries) {
      rows.push([
        `${ms.year}年${ms.month}月`,
        `${ms.workDays}日`,
        `${ms.shiftCount}回`,
        formatDuration(ms.totalMinutes),
        formatDuration(ms.overtimeMinutes),
        String(ms.wagePay),
        String(ms.transportPay),
        String(ms.totalPay),
        ms.hasActualPay ? String(ms.actualPay) : "未入力",
        ms.hasActualPay ? String(ms.actualDiff) : "-",
      ]);
    }
    rows.push([
      `年間合計(${annual.periodStartYear}/12〜${annual.periodEndYear}/11)`,
      `${annual.workDays}日`,
      `${annual.shiftCount}回`,
      formatDuration(annual.totalMinutes),
      formatDuration(annual.overtimeMinutes),
      String(annual.wagePay),
      String(annual.transportPay),
      String(annual.totalPay),
      String(annual.effectiveTotalPay),
      String(annual.effectiveTotalPay - annual.totalPay),
    ]);

    const csvContent =
      "\uFEFF" +
      rows
        .map((r) => r.map((cell) => `"${String(cell ?? "").replace(/"/g, '""')}"`).join(","))
        .join("\r\n");

    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `baito-summary-${annual.periodStartYear}12-${annual.periodEndYear}11.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast("CSVファイルを出力しました");
  }

  // --- 描画処理 ---

  function getShiftBadgeMeta(shift) {
    if (shift.type !== "custom" && FIXED_SHIFT_MAP[shift.type]) {
      const fs = FIXED_SHIFT_MAP[shift.type];
      return {
        label: fs.name,
        timeText: `${fs.start}〜${fs.end}`,
        colorClass: fs.colorClass,
      };
    }
    return {
      label: shift.note ? `任意(${shift.note})` : "任意",
      timeText: `${shift.start}〜${shift.end}`,
      colorClass: "shift-custom",
    };
  }

  function renderAnnualSection(annual) {
    const periodStr = `${annual.periodStartYear}年12月 〜 ${annual.periodEndYear}年11月`;
    els.periodLabel.textContent = periodStr;
    els.mobilePeriodLabel.textContent = `${annual.periodStartYear}年12月〜${annual.periodEndYear}年11月`;
    els.annualTitlePeriod.textContent = `${annual.periodStartYear}年12月〜${annual.periodEndYear}年11月`;

    els.annualTotalPay.textContent = formatYen(annual.effectiveTotalPay);
    if (annual.actualMonthsCount > 0) {
      const diff = annual.effectiveTotalPay - annual.totalPay;
      const sign = diff > 0 ? "+" : "";
      els.annualPayBreakdown.textContent = `実額反映(${annual.actualMonthsCount}ヶ月) ／ 見込計 ${formatYen(
        annual.totalPay
      )} (${sign}${formatYen(diff)})`;
    } else {
      els.annualPayBreakdown.textContent = `給与: ${formatYen(annual.wagePay)} ／ 交通費: ${formatYen(
        annual.transportPay
      )}`;
    }

    els.annualWageOnlyPay.textContent = formatYen(annual.effectiveWagePay);

    const decWage = getBaseWageForDate(annual.periodStartYear, 12);
    const aprWage = getBaseWageForDate(annual.periodEndYear, 4);
    if (decWage !== aprWage) {
      els.annualWageNote.textContent = `12〜3月: ${decWage.toLocaleString()}円 ／ 4〜11月: ${aprWage.toLocaleString()}円`;
    } else {
      els.annualWageNote.textContent = `期間内の基本時給: ${decWage.toLocaleString()}円`;
    }

    els.annualTotalHours.textContent = formatDuration(annual.totalMinutes);
    const otNote = annual.overtimeMinutes > 0 ? ` (超勤${formatDuration(annual.overtimeMinutes)})` : "";
    els.annualShiftAndTransport.textContent = `${annual.workDays}日(${annual.shiftCount}回)${otNote} ／ 交: ${formatYen(
      annual.transportPay
    )}`;

    // 扶養・目標ゲージ（実額入力済みの月は実額を優先して判定）
    els.targetWallSelect.value = String(state.settings.targetWall);
    els.wallIncludeTransportSelect.value = state.settings.wallIncludeTransport || "wage_only";

    const wall = state.settings.targetWall;
    const comparedAmount =
      state.settings.wallIncludeTransport === "with_transport" ? annual.effectiveTotalPay : annual.effectiveWagePay;
    const diff = wall - comparedAmount;
    const ratio = Math.min(100, Math.max(0, (comparedAmount / wall) * 100));

    if (diff >= 0) {
      els.wallRemaining.textContent = `残り ${formatYen(diff)}`;
    } else {
      els.wallRemaining.textContent = `超過 +${formatYen(Math.abs(diff))}`;
    }

    els.wallProgressBar.style.width = `${ratio.toFixed(1)}%`;
    els.wallProgressBar.classList.remove("warn", "over");
    if (comparedAmount > wall) {
      els.wallProgressBar.classList.add("over");
    } else if (ratio >= 85) {
      els.wallProgressBar.classList.add("warn");
    }

    // 12ヶ月カード一覧
    const maxMonthPay = Math.max(1, ...annual.monthSummaries.map((m) => m.effectiveTotalPay));
    els.annualMonthsGrid.innerHTML = "";

    for (const ms of annual.monthSummaries) {
      const isSelected = ms.year === state.selectedYear && ms.month === state.selectedMonth;
      const isRaised = ms.baseWage > Number(state.settings.initialWage);
      const barPct = Math.round((ms.effectiveTotalPay / maxMonthPay) * 100);

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `annual-month-card${isSelected ? " active" : ""}`;
      const tagHtml = ms.hasActualPay
        ? '<span class="am-wage-tag actual">実額</span>'
        : `<span class="am-wage-tag${isRaised || ms.isWageOverridden ? " raised" : ""}">¥${ms.baseWage.toLocaleString()}</span>`;
      const metaHtml = ms.hasActualPay
        ? `見込${formatYen(ms.totalPay)} (${ms.actualDiff >= 0 ? "+" : ""}${formatYen(ms.actualDiff)})`
        : `給与${formatYen(ms.wagePay)} / 交${formatYen(ms.transportPay)}`;

      btn.innerHTML = `
        <div class="am-top">
          <span>${ms.year}年${ms.month}月</span>
          ${tagHtml}
        </div>
        <div class="am-pay">${formatYen(ms.effectiveTotalPay)}</div>
        <div class="am-meta">${metaHtml}</div>
        <div class="am-bar-track"><div class="am-bar-fill" style="width:${barPct}%"></div></div>
      `;
      btn.addEventListener("click", () => {
        state.selectedYear = ms.year;
        state.selectedMonth = ms.month;
        if (window.innerWidth <= 768) {
          state.mobileTab = "shift";
        }
        renderAll();
      });
      els.annualMonthsGrid.appendChild(btn);
    }
  }

  function renderMonthTabs(annual) {
    els.monthTabs.innerHTML = "";
    const decWage = getBaseWageForDate(annual.periodStartYear, 12);

    for (const ms of annual.monthSummaries) {
      const isSelected = ms.year === state.selectedYear && ms.month === state.selectedMonth;
      const showAprRaise = ms.month === 4 && state.settings.autoRaiseEnabled && ms.autoWage > decWage;

      const tab = document.createElement("button");
      tab.type = "button";
      tab.className = `month-tab${isSelected ? " active" : ""}`;
      tab.innerHTML = `
        <span class="month-tab-label">
          ${ms.month}月
          ${showAprRaise ? '<span class="raise-dot" title="4月1日昇給">昇給</span>' : ""}
          ${ms.hasActualPay ? '<span class="actual-dot" title="実支給額入力済">実</span>' : ""}
        </span>
        <span class="month-tab-sub">${formatYen(ms.effectiveTotalPay)}</span>
      `;
      tab.addEventListener("click", () => {
        state.selectedYear = ms.year;
        state.selectedMonth = ms.month;
        renderAll();
      });
      els.monthTabs.appendChild(tab);
    }
  }

  function renderStampPalette() {
    els.stampButtons.innerHTML = "";

    const items = [
      { id: "detail", label: "詳細・任意時間", mobileLabel: "詳細", sub: "時給・交通費変更も可" },
      ...FIXED_SHIFTS.map((s) => ({
        id: s.id,
        label: s.name,
        sub: `${s.start}〜${s.end}`,
        colorClass: s.colorClass,
      })),
      { id: "erase", label: "1件削除", mobileLabel: "削除", sub: "クリックで消去" },
    ];

    for (const item of items) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `stamp-btn${state.activeStamp === item.id ? " active" : ""}`;
      if (item.colorClass) {
        btn.innerHTML = `
          <span class="shift-pill ${item.colorClass}">${item.label}</span>
          <span class="stamp-time">${item.sub}</span>
        `;
      } else {
        const icon = item.id === "detail" ? "✎" : "⌫";
        btn.innerHTML = `
          <span class="cal-tag-desktop">${icon} ${item.label}</span>
          <span class="cal-tag-mobile">${icon}${item.mobileLabel || item.label}</span>
          <span class="stamp-time">${item.sub}</span>
        `;
      }

      btn.addEventListener("click", () => {
        state.activeStamp = state.activeStamp === item.id && item.id !== "detail" ? "detail" : item.id;
        renderStampPalette();
      });
      els.stampButtons.appendChild(btn);
    }

    const defaultTr = getDefaultShiftTransport();
    const isMobile = window.innerWidth <= 768;
    if (state.activeStamp === "detail") {
      els.stampHintText.textContent = isMobile
        ? "日付タップで詳細・任意編集"
        : "日付をクリックすると、固定/任意シフト追加や時給・交通費の個別編集が開きます";
    } else if (state.activeStamp === "erase") {
      els.stampHintText.textContent = isMobile
        ? "削除モード中"
        : "【削除モード】日付をクリックすると、その日の末尾のシフトを1件削除します";
    } else {
      const fs = FIXED_SHIFT_MAP[state.activeStamp];
      els.stampHintText.textContent = isMobile
        ? `${fs.name}を選択中`
        : `【${fs.name}（${fs.start}〜${fs.end}）スタンプ選択中】クリックで連続登録（基本交通費 ¥${defaultTr.toLocaleString()}/回 自動付与）`;
    }
  }

  function handleDayCellAction(dateKey, event) {
    if (state.activeStamp === "detail" || (event && event.shiftKey)) {
      openDayModal(dateKey);
      return;
    }
    if (state.activeStamp === "erase") {
      popLastShiftOnDate(dateKey);
      renderAll();
      return;
    }
    if (FIXED_SHIFT_MAP[state.activeStamp]) {
      addFixedShiftToDate(dateKey, state.activeStamp);
      renderAll();
    }
  }

  function renderCalendarAndList(monthSummary) {
    const { year, month, baseWage, isWageOverridden, daysInMonth, dailyMap } = monthSummary;

    els.monthlyHeading.textContent = `${year}年${month}月のシフト・給料`;
    els.monthBaseWageBadge.textContent = isWageOverridden
      ? `この月の指定時給 ${baseWage.toLocaleString()}円`
      : `基本時給 ${baseWage.toLocaleString()}円`;
    els.monthRaiseBadge.hidden = !(
      !isWageOverridden &&
      state.settings.autoRaiseEnabled &&
      baseWage > Number(state.settings.initialWage)
    );

    const premOn = Boolean(state.settings.premiumEnabled);
    els.monthPremiumBadge.textContent = premOn ? "時間帯割増 ON" : "時間帯割増 OFF (一律×1.00)";
    els.monthPremiumBadge.classList.toggle("off", !premOn);

    const routeName = state.settings.transportRoute || "基本交通費";
    const perShiftTr = getDefaultShiftTransport();
    const multLabel =
      Number(state.settings.transportTripMult) === 2
        ? "往復"
        : Number(state.settings.transportTripMult) === 1
        ? "片道"
        : "なし";
    els.monthTransportBadge.textContent = `交通費: ${routeName} ${multLabel}${perShiftTr.toLocaleString()}円/勤務`;

    // ビュー切替
    const isCal = state.viewMode === "calendar";
    els.viewCalendarBtn.classList.toggle("active", isCal);
    els.viewListBtn.classList.toggle("active", !isCal);
    els.calendarView.hidden = !isCal;
    els.listView.hidden = isCal;

    // 1. カレンダーグリッド描画
    els.calendarGrid.innerHTML = "";
    const firstDow = new Date(year, month - 1, 1).getDay();

    for (let i = 0; i < firstDow; i++) {
      const emptyCell = document.createElement("div");
      emptyCell.className = "cal-cell empty";
      els.calendarGrid.appendChild(emptyCell);
    }

    for (let d = 1; d <= daysInMonth; d++) {
      const dow = new Date(year, month - 1, d).getDay();
      const dayInfo = dailyMap[d];
      const isToday = year === todayYear && month === todayMonth && d === todayDate;

      const cell = document.createElement("button");
      cell.type = "button";
      const classes = ["cal-cell"];
      if (dow === 0) classes.push("sun");
      if (dow === 6) classes.push("sat");
      if (dayInfo.shifts.length > 0) classes.push("has-shift");
      if (isToday) classes.push("today");
      cell.className = classes.join(" ");

      const tagsHtml = dayInfo.shifts
        .map((sh) => {
          const meta = getShiftBadgeMeta(sh);
          const otMin = sh.detail.overtimeMinutes;
          const otSuffixDesktop = otMin > 0 ? `+超勤${otMin}分` : "";
          const otSuffixMobile = otMin > 0 ? `+${otMin}` : "";
          const labelText = `${meta.label} ${meta.timeText}${otSuffixDesktop} (時給¥${sh.detail.appliedWage} / 交通費¥${sh.detail.transportFee})`;
          const desktopTxt =
            sh.type === "custom"
              ? `${sh.start}~${sh.end}${otSuffixDesktop}`
              : `${meta.label}${otSuffixDesktop} (${sh.start}~)`;
          const mobileTxt = (sh.type === "custom" ? sh.start : meta.label) + otSuffixMobile;
          return `<div class="cal-shift-tag ${meta.colorClass}" title="${escapeHtml(labelText)}"><span class="cal-tag-desktop">${escapeHtml(
            desktopTxt
          )}</span><span class="cal-tag-mobile">${escapeHtml(mobileTxt)}</span></div>`;
        })
        .join("");

      cell.innerHTML = `
        <div>
          <div class="cal-day-top">
            <span class="cal-day-num">${d}</span>
            <span class="cal-add-hint">＋編集</span>
          </div>
          <div class="cal-shifts">${tagsHtml}</div>
        </div>
        ${
          dayInfo.shifts.length > 0
            ? `<div class="cal-day-pay" title="給与 ${formatYen(dayInfo.dayWageDisplay)} + 交通費 ${formatYen(
                dayInfo.dayTransport
              )}">${formatYen(dayInfo.dayTotalDisplay)}</div>`
            : ""
        }
      `;

      cell.addEventListener("click", (e) => handleDayCellAction(dayInfo.dateKey, e));
      cell.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        openDayModal(dayInfo.dateKey);
      });

      els.calendarGrid.appendChild(cell);
    }

    // 2. 日別リスト表示描画
    els.listView.innerHTML = "";
    for (let d = 1; d <= daysInMonth; d++) {
      const dow = new Date(year, month - 1, d).getDay();
      const dayInfo = dailyMap[d];
      const dowClass = dow === 0 ? "sun" : dow === 6 ? "sat" : "";

      const row = document.createElement("div");
      row.className = "day-list-row";

      const pillsHtml =
        dayInfo.shifts.length > 0
          ? dayInfo.shifts
              .map((sh) => {
                const meta = getShiftBadgeMeta(sh);
                const otInfo = sh.detail.overtimeMinutes > 0 ? ` (+超勤${sh.detail.overtimeMinutes}分)` : "";
                const customInfo = sh.detail.hasCustomWage ? ` @¥${sh.detail.appliedWage}` : "";
                const premInfo = sh.detail.hasCustomPremium ? (sh.detail.premiumActive ? " [割増ON]" : " [割増OFF]") : "";
                return `<span class="shift-pill ${meta.colorClass}">${escapeHtml(meta.label)} ${escapeHtml(
                  meta.timeText + otInfo + customInfo + premInfo
                )} (交¥${sh.detail.transportFee})</span>`;
              })
              .join("")
          : '<span class="day-list-empty">シフトなし（クリックして追加）</span>';

      row.innerHTML = `
        <div class="day-list-date ${dowClass}">${month}/${d}（${WEEKDAYS[dow]}）</div>
        <div class="day-list-shifts">${pillsHtml}</div>
        <div class="day-list-hours">${dayInfo.dayMinutes > 0 ? formatDuration(dayInfo.dayMinutes) : "-"}</div>
        <div class="day-list-pay">${dayInfo.shifts.length > 0 ? formatYen(dayInfo.dayTotalDisplay) : "¥0"}</div>
      `;
      row.addEventListener("click", (e) => handleDayCellAction(dayInfo.dateKey, e));
      els.listView.appendChild(row);
    }
  }

  function renderQuickConfigCard(monthSummary) {
    const { year, month, baseWage, autoWage, isWageOverridden, extraTransport } = monthSummary;

    if (document.activeElement !== els.monthWageOverrideInput) {
      els.monthWageOverrideInput.value = String(baseWage);
    }
    els.resetMonthWageBtn.hidden = !isWageOverridden;

    if (isWageOverridden) {
      els.monthWageRuleHint.textContent = `※この月のみ ${baseWage.toLocaleString()}円 に個別指定中（自動計算値: ${autoWage.toLocaleString()}円）`;
    } else if (state.settings.autoRaiseEnabled) {
      els.monthWageRuleHint.textContent = `初期${Number(
        state.settings.initialWage
      ).toLocaleString()}円・毎年4/1に+${Number(state.settings.annualRaiseAmount).toLocaleString()}円（上限${Number(
        state.settings.maxWage
      ).toLocaleString()}円）`;
    } else {
      els.monthWageRuleHint.textContent = `基本時給 ${Number(
        state.settings.initialWage
      ).toLocaleString()}円（4/1自動昇給OFF）`;
    }

    const premOn = Boolean(state.settings.premiumEnabled);
    els.premiumEnabledToggle.checked = premOn;
    els.premiumSwitchLabel.textContent = premOn ? "ON" : "OFF";
    els.premiumStatusHint.textContent = premOn
      ? "ON: 時間帯に応じて ×1.00〜×1.45 を自動適用中"
      : "OFF: 全時間帯を一律 ×1.00（通常時給）で計算中";

    if (document.activeElement !== els.transportRouteInput) {
      els.transportRouteInput.value = state.settings.transportRoute || "";
    }
    if (document.activeElement !== els.transportOneWayInput) {
      els.transportOneWayInput.value = String(state.settings.transportOneWay ?? 0);
    }

    const oneWay = Math.max(0, Number(state.settings.transportOneWay) || 0);
    const mult = Number(state.settings.transportTripMult ?? 2);
    const perShift = getDefaultShiftTransport();
    if (mult === 2) {
      els.transportRoundTripPreview.innerHTML = `1回の勤務につき1往復: <strong>${perShift.toLocaleString()}円</strong>（片道${oneWay.toLocaleString()}円×2）`;
    } else if (mult === 1) {
      els.transportRoundTripPreview.innerHTML = `1回の勤務につき片道: <strong>${perShift.toLocaleString()}円</strong>`;
    } else {
      els.transportRoundTripPreview.innerHTML = `基本交通費: <strong>0円</strong>（支給なし設定）`;
    }

    const isDefaultTransport =
      state.settings.transportRoute === DEFAULT_TRANSPORT_ROUTE &&
      Number(state.settings.transportOneWay) === DEFAULT_TRANSPORT_ONE_WAY &&
      Number(state.settings.transportTripMult) === DEFAULT_TRANSPORT_TRIP_MULT;
    els.resetDefaultTransportBtn.hidden = isDefaultTransport;

    const mk = makeMonthKey(year, month);
    if (document.activeElement !== els.monthExtraTransportInput) {
      els.monthExtraTransportInput.value = String(state.monthExtraTransport[mk] ?? extraTransport ?? 0);
    }
  }

  function renderMonthlySidebar(monthSummary) {
    renderQuickConfigCard(monthSummary);

    const {
      year,
      month,
      baseWage,
      isWageOverridden,
      workDays,
      shiftCount,
      totalMinutes,
      overtimeMinutes,
      overtimeNumerator,
      totalNumerator,
      wagePay,
      shiftTransportTotal,
      extraTransport,
      transportPay,
      totalPay,
      hasActualPay,
      actualPay,
      actualDiff,
      byType,
      byBand,
    } = monthSummary;

    els.summaryMonthName.textContent = `${month}月`;
    els.monthTotalBoxLabel.textContent = "計算上の総支給見込額（給与＋交通費）";
    els.monthTotalPay.textContent = formatYen(totalPay);
    els.monthWageSubtotal.textContent = formatYen(wagePay);
    els.monthTransportSubtotal.textContent = formatYen(transportPay);

    // 実際にもらった金額ボックスの描画
    const mk = makeMonthKey(year, month);
    if (document.activeElement !== els.monthActualPayInput) {
      els.monthActualPayInput.value = hasActualPay ? String(actualPay) : "";
    }
    els.actualPayBox.classList.toggle("empty", !hasActualPay);
    els.clearMonthActualPayBtn.hidden = !hasActualPay;
    if (hasActualPay) {
      const sign = actualDiff > 0 ? "+" : "";
      els.monthActualDiffText.hidden = false;
      els.monthActualDiffText.classList.toggle("neg", actualDiff < 0);
      els.monthActualDiffText.textContent = `計算見込 ${formatYen(totalPay)} との差額: ${sign}${formatYen(
        actualDiff
      )}（年間集計に実額を反映中）`;
    } else {
      els.monthActualDiffText.hidden = true;
      els.monthActualDiffText.textContent = "";
    }

    const exactVal = totalNumerator / 6000;
    if (!Number.isInteger(exactVal) && totalNumerator > 0) {
      els.monthExactPay.textContent = `給与の端数処理前: ${formatExactYen(totalNumerator)}`;
    } else {
      els.monthExactPay.textContent = "";
    }

    els.monthDaysAndShifts.textContent = `${workDays}日 / ${shiftCount}回`;
    els.monthTotalHours.textContent = formatDuration(totalMinutes);
    els.monthOvertimeText.textContent =
      overtimeMinutes > 0
        ? `${formatDuration(overtimeMinutes)} / ${formatExactYen(overtimeNumerator)}`
        : "0時間00分 / ¥0";
    els.monthBaseWageText.textContent = `${baseWage.toLocaleString()}円${isWageOverridden ? " (月別指定)" : ""}`;

    if (extraTransport !== 0) {
      const sign = extraTransport > 0 ? "+" : "";
      els.monthTransportDetailText.textContent = `勤務分 ${formatYen(
        shiftTransportTotal
      )} (${shiftCount}回) / 調整 ${sign}${extraTransport.toLocaleString()}円`;
    } else {
      els.monthTransportDetailText.textContent = `${formatYen(shiftTransportTotal)}（${shiftCount}回勤務）`;
    }

    // シフト種別ごとの内訳
    els.shiftTypeBreakdown.innerHTML = "";
    const activeTypes = Object.values(byType).filter((t) => t.count > 0);
    if (activeTypes.length === 0) {
      els.shiftTypeBreakdown.innerHTML = '<div class="help-text">まだシフトが登録されていません</div>';
    } else {
      for (const item of activeTypes) {
        const div = document.createElement("div");
        div.className = "breakdown-item";
        div.innerHTML = `
          <div class="breakdown-left">
            <span class="shift-pill ${item.colorClass}">${escapeHtml(item.name)}</span>
            <span>× ${item.count}回</span>
          </div>
          <div class="breakdown-right">
            ${formatExactYen(item.numerator)}
            <span class="breakdown-sub">(+交${formatYen(item.transport)})</span>
          </div>
        `;
        els.shiftTypeBreakdown.appendChild(div);
      }
    }

    // 時間帯割増別の内訳
    els.rateBandBreakdown.innerHTML = "";
    const activeBands = Object.values(byBand).filter((b) => b.minutes > 0);
    if (activeBands.length === 0) {
      els.rateBandBreakdown.innerHTML = '<div class="help-text">シフトを入力すると時間帯別内訳が表示されます</div>';
    } else {
      const premOn = Boolean(state.settings.premiumEnabled);
      for (const band of activeBands) {
        const effMult100 = premOn ? band.mult100 : 100;
        const hourlyWithMult = (baseWage * effMult100) / 100;
        const hourlyStr = Number.isInteger(hourlyWithMult)
          ? `${hourlyWithMult.toLocaleString()}円/h`
          : `${hourlyWithMult.toFixed(1)}円/h`;
        const multLabel = premOn ? `${band.multText} (${hourlyStr})` : `×1.00 割増OFF (${hourlyStr})`;

        const div = document.createElement("div");
        div.className = "breakdown-item";
        div.innerHTML = `
          <div class="breakdown-left">
            <strong>${band.label}</strong>
            <span class="am-wage-tag">${multLabel}</span>
          </div>
          <div class="breakdown-right">
            ${formatDuration(band.minutes)}
            <span class="breakdown-sub">${formatExactYen(band.numerator)}</span>
          </div>
        `;
        els.rateBandBreakdown.appendChild(div);
      }
    }

    // 右下：固定シフト単価早見表
    const defaultTr = getDefaultShiftTransport();
    const premOn = Boolean(state.settings.premiumEnabled);
    els.refWageLabel.textContent = `時給${baseWage.toLocaleString()}円・割増${premOn ? "ON" : "OFF"}`;
    els.shiftReferenceBody.innerHTML = "";
    for (const fs of FIXED_SHIFTS) {
      const detail = calculateShiftDetail({ type: fs.id }, baseWage);
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td><span class="shift-pill ${fs.colorClass}">${fs.name}</span></td>
        <td>${fs.start}〜${fs.end} <span class="breakdown-sub">(${(detail.totalMinutes / 60).toFixed(1)}h)</span></td>
        <td class="num">${formatExactYen(detail.totalNumerator)}<div class="breakdown-sub">+交¥${defaultTr.toLocaleString()}</div></td>
      `;
      els.shiftReferenceBody.appendChild(tr);
    }

    els.rateReferenceList.innerHTML = "";
    for (const band of RATE_BANDS) {
      const div = document.createElement("div");
      div.className = `rate-chip${premOn ? "" : " disabled"}`;
      div.innerHTML = `<span>${band.label}</span><strong>${premOn ? band.multText : "×1.00"}</strong>`;
      els.rateReferenceList.appendChild(div);
    }
  }

  // --- 日別編集モーダル ---

  function parseDateKey(dateKey) {
    const [y, m, d] = dateKey.split("-").map(Number);
    return { year: y, month: m, day: d };
  }

  function getModalNewShiftOverrides() {
    const overtimeMinutes = Math.max(0, Math.min(720, Math.round(Number(els.modalOvertimeInput.value) || 0)));
    const rawWage = els.modalShiftWageInput.value.trim();
    const customWage = rawWage !== "" ? Math.max(0, Number(rawWage) || 0) : null;
    const premiumMode = els.modalPremiumModeSelect.value || "default";
    const transportMode = els.modalTransportModeSelect.value || "default";
    const customTransport =
      transportMode === "custom" ? Math.max(0, Math.round(Number(els.modalShiftTransportInput.value) || 0)) : null;
    return { overtimeMinutes, customWage, premiumMode, transportMode, customTransport };
  }

  function syncModalTransportSelectLabels() {
    const perRound = getDefaultShiftTransport();
    const oneWay = Math.max(0, Number(state.settings.transportOneWay) || 0);
    const opts = els.modalTransportModeSelect.options;
    if (opts[0]) opts[0].textContent = `基本（${perRound.toLocaleString()}円）`;
    if (opts[1]) opts[1].textContent = `片道のみ（${oneWay.toLocaleString()}円）`;
    els.modalCustomTransportWrap.hidden = els.modalTransportModeSelect.value !== "custom";

    const premOpts = els.modalPremiumModeSelect.options;
    if (premOpts[0]) {
      premOpts[0].textContent = `全体設定（現在:${state.settings.premiumEnabled ? "ON" : "OFF"}）`;
    }
  }

  function openDayModal(dateKey) {
    state.editingDateKey = dateKey;
    els.modalOvertimeInput.value = "0";
    els.modalShiftWageInput.value = "";
    els.modalPremiumModeSelect.value = "default";
    els.modalTransportModeSelect.value = "default";
    els.modalShiftTransportInput.value = String(getDefaultShiftTransport());
    syncModalTransportSelectLabels();
    els.dayModalBackdrop.hidden = false;
    renderDayModal();
  }

  function closeDayModal() {
    state.editingDateKey = null;
    els.dayModalBackdrop.hidden = true;
  }

  function updateCustomShiftPreview() {
    if (!state.editingDateKey) return;
    const { year, month } = parseDateKey(state.editingDateKey);
    const baseWage = getBaseWageForDate(year, month);
    const start = els.customStartInput.value;
    const end = els.customEndInput.value;
    if (!start || !end) {
      els.customShiftPreview.textContent = "時刻を入力してください";
      return;
    }
    const overrides = getModalNewShiftOverrides();
    const detail = calculateShiftDetail({ type: "custom", start, end, ...overrides }, baseWage);
    const overnightNote = parseTimeToMinutes(end) <= parseTimeToMinutes(start) ? "（日またぎ/24時）" : "";
    els.customShiftPreview.textContent = `${formatDuration(detail.totalMinutes)}${overnightNote} ／ 給与 ${formatExactYen(
      detail.totalNumerator
    )} ＋ 交通費 ¥${detail.transportFee.toLocaleString()}`;
  }

  function renderDayModal() {
    if (!state.editingDateKey) return;
    const { year, month, day } = parseDateKey(state.editingDateKey);
    const dow = new Date(year, month - 1, day).getDay();
    const baseWage = getBaseWageForDate(year, month);
    const defaultTr = getDefaultShiftTransport();
    const routeName = state.settings.transportRoute || "基本";

    els.dayModalTitle.textContent = `${year}年${month}月${day}日（${WEEKDAYS[dow]}）のシフト編集`;
    els.dayModalWageInfo.textContent = `月の基本時給: ${baseWage.toLocaleString()}円 ／ 割増: ${
      state.settings.premiumEnabled ? "ON" : "OFF"
    } ／ 基本交通費: ${routeName} ${defaultTr.toLocaleString()}円/勤務`;
    els.modalShiftWageInput.placeholder = `${baseWage}（基本）`;

    syncModalTransportSelectLabels();

    const overrides = getModalNewShiftOverrides();

    // 固定シフト追加ボタン群
    els.modalPresetGrid.innerHTML = "";
    for (const fs of FIXED_SHIFTS) {
      const detail = calculateShiftDetail({ type: fs.id, ...overrides }, baseWage);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "preset-add-btn";
      const otLabel = detail.overtimeMinutes > 0 ? `+${detail.overtimeMinutes}分` : "";
      btn.innerHTML = `
        <span class="shift-pill ${fs.colorClass}">＋ ${fs.name}${otLabel ? ` (${otLabel})` : ""}</span>
        <span class="preset-add-time">${fs.start}〜${detail.overtimeMinutes > 0 ? detail.overtimeEndStr : fs.end}</span>
        <span class="preset-add-pay">${formatExactYen(detail.totalNumerator)} <span class="breakdown-sub">+交¥${
        detail.transportFee
      }</span></span>
      `;
      btn.addEventListener("click", () => {
        addFixedShiftToDate(state.editingDateKey, fs.id, getModalNewShiftOverrides());
        renderDayModal();
        renderAll();
      });
      els.modalPresetGrid.appendChild(btn);
    }

    updateCustomShiftPreview();

    // 登録済みシフト一覧（その場で時給・交通費も個別変更可能）
    const list = state.shiftsByDate[state.editingDateKey] || [];
    els.dayRegisteredList.innerHTML = "";
    let dayTotalNumerator = 0;
    let dayTotalTransport = 0;

    if (list.length === 0) {
      els.dayRegisteredList.innerHTML = '<div class="help-text">この日に登録されているシフトはありません。</div>';
    } else {
      for (const sh of list) {
        const detail = calculateShiftDetail(sh, baseWage);
        dayTotalNumerator += detail.totalNumerator;
        dayTotalTransport += detail.transportFee;
        const meta = getShiftBadgeMeta(sh);

        const otText =
          detail.overtimeMinutes > 0
            ? ` ＋ 超勤${detail.overtimeMinutes}分(〜${detail.overtimeEndStr})`
            : "";

        const row = document.createElement("div");
        row.className = "registered-item-col";
        row.innerHTML = `
          <div class="registered-item-top">
            <div class="reg-info">
              <span class="shift-pill ${meta.colorClass}">${escapeHtml(meta.label)}</span>
              <span class="reg-time">${escapeHtml(detail.startStr)}〜${escapeHtml(detail.endStr)}${escapeHtml(
          otText
        )}（計${formatDuration(detail.totalMinutes)}）</span>
            </div>
            <div class="reg-right">
              <span class="reg-pay">給与 ${formatExactYen(detail.totalNumerator)} + 交¥${detail.transportFee.toLocaleString()}</span>
              <button type="button" class="danger-ghost-btn btn-sm" data-action="delete">削除</button>
            </div>
          </div>
          <div class="registered-item-controls">
            <label class="inline-mini-field">
              <span>超勤:</span>
              <input type="number" min="0" max="720" step="1" data-action="edit-overtime" value="${
                detail.overtimeMinutes
              }" style="width:60px;" />
              <span>分</span>
            </label>
            <button type="button" class="ot-quick-btn ot-quick-btn-xs" data-action="add-ot-15">+15分</button>
            <button type="button" class="ot-quick-btn ot-quick-btn-xs" data-action="add-ot-30">+30分</button>
            <label class="inline-mini-field">
              <span>時給:</span>
              <input type="number" min="0" max="50000" step="1" data-action="edit-wage" placeholder="${baseWage}" value="${
          sh.customWage != null && sh.customWage !== "" ? sh.customWage : ""
        }" />
              <span>円</span>
            </label>
            <label class="inline-mini-field">
              <span>割増:</span>
              <select data-action="edit-premium">
                <option value="default"${!sh.premiumMode || sh.premiumMode === "default" ? " selected" : ""}>全体(${
          state.settings.premiumEnabled ? "ON" : "OFF"
        })</option>
                <option value="on"${sh.premiumMode === "on" ? " selected" : ""}>ON</option>
                <option value="off"${sh.premiumMode === "off" ? " selected" : ""}>OFF(×1.0)</option>
              </select>
            </label>
            <label class="inline-mini-field">
              <span>交通費:</span>
              <input type="number" min="0" max="100000" step="1" data-action="edit-transport" value="${
                detail.transportFee
              }" />
              <span>円</span>
            </label>
            ${
              detail.overtimeMinutes > 0 ||
              (sh.transportMode && sh.transportMode !== "default") ||
              (sh.premiumMode && sh.premiumMode !== "default") ||
              (sh.customWage != null && sh.customWage !== "")
                ? '<button type="button" class="link-reset-btn" data-action="reset-defaults">基本値に戻す</button>'
                : `<span class="qc-note">（基本設定適用）</span>`
            }
          </div>
        `;

        row.querySelector('[data-action="delete"]').addEventListener("click", () => {
          removeShiftByUid(state.editingDateKey, sh.uid);
          renderDayModal();
          renderAll();
        });

        row.querySelector('[data-action="edit-overtime"]').addEventListener("change", (e) => {
          const mins = Math.max(0, Math.min(720, Math.round(Number(e.target.value) || 0)));
          updateShiftFields(state.editingDateKey, sh.uid, { overtimeMinutes: mins });
          renderDayModal();
          renderAll();
        });

        row.querySelector('[data-action="add-ot-15"]').addEventListener("click", () => {
          const next = Math.min(720, (Number(sh.overtimeMinutes) || 0) + 15);
          updateShiftFields(state.editingDateKey, sh.uid, { overtimeMinutes: next });
          renderDayModal();
          renderAll();
        });

        row.querySelector('[data-action="add-ot-30"]').addEventListener("click", () => {
          const next = Math.min(720, (Number(sh.overtimeMinutes) || 0) + 30);
          updateShiftFields(state.editingDateKey, sh.uid, { overtimeMinutes: next });
          renderDayModal();
          renderAll();
        });

        row.querySelector('[data-action="edit-wage"]').addEventListener("change", (e) => {
          const val = e.target.value.trim();
          updateShiftFields(state.editingDateKey, sh.uid, {
            customWage: val === "" ? null : Math.max(0, Number(val) || 0),
          });
          renderDayModal();
          renderAll();
        });

        row.querySelector('[data-action="edit-premium"]').addEventListener("change", (e) => {
          updateShiftFields(state.editingDateKey, sh.uid, {
            premiumMode: e.target.value || "default",
          });
          renderDayModal();
          renderAll();
        });

        row.querySelector('[data-action="edit-transport"]').addEventListener("change", (e) => {
          const val = e.target.value.trim();
          if (val === "" || Number(val) === getDefaultShiftTransport()) {
            updateShiftFields(state.editingDateKey, sh.uid, {
              transportMode: "default",
              customTransport: null,
            });
          } else {
            updateShiftFields(state.editingDateKey, sh.uid, {
              transportMode: "custom",
              customTransport: Math.max(0, Math.round(Number(val) || 0)),
            });
          }
          renderDayModal();
          renderAll();
        });

        const resetBtn = row.querySelector('[data-action="reset-defaults"]');
        if (resetBtn) {
          resetBtn.addEventListener("click", () => {
            updateShiftFields(state.editingDateKey, sh.uid, {
              overtimeMinutes: 0,
              customWage: null,
              premiumMode: "default",
              transportMode: "default",
              customTransport: null,
            });
            renderDayModal();
            renderAll();
          });
        }

        els.dayRegisteredList.appendChild(row);
      }
    }

    const approxTotal = Math.round(dayTotalNumerator / 6000) + dayTotalTransport;
    els.dayModalTotal.textContent = `合計: 約${formatYen(approxTotal)}（給与 ${formatExactYen(
      dayTotalNumerator
    )} ＋ 交通費 ${formatYen(dayTotalTransport)}）`;
  }

  // --- 回数一括追加モーダル ---

  function openBulkModal() {
    const baseWage = getBaseWageForDate(state.selectedYear, state.selectedMonth);
    const defaultTr = getDefaultShiftTransport();
    els.bulkInputsContainer.innerHTML = "";

    for (const fs of FIXED_SHIFTS) {
      const detail = calculateShiftDetail({ type: fs.id }, baseWage);
      const wrap = document.createElement("label");
      wrap.className = "bulk-item";
      wrap.innerHTML = `
        <div>
          <span class="shift-pill ${fs.colorClass}">${fs.name}</span>
          <div class="preset-add-time">${fs.start}〜${fs.end} (${formatExactYen(detail.totalNumerator)} + 交¥${defaultTr})</div>
        </div>
        <div>
          <input type="number" min="0" max="31" value="0" data-bulk-shift="${fs.id}" /> 回
        </div>
      `;
      wrap.querySelector("input").addEventListener("input", updateBulkPreview);
      els.bulkInputsContainer.appendChild(wrap);
    }

    updateBulkPreview();
    els.bulkModalBackdrop.hidden = false;
  }

  function updateBulkPreview() {
    const baseWage = getBaseWageForDate(state.selectedYear, state.selectedMonth);
    const inputs = els.bulkInputsContainer.querySelectorAll("input[data-bulk-shift]");
    let totalCount = 0;
    let totalNumerator = 0;
    let totalTransport = 0;

    inputs.forEach((inp) => {
      const count = Math.max(0, parseInt(inp.value || "0", 10) || 0);
      const shiftId = inp.getAttribute("data-bulk-shift");
      const detail = calculateShiftDetail({ type: shiftId }, baseWage);
      totalCount += count;
      totalNumerator += detail.totalNumerator * count;
      totalTransport += detail.transportFee * count;
    });

    els.bulkPreviewTotal.textContent = `${totalCount}回 ／ 給与 ${formatExactYen(totalNumerator)} ＋ 交通費 ${formatYen(
      totalTransport
    )}`;
  }

  function closeBulkModal() {
    els.bulkModalBackdrop.hidden = true;
  }

  // --- 設定モーダル ---

  function populateBaseFiscalYearOptions() {
    const initW = Number(state.settings.initialWage) || DEFAULT_INITIAL_WAGE;
    const nextW = Math.min(
      Math.max(initW, Number(state.settings.maxWage) || initW),
      initW + (Number(state.settings.annualRaiseAmount) || 0)
    );
    const minY = Math.min(state.settings.baseFiscalYear, todayYear - 3);
    const maxY = Math.max(state.settings.baseFiscalYear, todayYear + 2);
    els.baseFiscalYearSelect.innerHTML = "";
    for (let y = minY; y <= maxY; y++) {
      const opt = document.createElement("option");
      opt.value = String(y);
      opt.textContent = `${y}年度（〜${y + 1}年3月31日: ${initW.toLocaleString()}円 ／ ${
        y + 1
      }年4月1日〜: ${nextW.toLocaleString()}円）`;
      if (y === Number(state.settings.baseFiscalYear)) {
        opt.selected = true;
      }
      els.baseFiscalYearSelect.appendChild(opt);
    }
  }

  function syncAutoRaiseVisibility() {
    const enabled = els.autoRaiseEnabledSelect.value === "true";
    els.autoRaiseDetailGroup.hidden = !enabled;
    els.baseFiscalYearField.hidden = !enabled;
  }

  function openSettingsModal() {
    els.initialWageInput.value = String(state.settings.initialWage);
    els.autoRaiseEnabledSelect.value = String(Boolean(state.settings.autoRaiseEnabled));
    els.annualRaiseInput.value = String(state.settings.annualRaiseAmount);
    els.maxWageInput.value = String(state.settings.maxWage);
    populateBaseFiscalYearOptions();
    syncAutoRaiseVisibility();
    els.settingsPremiumSelect.value = String(Boolean(state.settings.premiumEnabled));
    els.roundingModeSelect.value = state.settings.roundingMode;
    els.settingsRouteInput.value = state.settings.transportRoute || "";
    els.settingsOneWayInput.value = String(state.settings.transportOneWay ?? 0);
    els.settingsTripMultSelect.value = String(state.settings.transportTripMult ?? 2);
    els.settingsModalBackdrop.hidden = false;
  }

  function closeSettingsModal() {
    els.settingsModalBackdrop.hidden = true;
  }

  function renderMobileShell(monthSummary) {
    document.body.setAttribute("data-mobile-tab", state.mobileTab);

    if (els.mobileBottomNav) {
      const navBtns = els.mobileBottomNav.querySelectorAll("[data-nav-tab]");
      navBtns.forEach((b) => {
        b.classList.toggle("active", b.getAttribute("data-nav-tab") === state.mobileTab);
      });
    }

    const {
      year,
      month,
      baseWage,
      workDays,
      shiftCount,
      totalMinutes,
      overtimeMinutes,
      wagePay,
      transportPay,
      totalPay,
      hasActualPay,
      actualPay,
      actualDiff,
    } = monthSummary;

    if (hasActualPay) {
      els.mobileHeroTitle.textContent = `${year}年${month}月 実支給額（見込 ${formatYen(totalPay)}）`;
      els.mobileHeroTotal.textContent = formatYen(actualPay);
      const sign = actualDiff > 0 ? "+" : "";
      els.mobileHeroWage.textContent = `差額: ${sign}${formatYen(actualDiff)}`;
      els.mobileHeroTransport.textContent = `交: ${formatYen(transportPay)}`;
    } else {
      els.mobileHeroTitle.textContent = `${year}年${month}月 総支給見込`;
      els.mobileHeroTotal.textContent = formatYen(totalPay);
      els.mobileHeroWage.textContent = `給与: ${formatYen(wagePay)}`;
      els.mobileHeroTransport.textContent = `交通費: ${formatYen(transportPay)}`;
    }
    els.mobileHeroMeta.textContent = `${workDays}日(${shiftCount}回) / ${formatDuration(totalMinutes)}`;

    els.mobileHeroWagePill.textContent = `時給 ¥${baseWage.toLocaleString()}`;
    const premOn = Boolean(state.settings.premiumEnabled);
    els.mobileHeroPremPill.textContent = premOn ? "割増 ON" : "割増 OFF";
    els.mobileHeroPremPill.classList.toggle("off", !premOn);

    const routeName = state.settings.transportRoute || "交通費";
    const perShiftTr = getDefaultShiftTransport();
    els.mobileHeroTrPill.textContent = `${routeName} ¥${perShiftTr.toLocaleString()}`;

    if (overtimeMinutes > 0) {
      els.mobileHeroOtPill.hidden = false;
      els.mobileHeroOtPill.textContent = `超勤 ${formatDuration(overtimeMinutes)}`;
    } else {
      els.mobileHeroOtPill.hidden = true;
    }

    els.mobileHeroActualPill.classList.toggle("unset", !hasActualPay);
    els.mobileHeroActualPill.textContent = hasActualPay ? `実額 ${formatYen(actualPay)} ✓` : "＋実額入力";
  }

  // --- 全体再描画 ---

  function renderAll() {
    const annual = calculateAnnualSummary(state.periodStartYear);
    renderAnnualSection(annual);
    renderMonthTabs(annual);
    renderStampPalette();

    const currentMonthSummary =
      annual.monthSummaries.find((m) => m.year === state.selectedYear && m.month === state.selectedMonth) ||
      calculateMonthSummary(state.selectedYear, state.selectedMonth);

    renderMobileShell(currentMonthSummary);
    renderCalendarAndList(currentMonthSummary);
    renderMonthlySidebar(currentMonthSummary);
  }

  // --- イベント登録 ---

  function bindEvents() {
    els.prevPeriodBtn.addEventListener("click", () => {
      state.periodStartYear -= 1;
      state.selectedYear = state.selectedMonth === 12 ? state.periodStartYear : state.periodStartYear + 1;
      renderAll();
    });

    els.nextPeriodBtn.addEventListener("click", () => {
      state.periodStartYear += 1;
      state.selectedYear = state.selectedMonth === 12 ? state.periodStartYear : state.periodStartYear + 1;
      renderAll();
    });

    // スマホ専用UI操作（ボトムタブ・ヒーローピル・期間切替）
    els.mobileBottomNav.querySelectorAll("[data-nav-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.mobileTab = btn.getAttribute("data-nav-tab") || "shift";
        renderAll();
        window.scrollTo({ top: 0, behavior: "smooth" });
      });
    });

    els.mobileHeroWagePill.addEventListener("click", () => {
      state.mobileTab = "settings";
      renderAll();
      setTimeout(() => els.monthWageOverrideInput.focus(), 80);
    });

    els.mobileHeroPremPill.addEventListener("click", () => {
      state.settings.premiumEnabled = !state.settings.premiumEnabled;
      saveState();
      renderAll();
      showToast(state.settings.premiumEnabled ? "時間帯割増を ON にしました" : "時間帯割増を OFF にしました");
    });

    els.mobileHeroTrPill.addEventListener("click", () => {
      state.mobileTab = "settings";
      renderAll();
      setTimeout(() => els.transportOneWayInput.focus(), 80);
    });

    els.mobileHeroActualPill.addEventListener("click", () => {
      state.mobileTab = "monthly";
      renderAll();
      setTimeout(() => els.monthActualPayInput.focus(), 80);
    });

    els.mobilePrevPeriodBtn.addEventListener("click", () => {
      state.periodStartYear -= 1;
      state.selectedYear = state.selectedMonth === 12 ? state.periodStartYear : state.periodStartYear + 1;
      renderAll();
    });

    els.mobileNextPeriodBtn.addEventListener("click", () => {
      state.periodStartYear += 1;
      state.selectedYear = state.selectedMonth === 12 ? state.periodStartYear : state.periodStartYear + 1;
      renderAll();
    });

    els.mobileExportCsvBtn.addEventListener("click", exportAnnualCsv);
    els.mobileSettingsCsvBtn.addEventListener("click", exportAnnualCsv);
    els.mobileOpenFullSettingsBtn.addEventListener("click", openSettingsModal);

    els.toggleAnnualDetailBtn.addEventListener("click", () => {
      state.annualExpanded = !state.annualExpanded;
      els.annualDetailContainer.hidden = !state.annualExpanded;
      els.toggleAnnualDetailBtn.setAttribute("aria-expanded", String(state.annualExpanded));
      els.toggleAnnualDetailBtn.textContent = state.annualExpanded
        ? "月別一覧を折りたたむ ▲"
        : "月別一覧を表示する ▼";
    });

    els.targetWallSelect.addEventListener("change", () => {
      state.settings.targetWall = Number(els.targetWallSelect.value);
      saveState();
      renderAll();
    });

    els.wallIncludeTransportSelect.addEventListener("change", () => {
      state.settings.wallIncludeTransport = els.wallIncludeTransportSelect.value;
      saveState();
      renderAll();
    });

    els.viewCalendarBtn.addEventListener("click", () => {
      state.viewMode = "calendar";
      renderAll();
    });

    els.viewListBtn.addEventListener("click", () => {
      state.viewMode = "list";
      renderAll();
    });

    els.clearMonthBtn.addEventListener("click", () => {
      const msg = `${state.selectedYear}年${state.selectedMonth}月のシフトと追加交通費をすべて削除しますか？`;
      showConfirmModal(msg, () => {
        clearMonthShifts(state.selectedYear, state.selectedMonth);
        renderAll();
        showToast(`${state.selectedYear}年${state.selectedMonth}月のシフトをクリアしました`);
      });
    });

    els.syncStatusBadge.addEventListener("click", () => {
      if (els.syncStatusBadge.classList.contains("error")) {
        saveState();
      }
    });

    // サイドバー：月別時給・基本交通費・月追加交通費の即時編集
    els.openWageDetailSettingsBtn.addEventListener("click", openSettingsModal);

    els.monthWageOverrideInput.addEventListener("input", () => {
      const raw = els.monthWageOverrideInput.value.trim();
      const mk = makeMonthKey(state.selectedYear, state.selectedMonth);
      if (raw === "") {
        delete state.monthWageOverrides[mk];
      } else {
        const val = Math.max(0, Number(raw) || 0);
        const autoW = getAutoWageForMonth(state.selectedYear, state.selectedMonth);
        if (val === autoW) {
          delete state.monthWageOverrides[mk];
        } else {
          state.monthWageOverrides[mk] = val;
        }
      }
      saveState();
      renderAll();
    });

    els.resetMonthWageBtn.addEventListener("click", () => {
      const mk = makeMonthKey(state.selectedYear, state.selectedMonth);
      delete state.monthWageOverrides[mk];
      saveState();
      renderAll();
    });

    els.premiumEnabledToggle.addEventListener("change", () => {
      state.settings.premiumEnabled = els.premiumEnabledToggle.checked;
      saveState();
      renderAll();
    });

    els.monthPremiumBadge.style.cursor = "pointer";
    els.monthPremiumBadge.title = "クリックで割増賃金のON/OFFを切り替え";
    els.monthPremiumBadge.addEventListener("click", () => {
      state.settings.premiumEnabled = !state.settings.premiumEnabled;
      saveState();
      renderAll();
    });

    els.transportRouteInput.addEventListener("input", () => {
      state.settings.transportRoute = els.transportRouteInput.value;
      saveState();
      renderAll();
    });

    els.transportOneWayInput.addEventListener("input", () => {
      state.settings.transportOneWay = Math.max(0, Number(els.transportOneWayInput.value) || 0);
      saveState();
      renderAll();
    });

    els.resetDefaultTransportBtn.addEventListener("click", () => {
      state.settings.transportRoute = DEFAULT_TRANSPORT_ROUTE;
      state.settings.transportOneWay = DEFAULT_TRANSPORT_ONE_WAY;
      state.settings.transportTripMult = DEFAULT_TRANSPORT_TRIP_MULT;
      saveState();
      renderAll();
    });

    els.monthExtraTransportInput.addEventListener("input", () => {
      const mk = makeMonthKey(state.selectedYear, state.selectedMonth);
      const val = Math.round(Number(els.monthExtraTransportInput.value) || 0);
      if (val === 0) {
        delete state.monthExtraTransport[mk];
      } else {
        state.monthExtraTransport[mk] = val;
      }
      saveState();
      renderAll();
    });

    // 実際にもらった金額（実支給額）の入力・クリア
    els.monthActualPayInput.addEventListener("input", () => {
      const mk = makeMonthKey(state.selectedYear, state.selectedMonth);
      const raw = els.monthActualPayInput.value.trim();
      if (raw === "") {
        delete state.monthActualPay[mk];
      } else {
        state.monthActualPay[mk] = Math.max(0, Math.round(Number(raw) || 0));
      }
      saveState();
      renderAll();
    });

    els.clearMonthActualPayBtn.addEventListener("click", () => {
      const mk = makeMonthKey(state.selectedYear, state.selectedMonth);
      delete state.monthActualPay[mk];
      saveState();
      renderAll();
      showToast("実支給額をクリアし、見込額集計に戻しました");
    });

    // 日別モーダル操作
    els.closeDayModalBtn.addEventListener("click", closeDayModal);
    els.doneDayModalBtn.addEventListener("click", closeDayModal);
    els.dayModalBackdrop.addEventListener("click", (e) => {
      if (e.target === els.dayModalBackdrop) closeDayModal();
    });

    els.modalOvertimeInput.addEventListener("input", () => {
      renderDayModal();
    });

    els.dayModalBackdrop.querySelectorAll("[data-ot-add]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const addMins = Number(btn.getAttribute("data-ot-add")) || 0;
        const cur = Math.max(0, Number(els.modalOvertimeInput.value) || 0);
        els.modalOvertimeInput.value = String(Math.min(720, cur + addMins));
        renderDayModal();
      });
    });

    els.dayModalBackdrop.querySelectorAll("[data-ot-reset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        els.modalOvertimeInput.value = "0";
        renderDayModal();
      });
    });

    els.modalShiftWageInput.addEventListener("input", () => {
      renderDayModal();
    });

    els.modalPremiumModeSelect.addEventListener("change", () => {
      renderDayModal();
    });

    els.modalTransportModeSelect.addEventListener("change", () => {
      syncModalTransportSelectLabels();
      renderDayModal();
    });

    els.modalShiftTransportInput.addEventListener("input", () => {
      renderDayModal();
    });

    els.customStartInput.addEventListener("input", updateCustomShiftPreview);
    els.customEndInput.addEventListener("input", updateCustomShiftPreview);

    els.customShiftForm.addEventListener("submit", (e) => {
      e.preventDefault();
      if (!state.editingDateKey) return;
      const start = els.customStartInput.value;
      const end = els.customEndInput.value;
      const note = els.customNoteInput.value;
      if (!start || !end) return;
      addCustomShiftToDate(state.editingDateKey, start, end, note, getModalNewShiftOverrides());
      els.customNoteInput.value = "";
      renderDayModal();
      renderAll();
    });

    els.clearDayShiftsBtn.addEventListener("click", () => {
      if (!state.editingDateKey) return;
      clearDateShifts(state.editingDateKey);
      renderDayModal();
      renderAll();
    });

    // 一括追加モーダル操作
    els.openQuickSimBtn.addEventListener("click", openBulkModal);
    els.closeBulkModalBtn.addEventListener("click", closeBulkModal);
    els.cancelBulkBtn.addEventListener("click", closeBulkModal);
    els.bulkModalBackdrop.addEventListener("click", (e) => {
      if (e.target === els.bulkModalBackdrop) closeBulkModal();
    });

    els.bulkAddForm.addEventListener("submit", (e) => {
      e.preventDefault();
      const year = state.selectedYear;
      const month = state.selectedMonth;
      const daysInMonth = new Date(year, month, 0).getDate();

      const inputs = els.bulkInputsContainer.querySelectorAll("input[data-bulk-shift]");
      const queue = [];
      inputs.forEach((inp) => {
        const count = Math.max(0, parseInt(inp.value || "0", 10) || 0);
        const shiftId = inp.getAttribute("data-bulk-shift");
        for (let i = 0; i < count; i++) {
          queue.push(shiftId);
        }
      });

      if (queue.length === 0) {
        closeBulkModal();
        return;
      }

      const emptyDays = [];
      for (let d = 1; d <= daysInMonth; d++) {
        const dk = makeDateKey(year, month, d);
        if (!state.shiftsByDate[dk] || state.shiftsByDate[dk].length === 0) {
          emptyDays.push(dk);
        }
      }

      queue.forEach((shiftId, idx) => {
        const targetKey =
          idx < emptyDays.length ? emptyDays[idx] : makeDateKey(year, month, (idx % daysInMonth) + 1);
        addFixedShiftToDate(targetKey, shiftId);
      });

      closeBulkModal();
      renderAll();
    });

    // 設定モーダル操作
    els.openSettingsBtn.addEventListener("click", openSettingsModal);
    els.closeSettingsModalBtn.addEventListener("click", closeSettingsModal);
    els.saveSettingsBtn.addEventListener("click", closeSettingsModal);
    els.settingsModalBackdrop.addEventListener("click", (e) => {
      if (e.target === els.settingsModalBackdrop) closeSettingsModal();
    });

    els.initialWageInput.addEventListener("input", () => {
      state.settings.initialWage = Math.max(0, Number(els.initialWageInput.value) || 0);
      saveState();
      populateBaseFiscalYearOptions();
      renderAll();
    });

    els.autoRaiseEnabledSelect.addEventListener("change", () => {
      state.settings.autoRaiseEnabled = els.autoRaiseEnabledSelect.value === "true";
      syncAutoRaiseVisibility();
      saveState();
      renderAll();
    });

    els.annualRaiseInput.addEventListener("input", () => {
      state.settings.annualRaiseAmount = Math.max(0, Number(els.annualRaiseInput.value) || 0);
      saveState();
      populateBaseFiscalYearOptions();
      renderAll();
    });

    els.maxWageInput.addEventListener("input", () => {
      state.settings.maxWage = Math.max(0, Number(els.maxWageInput.value) || 0);
      saveState();
      populateBaseFiscalYearOptions();
      renderAll();
    });

    els.baseFiscalYearSelect.addEventListener("change", () => {
      state.settings.baseFiscalYear = Number(els.baseFiscalYearSelect.value);
      saveState();
      renderAll();
    });

    els.settingsPremiumSelect.addEventListener("change", () => {
      state.settings.premiumEnabled = els.settingsPremiumSelect.value === "true";
      saveState();
      renderAll();
    });

    els.roundingModeSelect.addEventListener("change", () => {
      state.settings.roundingMode = els.roundingModeSelect.value;
      saveState();
      renderAll();
    });

    els.settingsRouteInput.addEventListener("input", () => {
      state.settings.transportRoute = els.settingsRouteInput.value;
      saveState();
      renderAll();
    });

    els.settingsOneWayInput.addEventListener("input", () => {
      state.settings.transportOneWay = Math.max(0, Number(els.settingsOneWayInput.value) || 0);
      saveState();
      renderAll();
    });

    els.settingsTripMultSelect.addEventListener("change", () => {
      state.settings.transportTripMult = Number(els.settingsTripMultSelect.value);
      saveState();
      renderAll();
    });

    // CSV出力
    els.exportCsvBtn.addEventListener("click", exportAnnualCsv);

    // JSON書き出し
    els.exportDataBtn.addEventListener("click", () => {
      const payload = {
        exportedAt: new Date().toISOString(),
        ...buildPayloadObject(),
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `baito-shifts-${todayYear}${pad2(todayMonth)}${pad2(todayDate)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast("JSONファイルを書き出しました");
    });

    // JSONクリップボードコピー
    els.copyJsonBtn.addEventListener("click", async () => {
      const jsonText = JSON.stringify({ exportedAt: new Date().toISOString(), ...buildPayloadObject() }, null, 2);
      try {
        await navigator.clipboard.writeText(jsonText);
        showToast("JSONデータをクリップボードにコピーしました");
      } catch (_) {
        els.pasteJsonDetails.open = true;
        els.pasteJsonTextarea.value = jsonText;
        els.pasteJsonTextarea.select();
        showToast("テキスト欄に出力しました。コピーして保存してください");
      }
    });

    // JSONファイル読み込み
    els.importDataInput.addEventListener("change", (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result));
          if (!parsed || typeof parsed !== "object" || !parsed.shiftsByDate) {
            showToast("有効なシフトデータJSONではありません", true);
            return;
          }
          applyParsedPayload(parsed);
          saveState();
          openSettingsModal();
          renderAll();
          showToast("シフトデータを読み込みました");
        } catch (err) {
          showToast("JSONファイルの読み込みに失敗しました", true);
        } finally {
          els.importDataInput.value = "";
        }
      };
      reader.readAsText(file);
    });

    // テキスト貼り付けからのJSON復元
    els.applyPasteJsonBtn.addEventListener("click", () => {
      const raw = els.pasteJsonTextarea.value.trim();
      if (!raw) {
        showToast("JSONテキストを貼り付けてください", true);
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || !parsed.shiftsByDate) {
          showToast("有効なシフトデータJSONではありません", true);
          return;
        }
        applyParsedPayload(parsed);
        saveState();
        els.pasteJsonTextarea.value = "";
        els.pasteJsonDetails.open = false;
        openSettingsModal();
        renderAll();
        showToast("貼り付けたデータから復元しました");
      } catch (_) {
        showToast("JSONの形式が正しくありません", true);
      }
    });

    // 全リセット
    els.resetAllDataBtn.addEventListener("click", () => {
      showConfirmModal("保存されているすべてのシフトデータと個別変更を初期化しますか？", () => {
        state.shiftsByDate = {};
        state.monthWageOverrides = {};
        state.monthExtraTransport = {};
        state.monthActualPay = {};
        saveState();
        closeSettingsModal();
        renderAll();
        showToast("全データをリセットしました");
      });
    });

    // カスタム確認モーダル操作
    els.confirmCancelBtn.addEventListener("click", closeConfirmModal);
    els.confirmModalBackdrop.addEventListener("click", (e) => {
      if (e.target === els.confirmModalBackdrop) closeConfirmModal();
    });
    els.confirmOkBtn.addEventListener("click", () => {
      const fn = pendingConfirmCallback;
      closeConfirmModal();
      if (typeof fn === "function") fn();
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        if (!els.confirmModalBackdrop.hidden) {
          closeConfirmModal();
          return;
        }
        if (!els.dayModalBackdrop.hidden) closeDayModal();
        if (!els.bulkModalBackdrop.hidden) closeBulkModal();
        if (!els.settingsModalBackdrop.hidden) closeSettingsModal();
      }
    });
  }

  // --- 初期化 ---
  bindEvents();
  initStorage();
  renderAll();
})();
