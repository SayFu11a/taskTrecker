/* Расчёт недельного плана по календарным дням UTC. Pure function: без DOM,
   браузерного часового пояса, Supabase и внешнего состояния. */
const NICOTINE_SLIP_LIMIT = 2;
const NICOTINE_DAY_MS = 86400000;

function nicotineDateOrdinal(dateKey) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey || ""));
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (year < 100) check.setUTCFullYear(year);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return check.getTime();
}

function nicotineDateKey(ordinal) {
  return new Date(ordinal).toISOString().slice(0, 10);
}

function nicotineFinishInfo(windowEnd, stage, slipsInWindow, history, currentDay) {
  const willRepeat = slipsInWindow > NICOTINE_SLIP_LIMIT;
  const finishOrdinal = windowEnd + ((12 - stage) + (willRepeat ? 1 : 0)) * 7 * NICOTINE_DAY_MS + NICOTINE_DAY_MS;
  const repeats = history.filter((entry) => !entry.passed).length + (willRepeat ? 1 : 0);
  return {
    finishDate: nicotineDateKey(finishOrdinal),
    daysToFinish: Math.round((finishOrdinal - currentDay) / NICOTINE_DAY_MS),
    repeats,
  };
}

function nicotineProgress(startDate, slipDays, today) {
  const start = nicotineDateOrdinal(startDate);
  const currentDay = nicotineDateOrdinal(today);
  if (start === null || currentDay === null) throw new TypeError("nicotineProgress expects YYYY-MM-DD dates");

  let stage = 1;
  let attempt = 1;
  let windowStart = start;
  const dates = (Array.isArray(slipDays) ? slipDays : [])
    .map(nicotineDateOrdinal)
    .filter((date) => date !== null);
  const history = [];

  if (currentDay < start) {
    const windowEnd = start + 6 * NICOTINE_DAY_MS;
    return {
      stage, attempt,
      windowStart: nicotineDateKey(start),
      windowEnd: nicotineDateKey(windowEnd),
      slipsInWindow: 0,
      daysLeft: 7,
      history,
      completed: false,
      notStarted: true,
      ...nicotineFinishInfo(windowEnd, stage, 0, history, currentDay),
    };
  }

  while (stage < 13) {
    const windowEnd = windowStart + 6 * NICOTINE_DAY_MS;
    if (currentDay <= windowEnd) {
      const slipsInWindow = dates.filter((date) => date >= windowStart && date <= windowEnd).length;
      return {
        stage, attempt,
        windowStart: nicotineDateKey(windowStart),
        windowEnd: nicotineDateKey(windowEnd),
        slipsInWindow,
        daysLeft: Math.floor((windowEnd - currentDay) / NICOTINE_DAY_MS) + 1,
        history,
        completed: false,
        notStarted: false,
        ...nicotineFinishInfo(windowEnd, stage, slipsInWindow, history, currentDay),
      };
    }

    const count = dates.filter((date) => date >= windowStart && date <= windowEnd).length;
    const passed = count <= NICOTINE_SLIP_LIMIT;
    history.push({
      stage,
      attempt,
      windowStart: nicotineDateKey(windowStart),
      windowEnd: nicotineDateKey(windowEnd),
      count,
      passed,
    });

    if (passed) {
      stage += 1;
      attempt = 1;
    } else {
      attempt += 1;
    }
    windowStart = windowEnd + NICOTINE_DAY_MS;
  }

  return {
    stage: 13,
    attempt: 1,
    windowStart: nicotineDateKey(windowStart),
    windowEnd: nicotineDateKey(windowStart + 6 * NICOTINE_DAY_MS),
    slipsInWindow: 0,
    daysLeft: 0,
    history,
    completed: true,
    notStarted: false,
    finishDate: nicotineDateKey(windowStart),
    daysToFinish: 0,
    repeats: history.filter((entry) => !entry.passed).length,
  };
}
