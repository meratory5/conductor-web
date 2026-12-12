// Conductor のウェブ版の決まり（画面にも通信にも依らない計算だけ。node の上で試験できる）。
// Android 版の domain/Today.kt・Quick.kt・Blocks.kt・Remind.kt・actions/LifeActions.kt と同じ決まりにしてある。
// 行は同期の形式（docs/スマホ版との同期の形式.md）の JSON のまま持つ。知らない鍵は触らずにそのまま書き戻す。

export const TABLES = ["goals", "activities", "tasks", "sessions", "blocks", "asks", "notes"];

// ---- 日付 ----

/** 端末の時計での「今日」（1970-01-01 からの日数） */
export const dayOf = (d) => Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000);
/** その日の 0 時（端末の時計。ミリ秒） */
export const dayStartMs = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
export const minOf = (d) => d.getHours() * 60 + d.getMinutes();
const utc = (day) => new Date(day * 86400000);
const fromYmd = (y, m, d) => Math.floor(Date.UTC(y, m, d) / 86400000);
const monthLength = (y, m) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();

export const hm = (min) => `${Math.floor(min / 60)}:${String(min % 60).padStart(2, "0")}`;

/** 「今日」「明日」「12/5（土）」 */
export function dayLabel(day, today) {
  if (day === today) return "今日";
  if (day === today + 1) return "明日";
  const d = utc(day);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}（${"日月火水木金土"[d.getUTCDay()]}）`;
}

// ---- 読み方: 同じ id は updatedAt の新しいほう（同じ時刻なら dev の文字が後ろのほう） ----

export const emptyState = () => ({ goals: {}, activities: {}, tasks: {}, sessions: {}, blocks: {}, asks: {}, notes: {} });

export function wins(row, mine) {
  if (!mine) return true;
  const a = row.updatedAt ?? 0;
  const b = mine.updatedAt ?? 0;
  return a > b || (a === b && String(row.dev ?? "") > String(mine.dev ?? ""));
}

/** 1 行を入れる。入れたら true。知らない表は読み飛ばす */
export function applyLine(state, line) {
  const table = state[line?.t];
  const row = line?.row;
  if (!table || !row || typeof row.id !== "string") return false;
  if (!wins(row, table[row.id])) return false;
  table[row.id] = row;
  return true;
}

/** jsonl の文字を行にする。読めない行があれば例外（届きかけのファイル。呼ぶ側が次の回に回す） */
export function parseLines(text) {
  return text.split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l));
}

export const live = (table) => Object.values(table).filter((r) => !r.deleted);

// ---- 毎週の予定 ----

export const isWeekly = (b) => b.repeat === "weekly" && !String(b.id).startsWith("cal-");
export const firstOccurrence = (b, from) =>
  !isWeekly(b) || b.day >= from ? b.day : b.day + Math.floor((from - b.day + 6) / 7) * 7;

export function blocksOn(blocks, day) {
  const out = [];
  for (const b of blocks) {
    if (b.deleted) continue;
    const d = firstOccurrence(b, day);
    if (d === day) out.push(d === b.day ? b : { ...b, day: d });
  }
  return out.sort((a, b) => a.startMin - b.startMin);
}

// ---- くり返すやること ----

/** くり返すやることを doneOn に終えたときの、次にやる日。くり返さないなら null */
export function nextRepeatDay(repeat, day, doneOn) {
  let step;
  if (repeat === "daily") step = (x) => x + 1;
  else if (repeat === "weekdays")
    step = (x) => {
      let n = x + 1;
      while ([0, 6].includes(utc(n).getUTCDay())) n++;
      return n;
    };
  else if (repeat === "weekly") step = (x) => x + 7;
  else if (repeat === "monthly")
    step = (x) => {
      const d = utc(x);
      const m = d.getUTCMonth() + 1;
      const y = d.getUTCFullYear() + Math.floor(m / 12);
      return fromYmd(y, m % 12, Math.min(d.getUTCDate(), monthLength(y, m % 12)));
    };
  else return null;
  let d = step(day);
  while (d <= doneOn) d = step(d);
  return d;
}

export const REPEAT_LABEL = { daily: "毎日", weekdays: "平日", weekly: "毎週", monthly: "毎月" };

// ---- 1 行の読み方（「明日 18時 自炊」） ----

const timeRx = /(?<![0-9])([01]?[0-9]|2[0-3])(?::([0-5][0-9])|時(半)?(?:([0-5]?[0-9])分)?)(?![0-9])/;
const dateRx = /(?<![0-9])(1[0-2]|0?[1-9])[/月](3[01]|[12][0-9]|0?[1-9])日?(?![0-9])/;
const repeatWords = [["毎日", "daily"], ["平日", "weekdays"], ["毎週", "weekly"], ["毎月", "monthly"]];
const dayWords = [["明後日", 2], ["あさって", 2], ["明日", 1], ["あした", 1], ["今日", 0]];
const weekdayWords = [["月曜", 1], ["火曜", 2], ["水曜", 3], ["木曜", 4], ["金曜", 5], ["土曜", 6], ["日曜", 0]];
const halfWidth = (s) =>
  s.replace(/[０-９：／]/g, (c) => (c === "：" ? ":" : c === "／" ? "/" : String.fromCharCode(c.charCodeAt(0) - 0xfee0)));

/** @param now Date（端末の時計） → { title, day, dueMin, remind, repeat } */
export function parseQuick(text, now) {
  let rest = ` ${text.trim()} `;
  const today = dayOf(now);
  let day = null;
  let repeat = "";
  let dueMin = null;
  let remind = null;
  const cut = (from, length) => (rest = `${rest.slice(0, from)} ${rest.slice(from + length)}`);
  const take = (word) => {
    const i = rest.indexOf(word);
    if (i < 0) return false;
    cut(i, word.length);
    return true;
  };
  for (const [w, r] of repeatWords) if (take(w)) { repeat = r; break; }
  for (const [w, plus] of dayWords) if (take(w)) { day = today + plus; break; }
  if (day === null) {
    for (const [w, dow] of weekdayWords) {
      if (!take(`${w}日`) && !take(w)) continue;
      let d = today + 1;
      while (utc(d).getUTCDay() !== dow) d++;
      day = d;
      break;
    }
  }
  if (day === null) {
    const m = dateRx.exec(halfWidth(rest));
    if (m) {
      const mo = Number(m[1]);
      const da = Number(m[2]);
      const y = now.getFullYear();
      if (da <= monthLength(y, mo - 1)) {
        const d = fromYmd(y, mo - 1, da);
        day = d < today ? fromYmd(y + 1, mo - 1, da) : d;
        cut(m.index, m[0].length);
      }
    }
  }
  const t = timeRx.exec(halfWidth(rest));
  if (t) {
    const h = Number(t[1]);
    const min = t[2] ? Number(t[2]) : t[3] ? 30 : t[4] ? Number(t[4]) : 0;
    dueMin = h * 60 + min;
    remind = 0;
    cut(t.index, t[0].length);
    const sec = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
    if (day === null) day = sec <= h * 3600 + min * 60 ? today : today + 1;
  }
  if (repeat !== "" && day === null) day = today;
  const title = rest.replace(/[\s\p{Z}]+/gu, " ").trim() || text.trim();
  return { title, day, dueMin, remind, repeat };
}

/** 読んだ結果を 1 行で（「明日 ・ 18:00 ・ 毎日」）。日付も時刻も無ければ空 */
export function describeQuick(q, today) {
  return [q.day !== null ? dayLabel(q.day, today) : null, q.dueMin !== null ? hm(q.dueMin) : null, REPEAT_LABEL[q.repeat] ?? null]
    .filter(Boolean)
    .join(" ・ ");
}

// ---- 何でも頼める欄（画面のいちばん上。PC の Planner/AllInput.cs と同じ規則。2026-12-12〜） ----
// 短い言葉はその場でやることに足す（日が無ければ「いつかやる」）。「あそぶ ○○」「のばす ○○」はやりたいこと。
// 文や頼みごとは AI と話す（kind = "plan" の頼みごと。AI の案は「この予定にする」を押すまで入らない）。

const WANT_WORDS = [["あそぶ", "desire"], ["遊ぶ", "desire"], ["のばす", "future"], ["伸ばす", "future"]];
const PLAN_WORDS = ["予定を組", "予定組", "スケジュール", "タイムテーブル", "一日の予定", "1日の予定", "今日の予定を", "明日の予定を"];
const ASK_WORDS = [
  "して", "ください", "下さい", "組んで", "教えて", "直して", "変えて", "まとめ", "考えて", "消して", "移して", "ずらして", "延ばして",
  "どう", "なに", "何を", "何が", "いつ", "べき", "たい", "？", "?", "かな", "ほしい", "欲しい", "お願い",
];

/** 「あそぶ スト6」「のばす ピアノ」→ { want: "desire" | "future", name }。当たらなければ null */
export function wantOf(text) {
  const t = String(text).trim();
  for (const [word, want] of WANT_WORDS) {
    if (!t.startsWith(word)) continue;
    const name = t.slice(word.length).replace(/^[ 　、:：]+|[ 　、:：]+$/g, "");
    if (name) return { want, name };
  }
  return null;
}

/** 予定を組む日（「明日」「明後日」が入っていればその日） */
export const planDayOf = (text, today) =>
  text.includes("明後日") || text.includes("あさって") ? today + 2 : text.includes("明日") || text.includes("あした") ? today + 1 : today;

/** 行き先: "add"（やること）/ "want"（やりたいこと）/ "plan"（予定を組む）/ "ask"（AI に頼む）。plan と ask は、どちらも AI と話す */
export function routeOf(text) {
  const t = String(text).trim();
  if (!t) return "add";
  if (PLAN_WORDS.some((w) => t.includes(w))) return "plan";
  if (wantOf(t) && t.length <= 30) return "want";
  if (t.includes("\n") || t.length > 30) return "ask";
  if (ASK_WORDS.some((w) => t.includes(w))) return "ask";
  return "add";
}

// ---- AI と話す（kind = "plan" の頼みごと。PC の Ui/Gui/Pages/TodayCards.cs の PlanCard と同じ決まり） ----

/** いちばん新しい会話（最後の回から prevId をたどった、古い順の回。20 回まで） */
export function planThread(asks) {
  const plans = live(asks).filter((a) => a.kind === "plan");
  if (!plans.length) return [];
  const byId = Object.fromEntries(plans.map((a) => [a.id, a]));
  const out = [];
  const seen = new Set();
  for (let x = plans.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))[0]; x && !seen.has(x.id) && out.length < 20; x = byId[x.prevId]) {
    seen.add(x.id);
    out.push(x);
  }
  return out.reverse();
}

/** 続いている話の最後の回（組む日が今日以降で、6 時間以内に動いたもの）。無ければ null */
export function planGoing(asks, today, nowMs) {
  const thread = planThread(asks);
  const last = thread[thread.length - 1];
  if (!last || (last.day ?? today) < today) return null;
  return nowMs - (last.answeredAt ?? last.createdAt ?? 0) < 6 * 3600_000 ? last : null;
}

// ---- 元に戻す（PC の Planner/SharedStore.cs の Undo と同じ決まり。2026-12-12〜） ----

/** 「「藤岡さんに…」を済みにしました」のような 1 行。rows は [{ t, id, before, after }] */
export function describeStep(rows) {
  const r = rows.find((x) => x.t !== "sessions") ?? rows[0];
  let title = ["title", "name", "text"].map((k) => String(r.after?.[k] ?? "")).find((v) => v.length > 0) ?? "";
  if (title.length > 24) title = `${title.slice(0, 24)}…`;
  const what = title ? `「${title}」を` : "";
  const b = r.before;
  const a = r.after;
  if (!b) return `${what}足しました`;
  if (a.deleted && !b.deleted) return `${what}消しました`;
  if (a.doneAt != null && b.doneAt == null) return `${what}済みにしました`;
  if ((a.deferredAt ?? null) !== (b.deferredAt ?? null) && a.deferredAt != null) return `${what}後回しにしました`;
  if (rows.some((x) => x.t === "sessions")) return `${what}始めました・止めました`;
  return `${what}変えました`;
}

/** 開く先の欄（1 行に 1 つ）を整える。https:// で始まらない行があれば断る */
export function cleanLinks(text) {
  const ls = String(text ?? "").split("\n").map((x) => x.trim()).filter(Boolean);
  const bad = ls.find((x) => !/^https:\/\/\S+$/.test(x));
  if (bad) throw new Error(`開く先は https:// で始まるものだけです（${bad.slice(0, 30)}）`);
  return ls.join("\n");
}

// ---- 日ごとの並び（予定の画面。Android 版の domain/Agenda.kt と同じ順番） ----

/** その日の予定（済みも含む）と、その日のやること（済みは除く）。今日なら、前の日から残っているやることも入れる */
export function agendaFor(state, day, today) {
  const list = blocksOn(live(state.blocks), day).map((b) => ({ startMin: b.startMin, endMin: b.endMin, title: b.title, block: b, overdue: false }));
  for (const t of live(state.tasks)) {
    if (t.parentId != null || t.doneAt != null || t.day == null) continue;
    const overdue = t.day < day;
    if (t.day === day || (day === today && overdue)) list.push({ startMin: overdue ? null : (t.dueMin ?? null), endMin: null, title: t.title, task: t, overdue });
  }
  const k = (e) => [e.startMin == null ? 0 : 1, e.overdue ? 0 : 1, e.startMin ?? 0];
  return list.sort((a, b) => {
    const x = k(a), y = k(b);
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || (a.title < b.title ? -1 : a.title > b.title ? 1 : 0);
  });
}

export const buildAgenda = (state, today, days = 14) =>
  Array.from({ length: days }, (_, i) => ({ day: today + i, entries: agendaFor(state, today + i, today) }));

// ---- 日記・メモ（domain/Notes.kt と同じ決まり） ----

export const tagList = (n) => String(n.tags ?? "").split("\n").map((x) => x.trim()).filter(Boolean);

/** 多く使っている順。同じ数なら名前順 → [[タグ, 件数], …] */
export function tagCounts(notes) {
  const c = new Map();
  for (const n of notes) for (const t of tagList(n)) c.set(t, (c.get(t) ?? 0) + 1);
  return [...c].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
}

/** そのタグか、その下の段（「授業」で「授業/非平衡物理」も）を持つか */
export const hasTag = (n, tag) => tagList(n).some((t) => t === tag || t.startsWith(`${tag}/`));

/** 探す: 空白で区切ったことばが、題・本文・タグ・ファイルの道筋・場所のどこかに全部入っているか */
export function noteMatches(n, query) {
  const words = query.split(/[ 　]/).filter((w) => w.trim() !== "");
  if (!words.length) return true;
  const hay = `${n.title ?? ""}\n${n.body ?? ""}\n${n.tags ?? ""}\n${n.path ?? ""}\n${n.placeName ?? ""}`.toLowerCase();
  return words.every((w) => hay.includes(w.toLowerCase()));
}

/** 打った文字からタグを取り出す。空白・読点・カンマ・# で区切る */
export const parseTags = (text) => [...new Set(text.split(/[ 　,、\n#＃]/).map((x) => x.trim()).filter(Boolean))];

const cleanTags = (tags) =>
  [...new Set(tags.map((t) => t.trim().replace(/^[#＃]+/, "").trim().replace(/^\/+|\/+$/g, "")).filter(Boolean))].join("\n");

/** 置き場から来た行をそのまま信じない: media/ の下の、上へ戻らない道筋だけを写真として扱う */
export const safeMedia = (file) => /^media\/[A-Za-z0-9_./-]+$/.test(file) && !file.includes("..") && !file.includes("//");

export function parsePhotos(json) {
  try {
    const a = JSON.parse(json || "[]");
    if (!Array.isArray(a)) return [];
    return a.filter((o) => o && typeof o.file === "string" && safeMedia(o.file));
  } catch {
    return [];
  }
}

/** 知らない鍵（PC が付けた lat・lon・done など）は残す */
const photosJson = (list) => JSON.stringify(list.filter((p) => safeMedia(p.file)).map((p) => ({ ...p, taken: p.taken ?? null, name: p.name ?? "" })));

export const isAudio = (file) => /\.(m4a|mp3|wav|mp4)$/.test(file);

const clean = (s) => {
  const t = String(s ?? "").trim();
  if (!t) throw new Error("名前が空です");
  return t;
};

/** 「19:30」「1930」「7時半」→ 分。読めなければ null */
export function parseTime(text) {
  const s = halfWidth(String(text)).trim();
  let m = /^([01]?[0-9]|2[0-4]):?([0-5][0-9])$/.exec(s);
  if (m) {
    const v = Number(m[1]) * 60 + Number(m[2]);
    return v <= 1440 ? v : null;
  }
  m = /^([01]?[0-9]|2[0-4])(?:時(半)?)?$/.exec(s);
  if (m) return Number(m[1]) * 60 + (m[2] ? 30 : 0);
  return null;
}

// ---- ポモドーロ（domain/Pomodoro.kt と同じ決まり。集中 25 分 → 休憩 5 分。4 回ごとに長い休憩 15 分） ----

export const POMODORO_DEFAULT = { focusMin: 25, shortMin: 5, longMin: 15, longEvery: 4 };
export const POMODORO_IDLE = { phase: "idle", startedAt: 0, endsAt: 0, lengthMs: 0, pausedLeftMs: null, statDay: 0, completed: 0, focusMinutes: 0 };
export const PHASE_LABEL = { focus: "集中", short: "休憩", long: "長い休憩" };
/** 区切りからこれより遅れて気づいたら、次へ進めずに止める */
const POMODORO_LATE_MS = 10 * 60_000;

export const Pomodoro = {
  roll: (s, today) => (s.statDay === today ? s : { ...s, statDay: today, completed: 0, focusMinutes: 0 }),
  begin(s, phase, minutes, now) {
    const len = Math.max(1, minutes) * 60_000;
    return { ...s, phase, startedAt: now, endsAt: now + len, lengthMs: len, pausedLeftMs: null };
  },
  minutesOf: (phase, set) => (phase === "focus" ? set.focusMin : phase === "long" ? set.longMin : set.shortMin),
  breakAfter: (count, set) => (count > 0 && count % Math.max(1, set.longEvery) === 0 ? "long" : "short"),
  remainingMs: (s, now) => (s.phase === "idle" ? 0 : s.pausedLeftMs != null ? s.pausedLeftMs : Math.max(0, s.endsAt - now)),
  startFocus(s, set, now, today) {
    return this.begin(this.roll(s, today), "focus", set.focusMin, now);
  },
  /** 休憩を始める（集中を飛ばしたときも）。回数は数えない */
  startBreak(s, set, now, today) {
    const r = this.roll(s, today);
    const kind = this.breakAfter(r.completed + 1, set);
    return this.begin(r, kind, this.minutesOf(kind, set), now);
  },
  stop: (s) => ({ ...s, phase: "idle", pausedLeftMs: null }),
  togglePause(s, now) {
    if (s.phase === "idle") return s;
    return s.pausedLeftMs != null ? { ...s, endsAt: now + s.pausedLeftMs, pausedLeftMs: null } : { ...s, pausedLeftMs: Math.max(0, s.endsAt - now) };
  },
  skip(s, set, now, today) {
    return s.phase === "focus" ? this.startBreak(s, set, now, today) : s.phase === "idle" ? s : this.startFocus(s, set, now, today);
  },
  /** 時刻が来ていたら次の段階へ。→ [新しい状態, 出来事 | null]。休憩のあとは止まって待つ */
  advance(s, set, now, today) {
    if (s.phase === "idle" || s.pausedLeftMs != null || now < s.endsAt) return [s, null];
    const late = now - s.endsAt > POMODORO_LATE_MS;
    if (s.phase === "focus") {
      const r0 = this.roll(s, today);
      const r = { ...r0, completed: r0.completed + 1, focusMinutes: r0.focusMinutes + Math.round(s.lengthMs / 60_000) };
      if (late) return [this.stop(r), { from: "focus", to: "idle", completed: r.completed, late: true }];
      const kind = this.breakAfter(r.completed, set);
      return [this.begin(r, kind, this.minutesOf(kind, set), now), { from: "focus", to: kind, completed: r.completed, late: false }];
    }
    return [this.stop(s), { from: s.phase, to: "idle", completed: s.completed, late }];
  },
};

// ---- 今日の画面に何を出すか ----

export const elapsedMs = (s, now) => (s.accumulatedMs ?? 0) + (s.state === "RUNNING" && s.resumedAt != null ? Math.max(0, now - s.resumedAt) : 0);

export function formatElapsed(ms) {
  const s = Math.floor(Math.max(0, ms) / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const p = (n) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${p(m)}:${p(s % 60)}` : `${m}:${p(s % 60)}`;
}

/**
 * 候補の順番: いまの時刻に当たっている予定 → 今日のやること → 今日まだやっていないやりたいこと（あそぶは後）→ 今日「後回し」にしたもの。
 * @param now Date
 */
export function buildToday(state, now, maxOthers = 2) {
  const today = dayOf(now);
  const start = dayStartMs(now);
  const nowMin = minOf(now);
  const tasks = live(state.tasks);
  const stepsOf = {};
  for (const t of tasks) if (t.parentId != null) (stepsOf[t.parentId] ??= []).push(t);
  for (const k in stepsOf) stepsOf[k].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  const top = tasks.filter((t) => t.parentId == null).sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  const mine = top.filter((t) => t.day != null && t.day <= today && (t.doneAt == null || t.doneAt >= start));
  const rows = [...mine.filter((t) => t.doneAt == null), ...mine.filter((t) => t.doneAt != null)].map((task) => {
    const steps = stepsOf[task.id] ?? [];
    return { task, steps, nextStep: steps.find((s) => s.doneAt == null) ?? null };
  });
  const blocks = blocksOn(live(state.blocks), today);

  const open = live(state.sessions).filter((s) => s.state !== "DONE");
  const active = open.find((s) => s.state === "RUNNING") ?? null;
  const paused = open.filter((s) => s.state === "PAUSED");
  const busyTasks = new Set(open.map((s) => s.taskId).filter(Boolean));
  const busyBlocks = new Set(open.map((s) => s.blockId).filter(Boolean));
  const busyActs = new Set(open.filter((s) => s.taskId == null && s.blockId == null).map((s) => s.activityId).filter(Boolean));
  const deferredToday = (at) => at != null && at >= start;

  const blockIdeas = blocks
    .filter((b) => b.doneAt == null && !busyBlocks.has(b.id) && b.startMin <= nowMin && nowMin < b.endMin)
    .map((block) => ({ kind: "block", block }));
  const taskRows = rows.filter((r) => r.task.doneAt == null && !busyTasks.has(r.task.id));
  const acts = live(state.activities)
    .filter((a) => !a.archived && !busyActs.has(a.id) && (a.lastUsedAt ?? 0) < start)
    .sort(
      (a, b) =>
        (a.want === "desire" ? 1 : 0) - (b.want === "desire" ? 1 : 0) || (b.lastUsedAt ?? b.createdAt ?? 0) - (a.lastUsedAt ?? a.createdAt ?? 0),
    );
  const asTask = (r) => ({ kind: "task", task: r.task, step: r.nextStep });
  const asAct = (a) => ({ kind: "activity", activity: a });
  const fresh = [...taskRows.filter((r) => !deferredToday(r.task.deferredAt)).map(asTask), ...acts.filter((a) => !deferredToday(a.deferredAt)).map(asAct)];
  const deferred = [
    ...taskRows.filter((r) => deferredToday(r.task.deferredAt)).map((r) => [r.task.deferredAt, asTask(r)]),
    ...acts.filter((a) => deferredToday(a.deferredAt)).map((a) => [a.deferredAt, asAct(a)]),
  ]
    .sort((a, b) => a[0] - b[0])
    .map((x) => x[1]);
  const ideas = [...blockIdeas, ...fresh, ...deferred].slice(0, 1 + maxOthers);

  // 今日より先の日付のやることと、日付の無いやること（畳んで見せる）
  const later = top.filter((t) => t.doneAt == null && t.day != null && t.day > today).sort((a, b) => a.day - b.day || (a.dueMin ?? 0) - (b.dueMin ?? 0));
  const someday = top.filter((t) => t.doneAt == null && t.day == null);

  return {
    today,
    active,
    activeStep: active?.taskId ? (stepsOf[active.taskId] ?? []).find((s) => s.doneAt == null) ?? null : null,
    paused,
    next: ideas[0] ?? null,
    others: ideas.slice(1),
    rows,
    blocks,
    later,
    someday,
  };
}

// ---- 変える入口（LifeActions と同じ決まり） ----
// どの関数も、書く行（{t, row}）を out に足し、state にも入れる。画面はこれ以外の道でデータを変えない。

export function newId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const b = globalThis.crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export class Actions {
  /**
   * @param state 読み込んだ中身（emptyState の形）
   * @param dev 書き手の名前（web-xxxxxxxx）
   * @param now () => ミリ秒
   * @param lastStamp 前に書いた updatedAt（同じ書き手の中では必ず増やす）
   */
  constructor(state, dev, now = () => Date.now(), lastStamp = 0) {
    this.state = state;
    this.dev = dev;
    this.now = now;
    this.lastStamp = lastStamp;
    /** まだ置き場に出していない行 */
    this.out = [];
    /** 前の takeStep() のあとに書いた行の、書く前の姿（元に戻す用。表と id ごとに最初の 1 つ） */
    this.befores = new Map();
  }

  #put(t, row) {
    const k = `${t}\n${row.id}`;
    if (!this.befores.has(k)) this.befores.set(k, { t, id: row.id, before: this.state[t][row.id] ?? null });
    this.lastStamp = Math.max(this.now(), this.lastStamp + 1);
    const r = { ...row, updatedAt: this.lastStamp, dev: this.dev };
    this.state[t][r.id] = r;
    this.out.push({ t, row: r });
    return r;
  }

  /** 前に呼んでから書いた 1 回ぶん（{ label, rows }）。何も書いていなければ null */
  takeStep() {
    const rows = [...this.befores.values()].map((b) => ({ ...b, after: this.state[b.t][b.id] }));
    this.befores.clear();
    return rows.length ? { label: describeStep(rows), rows } : null;
  }

  /** 1 回ぶんを、書く前の姿に戻す（新しい版を足すだけ）。あとで別の端末が直した行は戻さない。戻さなかった数を返す */
  undo(step) {
    let skipped = 0;
    for (const u of step.rows) {
      const cur = this.state[u.t][u.id];
      if ((cur?.updatedAt ?? null) !== (u.after?.updatedAt ?? null)) {
        skipped++;
        continue;
      }
      this.#put(u.t, u.before ?? { ...u.after, deleted: true });
    }
    this.befores.clear(); // 戻したことは、元に戻すの対象にしない
    return skipped;
  }

  #live(t, id, what) {
    const r = this.state[t][id];
    if (!r || r.deleted) throw new Error(`${what}が見つかりません`);
    return r;
  }

  #openSessions() {
    return live(this.state.sessions).filter((s) => s.state !== "DONE");
  }
  #paused(s, t) {
    return { ...s, state: "PAUSED", accumulatedMs: elapsedMs(s, t), resumedAt: null };
  }
  #closed(s, t) {
    return { ...s, state: "DONE", accumulatedMs: elapsedMs(s, t), resumedAt: null, endedAt: t };
  }
  #today(t) {
    return dayOf(new Date(t));
  }

  createTask({ title, day = null, dueMin = null, remind = null, repeat = "", parentId = null, note = "" }) {
    const name = String(title ?? "").trim();
    if (!name) throw new Error("名前が空です");
    if (dueMin !== null && !(dueMin >= 0 && dueMin <= 1439)) throw new Error("時刻が正しくありません");
    const t = this.now();
    return this.#put("tasks", {
      id: newId(), title: name, note: String(note).trim(), parentId, activityId: null, goalId: null, day, doneAt: null,
      sortOrder: t, createdAt: t, want: "", deferredAt: null, deferCount: 0,
      dueMin, remind: dueMin === null ? null : remind, repeat, links: "", deleted: false,
    }).id;
  }

  /** 直す。渡さなかった項目（やりたいこととのつながり・開く先など）はそのまま */
  /** remind は何分前に通知するか（null は通知しない。時刻が無ければ通知しない。鳴らすのは PC と Android）。links は 1 行に 1 つの https:// */
  updateTask(id, { title, note = "", day = null, dueMin = null, repeat = "", remind, links }) {
    const x = this.#live("tasks", id, "やること");
    if (dueMin !== null && !(dueMin >= 0 && dueMin <= 1439)) throw new Error("時刻が正しくありません");
    const r = remind === undefined ? (x.remind ?? 0) : remind;
    if (r !== null && !(Number.isInteger(r) && r >= 0 && r <= 10080)) throw new Error("通知は 0〜10080 分前で入れてください");
    this.#put("tasks", {
      ...x, title: clean(title), note: String(note).trim(), day, dueMin, remind: dueMin === null ? null : r, repeat,
      links: links === undefined ? (x.links ?? "") : cleanLinks(links),
    });
  }

  /** 小さな一歩に分ける。空の行は飛ばす */
  splitTask(id, steps) {
    this.#live("tasks", id, "やること");
    for (const s of steps.map((x) => x.trim()).filter(Boolean)) this.createTask({ title: s, parentId: id });
  }

  // ---- 予定 ----

  #blockTimes(startMin, endMin) {
    if (!(startMin >= 0 && startMin <= 1439 && endMin >= 1 && endMin <= 1440 && startMin < endMin)) throw new Error("時刻が正しくありません");
  }

  createBlock({ day, startMin, endMin, title, note = "", weekly = false }) {
    this.#blockTimes(startMin, endMin);
    return this.#put("blocks", {
      id: newId(), day, startMin, endMin, title: clean(title), note: String(note).trim(), activityId: null, doneAt: null,
      repeat: weekly ? "weekly" : "", deleted: false,
    }).id;
  }

  /** Google カレンダーから来た予定（cal-）は、くり返しにしない */
  updateBlock(id, { day, startMin, endMin, title, note = "", weekly = null }) {
    this.#blockTimes(startMin, endMin);
    const old = this.#live("blocks", id, "予定");
    const repeat = weekly === null || String(id).startsWith("cal-") ? (old.repeat ?? "") : weekly ? "weekly" : "";
    // 毎週にした予定に、前に付けた「済み」が残っていると出なくなるので外す
    this.#put("blocks", { ...old, day, startMin, endMin, title: clean(title), note: String(note).trim(), repeat, doneAt: repeat === "weekly" ? null : old.doneAt });
  }

  deleteBlock(id) {
    const b = this.state.blocks[id];
    if (!b) return;
    for (const s of this.#openSessions().filter((s) => s.blockId === id)) this.#put("sessions", { ...s, deleted: true });
    this.#put("blocks", { ...b, deleted: true });
  }

  // ---- やりたいこと・めざす ----

  createActivity({ name, firstStep = "", goalId = null, want = "" }) {
    return this.#put("activities", {
      id: newId(), name: clean(name), firstStep: String(firstStep).trim(), goalId, nextNote: "", fieldsJson: "[]", archived: false,
      createdAt: this.now(), lastUsedAt: null, want, deferredAt: null, deferCount: 0, deleted: false,
    }).id;
  }

  updateActivity(id, { name, firstStep = "", goalId = null, want = "" }) {
    this.#put("activities", { ...this.#live("activities", id, "やりたいこと"), name: clean(name), firstStep: String(firstStep).trim(), goalId, want });
  }

  /** 一覧から外す。行は消さない。進行中・中断中のものは閉じる */
  archiveActivity(id) {
    const a = this.state.activities[id];
    if (!a) return;
    const t = this.now();
    for (const s of this.#openSessions().filter((s) => s.activityId === id && s.taskId == null)) this.#put("sessions", this.#closed(s, t));
    this.#put("activities", { ...a, archived: true });
  }

  createGoal({ title, note = "" }) {
    return this.#put("goals", { id: newId(), title: clean(title), note: String(note).trim(), archived: false, createdAt: this.now(), deleted: false }).id;
  }

  updateGoal(id, { title, note = "" }) {
    this.#put("goals", { ...this.#live("goals", id, "めざすこと"), title: clean(title), note: String(note).trim() });
  }

  archiveGoal(id) {
    const g = this.state.goals[id];
    if (!g) return;
    this.#put("goals", { ...g, archived: true });
    for (const a of live(this.state.activities).filter((a) => a.goalId === id)) this.#put("activities", { ...a, goalId: null });
  }

  // ---- 日記・メモ ----

  #noteOk(n) {
    if (!n.title && !n.body && n.photos === "[]" && !n.placeName && n.lat == null) throw new Error("書くことが空です");
    if (n.timeMin !== null && !(n.timeMin >= 0 && n.timeMin <= 1439)) throw new Error("時刻が変です");
  }

  /** photos は一覧（[{file, taken, name}]）。写真だけのメモでもよい */
  createNote({ day, timeMin = null, title = "", body = "", tags = [], photos = [], placeName = "", lat = null, lon = null }) {
    const n = {
      id: newId(), day, timeMin, title: String(title).trim(), body: String(body).trim(), tags: cleanTags(tags), placeName: String(placeName).trim(),
      lat, lon, photos: photosJson(photos), source: "diary", path: "", createdAt: this.now(), deleted: false,
    };
    this.#noteOk(n);
    return this.#put("notes", n).id;
  }

  updateNote(id, { day, timeMin = null, title = "", body = "", tags = [], photos = null, placeName = null, lat = null, lon = null }) {
    const old = this.#live("notes", id, "メモ");
    const n = {
      ...old, day, timeMin, title: String(title).trim(), body: String(body).trim(), tags: cleanTags(tags),
      photos: photos === null ? (old.photos ?? "[]") : photosJson(photos),
      ...(placeName === null ? {} : { placeName: String(placeName).trim(), lat, lon }),
    };
    this.#noteOk(n);
    this.#put("notes", n);
  }

  deleteNote(id) {
    this.#put("notes", { ...this.#live("notes", id, "メモ"), deleted: true });
  }

  // ---- AI に頼む（処理するのは PC の planner.py serve-asks） ----

  createAsk(text) {
    return this.#put("asks", {
      id: newId(), text: clean(text), state: "open", reply: "", changes: "", ops: "", undoNote: "", createdAt: this.now(), answeredAt: null,
      aiDev: null, aiFrom: null, aiTo: null, deleted: false,
    }).id;
  }

  /** 1 日の予定を AI と話して組む（kind: "plan"）。prevId は前の回の頼みごと。答えるのは PC の planner.py serve-asks */
  createPlanAsk(text, day, prevId = null) {
    return this.#put("asks", {
      id: newId(), kind: "plan", day, prevId, text: clean(text) || "この日の予定を組んで", state: "open", reply: "", changes: "", ops: "",
      undoNote: "", createdAt: this.now(), answeredAt: null, aiDev: null, aiFrom: null, aiTo: null, deleted: false,
    }).id;
  }

  approveAsk(id) {
    const a = this.#live("asks", id, "頼みごと");
    if (a.state !== "proposed") throw new Error("実行を待っている案ではありません");
    this.#put("asks", { ...a, state: "approved" });
  }

  cancelAsk(id) {
    const a = this.#live("asks", id, "頼みごと");
    if (a.state !== "proposed") throw new Error("実行を待っている案ではありません");
    this.#put("asks", { ...a, state: "cancelled", ops: "" });
  }

  undoAsk(id) {
    const a = this.#live("asks", id, "頼みごと");
    if (a.state !== "done" || a.aiFrom == null) throw new Error("戻せる変更がありません");
    this.#put("asks", { ...a, state: "undo" });
  }

  deleteAsk(id) {
    const a = this.state.asks[id];
    if (a) this.#put("asks", { ...a, deleted: true });
  }

  /** 動いているものを中断に回す（ポモドーロの集中を始めるとき。同時に 2 つの時計を動かさない） */
  pauseRunningSessions() {
    const t = this.now();
    for (const s of this.#openSessions().filter((s) => s.state === "RUNNING")) this.#put("sessions", this.#paused(s, t));
  }

  setTaskDone(id, done) {
    const x = this.#live("tasks", id, "やること");
    const t = this.now();
    // くり返すものは、完了にすると消えずに次の日付へ進む
    if (done && x.parentId == null && x.day != null) {
      const next = nextRepeatDay(x.repeat ?? "", x.day, this.#today(t));
      if (next !== null) {
        for (const s of this.#openSessions().filter((s) => s.taskId === id)) this.#put("sessions", this.#closed(s, t));
        for (const s of live(this.state.tasks).filter((s) => s.parentId === id)) this.#put("tasks", { ...s, doneAt: null });
        this.#put("tasks", { ...x, day: next, doneAt: null, deferredAt: null });
        return;
      }
    }
    this.#put("tasks", { ...x, doneAt: done ? (x.doneAt ?? t) : null });
    if (done && x.parentId == null) {
      for (const s of this.#openSessions().filter((s) => s.taskId === id)) this.#put("sessions", this.#closed(s, t));
    }
  }

  /** 分けた一歩ごと消す（消した印を付ける）。画面の側で確かめてから呼ぶ */
  deleteTask(id) {
    const x = this.state.tasks[id];
    if (!x) return;
    for (const s of this.#openSessions().filter((s) => s.taskId === id)) this.#put("sessions", { ...s, deleted: true });
    for (const s of [...live(this.state.tasks).filter((s) => s.parentId === id), x]) this.#put("tasks", { ...s, deleted: true });
  }

  deferTask(id) {
    const x = this.#live("tasks", id, "やること");
    this.#put("tasks", { ...x, deferredAt: this.now(), deferCount: (x.deferCount ?? 0) + 1 });
  }

  deferActivity(id) {
    const a = this.#live("activities", id, "やりたいこと");
    this.#put("activities", { ...a, deferredAt: this.now(), deferCount: (a.deferCount ?? 0) + 1 });
  }

  /** 予定を済みにする。毎週の予定は印を付けず、その回の 7 日後へ進める */
  setBlockDone(id, occurrenceDay = null) {
    const b = this.#live("blocks", id, "予定");
    const t = this.now();
    if (isWeekly(b)) this.#put("blocks", { ...b, day: (occurrenceDay ?? firstOccurrence(b, this.#today(t))) + 7, doneAt: null });
    else this.#put("blocks", { ...b, doneAt: b.doneAt ?? t });
    for (const s of this.#openSessions().filter((s) => s.blockId === id)) this.#put("sessions", this.#closed(s, t));
  }

  /** 始める。動いているものは中断に回す（同時に動くのは 1 つ）。同じものが中断中なら、それを再開する */
  startSession({ taskId = null, blockId = null, activityId = null, targetMin = null }) {
    const t = this.now();
    const task = taskId ? this.#live("tasks", taskId, "やること") : null;
    const block = blockId ? this.#live("blocks", blockId, "予定") : null;
    const actId = activityId ?? task?.activityId ?? block?.activityId ?? null;
    const a0 = actId ? this.state.activities[actId] : null;
    const act = a0 && !a0.deleted ? a0 : null;
    if (!task && !block && !act) throw new Error("始めるものが選ばれていません");
    const open = this.#openSessions();
    const same = open.find((s) => (task ? s.taskId === task.id : block ? s.blockId === block.id : s.taskId == null && s.blockId == null && s.activityId === act.id));
    for (const s of open.filter((s) => s.state === "RUNNING" && s.id !== same?.id)) this.#put("sessions", this.#paused(s, t));
    if (act) this.#put("activities", { ...act, lastUsedAt: t });
    if (same) {
      if (same.state === "PAUSED") this.#put("sessions", { ...same, state: "RUNNING", resumedAt: t, targetMin: targetMin ?? same.targetMin ?? null });
      return same.id;
    }
    return this.#put("sessions", {
      id: newId(), activityId: act?.id ?? null, taskId: task?.id ?? null, blockId: block?.id ?? null,
      title: task?.title ?? block?.title ?? act.name, state: "RUNNING", startedAt: t, resumedAt: t, accumulatedMs: 0,
      targetMin, resumeNote: "", valuesJson: "{}", endedAt: null, deleted: false,
    }).id;
  }

  pauseSession(id, resumeNote = null) {
    const s = this.#live("sessions", id, "記録");
    if (s.state === "DONE") return;
    const p = s.state === "RUNNING" ? this.#paused(s, this.now()) : s;
    this.#put("sessions", resumeNote !== null ? { ...p, resumeNote: resumeNote.trim() } : p);
  }

  resumeSession(id) {
    const s = this.#live("sessions", id, "記録");
    if (s.state !== "PAUSED") return;
    const t = this.now();
    for (const r of this.#openSessions().filter((r) => r.state === "RUNNING")) this.#put("sessions", this.#paused(r, t));
    this.#put("sessions", { ...s, state: "RUNNING", resumedAt: t });
    const a = s.activityId ? this.state.activities[s.activityId] : null;
    if (a) this.#put("activities", { ...a, lastUsedAt: t });
  }

  /** 終える。やることなら完了にする。予定なら済みにする。やりたいことなら「次はここから」を残す */
  completeSession(id, nextNote = "") {
    const s = this.#live("sessions", id, "記録");
    if (s.state === "DONE") return;
    const t = this.now();
    this.#put("sessions", this.#closed(s, t));
    if (s.taskId != null) {
      if (this.state.tasks[s.taskId] && !this.state.tasks[s.taskId].deleted) this.setTaskDone(s.taskId, true);
    } else if (s.blockId != null) {
      const b = this.state.blocks[s.blockId];
      if (b) this.#put("blocks", isWeekly(b) ? { ...b, day: firstOccurrence(b, this.#today(t)) + 7, doneAt: null } : { ...b, doneAt: b.doneAt ?? t });
    } else if (s.activityId != null) {
      const a = this.state.activities[s.activityId];
      if (a) this.#put("activities", { ...a, nextNote: nextNote.trim(), lastUsedAt: t });
    }
  }
}
