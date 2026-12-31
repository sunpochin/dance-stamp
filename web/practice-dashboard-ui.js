/* 檔案用途：渲染可折疊的本機練舞熱度日曆與舞會倒數面板，不干擾主播放器。所在層：Web 使用者介面。主要關聯：practice-dashboard.js、storage.js、main.js。 */
import {
  buildPracticeDashboard,
  masteryBasisLabels,
  masteryLabels,
  parsePartyGoal,
  validatePartyGoal,
} from './practice-dashboard.js';

/** @param {string} id */
function byId(id) {
  return document.getElementById(id);
}

/** @param {string} id */
function inputEl(id) {
  const el = byId(id);
  return el instanceof HTMLInputElement ? el : null;
}

/** @param {string} id */
function textareaEl(id) {
  const el = byId(id);
  return el instanceof HTMLTextAreaElement ? el : null;
}

/** @param {string} id */
function fieldsetEl(id) {
  const el = byId(id);
  return el instanceof HTMLFieldSetElement ? el : null;
}

/** @param {string} id */
function buttonEl(id) {
  const el = byId(id);
  return el instanceof HTMLButtonElement ? el : null;
}

/** @param {string} text */
function setText(id, text) {
  const el = byId(id);
  if (el) el.textContent = text;
}

/** @param {string} value */
function parseCustomLines(value) {
  return value
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
}

/**
 * 建立本機練舞儀表板 UI 控制器；所有文字採純文字 DOM 寫入，避免任何外部字串當 HTML 執行。
 * @param {{
 *   getLibrary: () => import('./types').Library | null,
 *   isDisabled: () => boolean,
 *   loadGoal: () => Promise<import('./types').PartyGoalState | unknown>,
 *   saveGoal: (goal: import('./types').PartyGoal | null, expectedRevision: number) => Promise<import('./types').PartyGoalState | void>,
 * }} hooks
 */
export function createPracticeDashboardUI(hooks) {
  /** @type {import('./types').PartyGoal | null} */
  let savedGoal = null;
  let savedRevision = 0;
  let formDirty = false;
  let saving = false;
  let loadFailed = false;
  let initialized = false;
  let disposed = false;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let midnightTimer = null;

  /** @param {unknown} raw @returns {{revision: number, goal: import('./types').PartyGoal | null}} */
  function unwrapGoalState(raw) {
    if (raw && typeof raw === 'object' && !Array.isArray(raw) && 'revision' in raw && 'goal' in raw) {
      if (typeof raw.revision !== 'number' || !Number.isSafeInteger(raw.revision) || raw.revision < 0) {
        throw new Error('舞會目標版本無效。');
      }
      return { revision: raw.revision, goal: parsePartyGoal(raw.goal) };
    }
    // 相容直接回傳目標物件或 null 的測試 mock／舊資料。
    return { revision: raw === null || raw === undefined ? 0 : 1, goal: parsePartyGoal(raw) };
  }

  function clearMidnightTimer() {
    if (midnightTimer !== null) {
      clearTimeout(midnightTimer);
      midnightTimer = null;
    }
  }

  function scheduleMidnightRefresh() {
    clearMidnightTimer();
    if (disposed || typeof setTimeout !== 'function') return;
    // 每次重新計算下一個當地午夜（+250ms 避免提早觸發），不可固定加 24 小時以免跨越 DST 漂移。
    const now = new Date();
    const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 250);
    const delayMs = Math.max(1000, nextMidnight.getTime() - now.getTime());
    midnightTimer = setTimeout(() => {
      midnightTimer = null;
      if (disposed) return;
      if (hooks.getLibrary()) render();
      scheduleMidnightRefresh();
    }, delayMs);
  }

  /** @param {string} text */
  function setStatus(text) {
    setText('dashboard-status', text);
  }

  /** @param {import('./types').PartyGoal | null} goal */
  function syncFormFromGoal(goal) {
    const nameInput = inputEl('dashboard-party-name');
    const dateInput = inputEl('dashboard-party-date');
    const customInput = textareaEl('dashboard-custom-targets');
    if (nameInput) nameInput.value = goal?.partyName ?? '';
    if (dateInput) dateInput.value = goal?.targetDate ?? '';
    if (customInput) customInput.value = (goal?.customTargets ?? []).join('\n');
    formDirty = false;
  }

  /** @returns {string[]} */
  function readCheckedMoveIds() {
    const container = byId('dashboard-move-targets');
    if (!container) return [];
    const ids = [];
    for (const node of container.querySelectorAll('input[type="checkbox"]:checked')) {
      if (node instanceof HTMLInputElement && node.value) ids.push(node.value);
    }
    return ids;
  }

  /** @param {import('./types').Library} library @param {Set<string>} selectedIds */
  function renderMoveCheckboxes(library, selectedIds) {
    const container = byId('dashboard-move-targets');
    if (!container) return;
    container.replaceChildren();
    if (!library.moves.length) {
      const empty = document.createElement('p');
      empty.className = 'hint';
      empty.textContent = '尚未建立動作庫項目；可先用上方文字框填寫想練出來的目標動作。';
      container.append(empty);
      return;
    }
    for (const move of library.moves) {
      const label = document.createElement('label');
      label.className = 'check-label dashboard-move-option';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.value = move.id;
      checkbox.checked = selectedIds.has(move.id);
      checkbox.addEventListener('change', () => {
        formDirty = true;
      });
      const caption = document.createElement('span');
      caption.textContent = move.danceStyle ? `${move.name} · ${move.danceStyle}` : move.name;
      label.append(checkbox, caption);
      container.append(label);
    }
  }

  function syncLock() {
    const fieldset = fieldsetEl('dashboard-goal-controls');
    if (!fieldset) return;
    fieldset.disabled = hooks.isDisabled() || saving || !initialized || loadFailed;
  }

  function render() {
    const library = hooks.getLibrary();
    if (!library) return;
    const summary = buildPracticeDashboard(library, savedGoal);
    const { heatmap, mastery, countdown } = summary;

    // 摺疊列只放兩項簡短客觀摘要，讓舞者不必展開也能掌握進度且不遮擋主播放器。
    const countdownChip = countdown.status === 'upcoming'
      ? `距舞會 ${countdown.daysRemaining} 天`
      : countdown.status === 'today'
        ? '舞會就是今天'
        : countdown.status === 'past'
          ? `舞會已過 ${Math.abs(countdown.daysRemaining)} 天`
          : '未設舞會日';
    setText('dashboard-summary-chip', `近 30 天 ${heatmap.activeDays} 天有練 · ${countdownChip}`);

    setText('dashboard-countdown-text', countdown.partyName ? `${countdown.partyName}：${countdown.label}` : countdown.label);
    setText(
      'dashboard-countdown-meta',
      countdown.targetDate
        ? `目標日期 ${countdown.targetDate}（以裝置目前日期 ${countdown.todayDate} 計算日曆天差）`
        : `目前日期 ${countdown.todayDate}。設定目標日期後，會自動顯示倒數天數。`,
    );

    const targetList = byId('dashboard-target-list');
    if (targetList) {
      targetList.replaceChildren();
      for (const move of countdown.targetMoves) {
        const li = document.createElement('li');
        const label = move.danceStyle ? `${move.name} · ${move.danceStyle}` : move.name;
        li.textContent = `${label} — ${masteryLabels[move.bucket]}（${move.readyTakeCount} 次完成紀錄）`;
        targetList.append(li);
      }
      for (const custom of countdown.customTargets) {
        const li = document.createElement('li');
        li.textContent = `${custom}（自訂目標）`;
        targetList.append(li);
      }
      if (!countdown.targetMoves.length && !countdown.customTargets.length) {
        const li = document.createElement('li');
        li.className = 'hint';
        li.textContent = '尚未指定想練出來的目標動作。';
        targetList.append(li);
      }
    }

    const missingHint = byId('dashboard-missing-targets');
    if (missingHint) {
      if (countdown.missingMoveIds.length) {
        missingHint.hidden = false;
        missingHint.textContent = `另有 ${countdown.missingMoveIds.length} 個舊目標動作不在目前動作庫（可能已刪除或還原其他備份）；儲存目標時可清除無效連結。`;
      } else {
        missingHint.hidden = true;
        missingHint.textContent = '';
      }
    }

    // 保留編輯中的勾選草稿，避免背景重繪或改筆記時悄悄覆蓋使用者正在選的目標動作。
    const selectedMoveIds = new Set(formDirty ? readCheckedMoveIds() : savedGoal?.targetMoveIds ?? []);
    renderMoveCheckboxes(library, selectedMoveIds);

    const heatmapNote = heatmap.skippedPlaceholderCount
      ? `；已略過 ${heatmap.skippedPlaceholderCount} 筆分享佔位日期紀錄`
      : '';
    setText(
      'dashboard-heatmap-summary',
      `近 ${heatmap.windowDays} 天（${heatmap.startDate} 至 ${heatmap.endDate}）：有跟跳 ${heatmap.activeDays} 天 · 共 ${heatmap.totalSessions} 次完成紀錄${heatmapNote}。`,
    );

    const grid = byId('dashboard-heatmap-grid');
    if (grid) {
      grid.replaceChildren();
      for (const day of heatmap.days) {
        const cell = document.createElement('li');
        cell.className = 'dashboard-day';
        cell.dataset.level = String(day.level);
        const dayLabel = day.date.slice(5).replace('-', '/');
        const extras = [
          day.interruptedCount ? `中斷 ${day.interruptedCount} 筆` : '',
          day.failedCount ? `失敗 ${day.failedCount} 筆` : '',
          day.recordingCount ? `錄影中 ${day.recordingCount} 筆` : '',
        ].filter(Boolean);
        const detail = day.count
          ? `${day.date}：完成 ${day.count} 次跟跳（慢速 ${day.slowCount} 次、原速 ${day.fullSpeedCount} 次）`
          : `${day.date}：無完成跟跳紀錄${extras.length ? `（另有 ${extras.join('、')}）` : ''}`;
        cell.title = detail;
        cell.setAttribute('aria-label', detail);
        // 格內直接顯示日號與次數記號，不單靠色塊區分有無練習。
        const dateSpan = document.createElement('span');
        dateSpan.className = 'dashboard-day-num';
        dateSpan.textContent = dayLabel.slice(3);
        const countSpan = document.createElement('span');
        countSpan.className = 'dashboard-day-count';
        countSpan.textContent = day.count > 0 ? `${day.count}` : '·';
        cell.append(dateSpan, countSpan);
        grid.append(cell);
      }
    }

    const total = mastery.counts.total;
    const pct = count => (total > 0 ? `${((count / total) * 100).toFixed(1)}%` : '0%');
    const bar = byId('dashboard-mastery-bar');
    if (bar) {
      bar.replaceChildren();
      bar.setAttribute(
        'aria-label',
        total
          ? `動作庫共 ${total} 個動作：尚未開始 ${mastery.counts.notStarted} 個、慢速練習中 ${mastery.counts.slowPracticing} 個、已達原速 ${mastery.counts.fullSpeed} 個`
          : '目前動作庫沒有動作項目',
      );
      if (total > 0) {
        for (const [key, cls] of /** @type {const} */ ([
          ['notStarted', 'dashboard-seg-none'],
          ['slowPracticing', 'dashboard-seg-slow'],
          ['fullSpeed', 'dashboard-seg-full'],
        ])) {
          const value = mastery.counts[key];
          if (!value) continue;
          const seg = document.createElement('span');
          seg.className = `dashboard-bar-seg ${cls}`;
          seg.style.width = pct(value);
          bar.append(seg);
        }
      }
    }

    const countsList = byId('dashboard-mastery-counts');
    if (countsList) {
      countsList.replaceChildren();
      for (const key of /** @type {const} */ (['notStarted', 'slowPracticing', 'fullSpeed'])) {
        const li = document.createElement('li');
        li.textContent = `${masteryLabels[key]}：${mastery.counts[key]} 個（${pct(mastery.counts[key])}）`;
        countsList.append(li);
      }
    }

    const detailList = byId('dashboard-mastery-details');
    if (detailList) {
      detailList.replaceChildren();
      for (const item of mastery.items) {
        const li = document.createElement('li');
        li.textContent = `${item.name} — ${masteryLabels[item.bucket]}（${masteryBasisLabels[item.basis]}，完成 ${item.readyTakeCount} 次）`;
        detailList.append(li);
      }
    }

    syncLock();
  }

  for (const id of ['dashboard-party-name', 'dashboard-party-date', 'dashboard-custom-targets']) {
    const field = byId(id);
    field?.addEventListener('input', () => {
      formDirty = true;
    });
  }

  const saveButton = buttonEl('dashboard-goal-save');
  saveButton?.addEventListener('click', async () => {
    if (hooks.isDisabled() || saving || !initialized || loadFailed) return;
    const nameInput = inputEl('dashboard-party-name');
    const dateInput = inputEl('dashboard-party-date');
    const customInput = textareaEl('dashboard-custom-targets');
    /** @type {import('./types').PartyGoal} */
    let candidate;
    try {
      candidate = validatePartyGoal({
        partyName: nameInput?.value ?? '',
        targetDate: dateInput?.value ?? '',
        targetMoveIds: readCheckedMoveIds(),
        customTargets: parseCustomLines(customInput?.value ?? ''),
        updatedAt: new Date().toISOString(),
      });
    } catch (caught) {
      setStatus(caught instanceof Error ? caught.message : '舞會目標格式無效，未儲存。');
      return;
    }
    saving = true;
    syncLock();
    try {
      const result = await hooks.saveGoal(candidate, savedRevision);
      if (result && typeof result === 'object' && 'revision' in result && 'goal' in result) {
        savedRevision = result.revision;
        savedGoal = result.goal;
      } else {
        savedRevision++;
        savedGoal = candidate;
      }
      syncFormFromGoal(savedGoal);
      render();
      setStatus('已將舞會目標保存在此瀏覽器；不會改動既有筆記備份格式。');
    } catch (caught) {
      // 儲存失敗（含他分頁版本衝突）保留使用者剛剛輸入的草稿，不清空表單。
      setStatus(caught instanceof Error ? caught.message : '舞會目標儲存失敗，原資料保留。');
    } finally {
      saving = false;
      syncLock();
    }
  });

  const clearButton = buttonEl('dashboard-goal-clear');
  clearButton?.addEventListener('click', async () => {
    if (hooks.isDisabled() || saving || !initialized || loadFailed) return;
    saving = true;
    syncLock();
    try {
      const result = await hooks.saveGoal(null, savedRevision);
      if (result && typeof result === 'object' && 'revision' in result && 'goal' in result) {
        savedRevision = result.revision;
        savedGoal = result.goal;
      } else {
        savedRevision++;
        savedGoal = null;
      }
      syncFormFromGoal(null);
      render();
      setStatus('已清除此瀏覽器的舞會目標；練習紀錄與動作庫皆未更動。');
    } catch (caught) {
      setStatus(caught instanceof Error ? caught.message : '清除舞會目標失敗，原設定保留。');
    } finally {
      saving = false;
      syncLock();
    }
  });

  const onVisibilityChange = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      if (hooks.getLibrary()) render();
      scheduleMidnightRefresh();
    }
  };
  const onPageShow = () => {
    if (hooks.getLibrary()) render();
    scheduleMidnightRefresh();
  };
  const onPageHide = () => {
    clearMidnightTimer();
  };
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('pagehide', onPageHide);
  }
  scheduleMidnightRefresh();

  // 掛載時先依尚未初始化狀態鎖定表單，避免讀取本機目標期間覆寫使用者輸入。
  syncLock();

  return {
    async init() {
      try {
        const state = unwrapGoalState(await hooks.loadGoal());
        savedRevision = state.revision;
        savedGoal = state.goal;
        loadFailed = false;
        initialized = true;
        // 即使有程式化輸入在載入前把表單標髒，也不覆蓋使用者草稿。
        if (!formDirty) syncFormFromGoal(savedGoal);
        render();
        setStatus(savedGoal ? '已載入本機舞會目標。' : '尚未設定舞會目標；可隨時填寫並保存於此瀏覽器。');
      } catch {
        // 讀取失敗時鎖定寫入以免覆蓋不明狀態，但不阻斷主播放器與筆記使用。
        loadFailed = true;
        initialized = true;
        render();
        setStatus('暫時無法讀取本機舞會目標；統計照常顯示，為免覆蓋已暫停寫入目標。');
      }
      syncLock();
      scheduleMidnightRefresh();
    },
    isDirty() {
      return formDirty;
    },
    isBusy() {
      return saving;
    },
    refresh() {
      if (!hooks.getLibrary()) return;
      render();
    },
    syncLock,
    dispose() {
      disposed = true;
      clearMidnightTimer();
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('pageshow', onPageShow);
        window.removeEventListener('pagehide', onPageHide);
      }
    },
  };
}
