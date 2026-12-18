// ウェブ版が自分で AI（Google Gemini の無料枠）を呼ぶ部分（2026-12-17〜）。
// 決まりは PC の tools/planner.py（AI_RULES・PLAN_RULES・ai_context・apply_op・answer_ask・answer_plan・apply_ask）を写したもの。
// どちらかを変えたら、もう一方もそろえる。
//
// - キーとモデルは、この端末の中（localStorage）にだけ置く。置き場（pCloud）には出さない
// - キーが入っていなければ、これまでどおり頼みを置くだけ（PC の serve-asks が答える）
// - 「実行」は、キーが無くてもこの端末で当てはめる（PC が止まっていても入る）
import { blockRepeatLabel, blocksOn, carriedInto, endHm, countUntil, REPEAT_KINDS, weekIndex, dayAfterDone, dayOf, hm, isRepeating, firstOccurrence, live, monthlyRule, newId, nextRepeatDay, occursOn, REPEAT_LABEL, weeklyEdit } from "./core.js?v=12";

const AI_CFG = "conductor.web.ai";
// 既定は flash-lite（2026-12-18: 予定を組む頼み 1 件で flash-lite 2〜3 秒、3.6-flash は 27 秒〜200 秒超。
// iPhone では待っているあいだに Safari を離れると「Load failed」で切れるので、速いほうを既定にした）
export const AI_MODELS = ["gemini-3.5-flash-lite", "gemini-3.6-flash", "gemini-3.8-flash"];
export const AI_MODEL_NOTE = { "gemini-3.5-flash-lite": "速い（数秒）", "gemini-3.6-flash": "よく考える（30 秒〜数分）", "gemini-3.8-flash": "よく考える（30 秒〜数分）" };
const AI_CFG_V = 2; // v2: 既定を flash-lite に替えた。前の既定（3.6-flash）のままの人は flash-lite に移す

export function loadAi() {
  try {
    const c = { key: "", model: AI_MODELS[0], ...(JSON.parse(localStorage.getItem(AI_CFG)) ?? {}) };
    if ((c.v ?? 1) < AI_CFG_V && c.model === "gemini-3.6-flash") c.model = AI_MODELS[0];
    return c;
  } catch {
    return { key: "", model: AI_MODELS[0] };
  }
}
export const saveAi = (c) => localStorage.setItem(AI_CFG, JSON.stringify({ key: c.key.trim(), model: c.model.trim() || AI_MODELS[0], who: c.who || "gemini", v: AI_CFG_V }));
// 答える AI（2026-12-18 利用者「ジェミニかクロードか選べた方がいい」「クロードでも内部の記憶を使うか、プロンプトだけ見て組むか選べないといけない」）
// gemini: この端末から Gemini（キーが無ければ PC。PC でも記憶は使わない） / claude: PC の Claude（記憶なし） / claude-memory: PC の Claude（記憶も）
export const AI_WHO = { gemini: "Gemini", claude: "Claude（書いたことと Conductor の中身だけ）", "claude-memory": "Claude（Claude の記憶も使う）" };
export const aiWho = (c = loadAi()) => (AI_WHO[c.who] ? c.who : "gemini");
/** 頼みごとの行の ai に入れる値（PC の planner.py pick_chain が読む）。Gemini なら "" */
export const aiPick = (c = loadAi()) => (aiWho(c) === "gemini" ? "" : aiWho(c));
export const aiReady = (c = loadAi()) => aiWho(c) === "gemini" && c.key !== "";
/** 行の aiBy（"gemini:…" "claude-code:sonnet:memory" など）を短い名前に */
export const aiByLabel = (by) => (!by ? "" : by.startsWith("gemini") ? "Gemini" : by.startsWith("claude-code") ? (by.endsWith(":memory") ? "Claude（記憶あり）" : "Claude") : by.split(":")[0]);

/** Gemini を呼んで、返ってきた文字を返す。ブラウザから直接（キーはヘッダーで渡す。URL には入れない） */
export async function callGemini(rules, prompt, c = loadAi()) {
  if (!c.key) throw new Error("AI のキーが入っていません（すべて → 設定）");
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(c.model)}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": c.key },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: rules }] },
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0, responseMimeType: "application/json" },
    }),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const m = body?.error?.message ?? `HTTP ${res.status}`;
    if (res.status === 429) throw new Error(`無料で使える量をいまは使い切っています。少し待ってから（${m.slice(0, 120)}）`);
    if (res.status === 400 || res.status === 403) throw new Error(`キーかモデル名が通りませんでした（${m.slice(0, 160)}）`);
    throw new Error(m.slice(0, 200));
  }
  const text = (body?.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("");
  if (!text) throw new Error(`返事が空でした（${body?.candidates?.[0]?.finishReason ?? "理由不明"}）`);
  return text;
}

// ---- 日付・時刻（planner.py と同じ書き方） ----

const WEEK = "月火水木金土日"; // planner.py の WEEK（月曜はじまり）
const ymd = (day) => new Date(day * 86400000).toISOString().slice(0, 10);
const wd = (day) => WEEK[(new Date(day * 86400000).getUTCDay() + 6) % 7];
const today = () => dayOf(new Date());

function dayLabelP(n) {
  if (n == null) return "いつか";
  const d = new Date(n * 86400000);
  const name = { 0: "今日", 1: "明日" }[n - today()];
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}(${wd(n)})` + (name ? `・${name}` : "");
}

const shortId = (i) => (i.startsWith("cal-") ? i.slice(0, 12) : i.slice(0, 8));

function occurrences(blocks, lo, hi) {
  const out = [];
  for (let d = lo; d <= hi; d++) out.push(...blocksOn(blocks, d));
  return out;
}

function taskWhen(t) {
  const parts = [];
  const head = [REPEAT_LABEL[t.repeat] ?? "", t.dueMin != null ? hm(t.dueMin) : ""].filter(Boolean).join(" ");
  if (head) parts.push(head);
  if (t.remind != null && t.dueMin != null) parts.push("通知あり");
  const n = String(t.links ?? "").split("\n").filter((x) => x.trim()).length;
  if (n) parts.push(`開く先 ${n} 件`);
  return parts.join("・");
}

const WANT_LABEL = { future: "のばす", desire: "あそぶ", "": "分けない" };

// ---- AI に見せる「いまの中身」（planner.py の ai_context） ----

export function aiContext(state, now = new Date()) {
  const t0 = dayOf(now);
  const out = [`いま: ${ymd(t0)}（${wd(t0)}）${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`, ""];
  const mem = live(state.memory ?? {}).sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
  if (mem.length) out.push("## 覚えていること（利用者が前に言ったこと。守る）", ...mem.map((m) => `[${shortId(m.id)}] ${m.text}`), "");
  out.push("## 予定（今日から 14 日）");
  const blocks = occurrences(Object.values(state.blocks), t0, t0 + 14);
  for (const b of blocks)
    out.push(`[${shortId(b.id)}] ${ymd(b.day)} ${hm(b.startMin)}-${hm(b.endMin)} ${b.title}` + (blockRepeatLabel(b) ? `（${blockRepeatLabel(b)}）` : "") + (b.doneAt ? "（済み）" : "") + (b.note ? ` / ${b.note}` : ""));
  if (!blocks.length) out.push("（なし）");
  out.push("", "## やること（終わっていないもの）");
  const tasks = live(state.tasks).filter((t) => t.doneAt == null).sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  for (const t of tasks) {
    const w = taskWhen(t);
    out.push(`[${shortId(t.id)}] ${t.title}（${t.day == null ? "いつか" : ymd(t.day)}）` + (w ? ` ${w}` : "") + (t.want ? ` want=${t.want}` : "")
      + (t.parentId ? ` ←[${shortId(t.parentId)}] の一歩` : "") + (t.note ? ` / ${t.note}` : ""));
  }
  if (!tasks.length) out.push("（なし）");
  out.push("", "## やりたいこと（くり返すもの）");
  const acts = live(state.activities).filter((a) => !a.archived);
  for (const a of acts) out.push(`[${shortId(a.id)}] ${a.name}` + (a.want ? ` want=${a.want}` : "") + (a.firstStep ? ` / 最初の一歩: ${a.firstStep}` : ""));
  if (!acts.length) out.push("（なし）");
  const goals = live(state.goals).filter((g) => !g.archived);
  if (goals.length) out.push("", "## 目指していること", ...goals.map((g) => `[${shortId(g.id)}] ${g.title}`));
  return out.join("\n");
}

// ---- 指示を確かめて当てはめる（planner.py の apply_op） ----

class OpError extends Error {}

function find(state, table, key) {
  if (typeof key !== "string" || key.length < 6) throw new OpError(`id がありません（${JSON.stringify(key)}）`);
  const hits = live(state[table]).filter((r) => r.id.startsWith(key));
  if (hits.length !== 1) throw new OpError(`id ${key} に当たるものが ${hits.length} 件`);
  return hits[0];
}
function text(o, k, required = false, limit = 200) {
  let v = o[k] ?? "";
  if (typeof v !== "string") throw new OpError(`${k} が文字ではありません`);
  v = v.trim();
  if (required && !v) throw new OpError(`${k} が空です`);
  return v.slice(0, limit);
}
function day(v) {
  if (v == null) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v));
  const n = m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000 : NaN;
  if (!Number.isInteger(n) || ymd(n) !== String(v)) throw new OpError(`日付が読めません（${JSON.stringify(v)}）`);
  return n;
}
function min(v) {
  const m = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(String(v ?? ""));
  const n = m ? +m[1] * 60 + +m[2] : NaN;
  if (!(n >= 0 && n <= 1440)) throw new OpError(`時刻が読めません（${JSON.stringify(v)}）`);
  return n;
}
function want(v) {
  if (v == null || v === "") return "";
  if (v !== "future" && v !== "desire") throw new OpError(`want が正しくありません（${JSON.stringify(v)}）`);
  return v;
}
function time(v) {
  if (v == null || v === "") return null;
  const m = min(v);
  if (m > 1439) throw new OpError(`時刻が読めません（${JSON.stringify(v)}）`);
  return m;
}
/** 予定の終わり。0 時をまたぐ予定は「25:00」のように 24 を足して書くか、始まりより前の時刻（23:00 からの「01:00」）で書く → 48:00 まで */
function endOf(v, s) {
  const m = /^\s*(\d{1,2}):([0-5]\d)\s*$/.exec(String(v ?? ""));
  let n = m ? +m[1] * 60 + +m[2] : NaN;
  if (n >= 0 && n <= s) n += 1440;
  if (!(n > s && n <= 2880)) throw new OpError(`時刻が読めません（${JSON.stringify(v)}）`);
  return n;
}
function repeat(v) {
  if (v == null || v === "") return "";
  if (!["daily", "weekdays", "weekly", "monthly"].includes(v)) throw new OpError(`repeat が正しくありません（${JSON.stringify(v)}）`);
  return v;
}
function links(v) {
  if (v == null || v === "") return "";
  if (typeof v === "string") v = v.split("\n");
  if (!Array.isArray(v) || v.length > 12) throw new OpError("links の形が正しくありません");
  const out = [];
  for (let x of v) {
    x = String(x).trim();
    if (!x) continue;
    if (!/^https:\/\/[A-Za-z0-9.-]+\.[A-Za-z]{2,}(\/\S*)?$/.test(x) || x.length > 300) throw new OpError(`開く先として使えません（${x.slice(0, 60)}）`);
    out.push(x);
  }
  return out.join("\n");
}
function timing(o, base) {
  const n = { ...base };
  if ("time" in o) n.dueMin = time(o.time);
  if ("notify" in o) n.remind = o.notify ? 0 : null;
  if ("repeat" in o) n.repeat = repeat(o.repeat);
  if ("links" in o) n.links = links(o.links);
  if (n.dueMin == null) n.remind = null;
  if ((n.dueMin != null || n.repeat) && n.day == null) throw new OpError("時刻やくり返しを付けるには、始める日（day）が要ります");
  return n;
}
function blockRepeat(o) {
  const v = o.repeat || "";
  if (v !== "" && !REPEAT_KINDS.includes(v)) throw new OpError("予定のくり返しは daily・weekly・monthly・yearly のどれかです");
  return v;
}
/**
 * rule を確かめて保存する形にする（planner.py の _rule_for と同じ）。末尾の "!h" は「祝日は休み」。
 * 毎週の "/n" には day の週の余り、毎日の "/n" には day の余りを足して "/n:r" にする。読めなければ OpError
 */
function ruleFor(o, rep, d) {
  if (!rep) return "";
  const raw = String(o.rule ?? "").replace(/\s/g, "");
  const i = raw.indexOf("!");
  const main = i < 0 ? raw : raw.slice(0, i);
  const tail = i >= 0 ? "!h" : "";
  if (i >= 0 && raw.slice(i) !== "!h") throw new OpError(`rule の終わりは "!h"（祝日は休み）だけです（${JSON.stringify(o.rule)}）`);
  const bad = () => new OpError(`rule が正しくありません（${JSON.stringify(o.rule ?? null)}）`);
  if (rep === "monthly") {
    if (main !== "" && !/^([1-9]|[12][0-9]|3[01])$/.test(main) && !/^(-1|[1-5]):[0-6](,(-1|[1-5]):[0-6])*$/.test(main)) throw bad();
    return main + tail;
  }
  if (rep === "yearly") {
    if (main !== "" && !/^(1[0-2]|[1-9])-([1-9]|[12][0-9]|3[01])$/.test(main)) throw bad();
    return main + tail;
  }
  if (rep === "daily") {
    const m = main.match(/^(?:\/([1-9]\d?)(?::\d+)?)?$/);
    if (!m) throw bad();
    return (!m[1] || +m[1] === 1 ? "" : `/${m[1]}:${d % +m[1]}`) + tail;
  }
  const m = main.match(/^([0-6](?:,[0-6])*)?(?:\/([1-9])(?::[0-8])?)?$/);
  if (!m) throw bad();
  if (!m[2] || +m[2] === 1) return (m[1] ?? "") + tail;
  const n = +m[2];
  return `${m[1] ?? new Date(d * 86400000).getUTCDay()}/${n}:${weekIndex(d) % n}` + tail;
}
/** until か count（○回で終わり）を until の日に。どちらも無ければ undefined（変えない） */
function untilFor(o, row) {
  if ("count" in o && o.count != null) {
    const n = Math.floor(+o.count);
    if (!(n >= 1 && n <= 999)) throw new OpError("count は 1〜999 です");
    const u = countUntil({ ...row, until: null }, n);
    if (u == null) throw new OpError("その回数の回が見つかりません");
    return u;
  }
  if ("until" in o) {
    if (o.until == null || o.until === "") return null;
    const u = day(o.until);
    if (u == null) throw new OpError("until は YYYY-MM-DD です");
    return u;
  }
  return undefined;
}
const span = (b) => `${dayLabelP(b.day)} ${hm(b.startMin)}–${endHm(b.endMin)}`;
const nowMs = () => Date.now();

function finishTask(t) {
  const nxt = t.day != null && !t.parentId ? nextRepeatDay(t.repeat || "", t.day, today()) : null;
  if (nxt != null) return { ...t, day: nxt, doneAt: null, deferredAt: null };
  return { ...t, doneAt: t.doneAt ?? nowMs() };
}

/** update_block・delete_block に scope（"this" / "following"）と date が付いたとき（planner.py の _weekly_op） */
function weeklyOp(state, put, o) {
  const b = find(state, "blocks", o.id);
  if (!isRepeating(b)) throw new OpError(`「${b.title}」はくり返す予定ではないので、scope は付けられません`);
  if (o.scope !== "this" && o.scope !== "following") throw new OpError(`scope は this か following です（${JSON.stringify(o.scope)}）`);
  const d = day(o.date);
  if (d == null || !occursOn(b, d)) throw new OpError(`「${b.title}」は ${o.date} に回がありません`);
  const when = o.scope === "this" ? "この回だけ" : "この回から先";
  const occ = { ...b, day: d };
  if (o.op === "delete_block") {
    for (const r of weeklyEdit(b, d, o.scope, null, newId)) put("blocks", r);
    return `− 予定 ${span(occ)}「${b.title}」（${when}）`;
  }
  const v = { day: d, startMin: b.startMin, endMin: b.endMin, title: b.title, note: b.note ?? "" };
  if ("day" in o) {
    v.day = day(o.day);
    if (v.day == null) throw new OpError("予定には日付が要ります");
  }
  if ("start" in o) v.startMin = min(o.start);
  if ("end" in o) v.endMin = endOf(o.end, v.startMin);
  if (!(v.startMin >= 0 && v.startMin < 1440 && v.startMin < v.endMin && v.endMin <= 2880)) throw new OpError("終わりが始まりより前です");
  if ("title" in o) v.title = text(o, "title", true);
  if ("note" in o) v.note = text(o, "note", false, 1000);
  const after = { ...b, ...v };
  const diff = [...(span(after) !== span(occ) ? [`${span(occ)} → ${span(after)}`] : []), ...(v.title !== b.title ? [`題「${b.title}」→「${v.title}」`] : []), ...(v.note !== (b.note ?? "") ? ["メモ"] : [])];
  if (!diff.length) throw new OpError(`「${b.title}」は変わるところがありません`);
  for (const r of weeklyEdit(b, d, o.scope, v, newId)) put("blocks", r);
  return `✎ 予定「${b.title}」（${when}）: ${diff.join("、")}`;
}

/** 指示 1 つを当てはめ、「何を変えたか」を 1 行で返す。put(t, row) は行を書く口。おかしな指示は OpError */
function applyOp(state, put, o) {
  if (!o || typeof o !== "object" || Array.isArray(o)) throw new OpError("指示の形が正しくありません");
  const op = o.op;
  if (op === "add_task") {
    const t = nowMs();
    const row = timing(o, {
      id: newId(), title: text(o, "title", true), note: text(o, "note", false, 1000), parentId: null, activityId: null, goalId: null,
      day: day(o.day), doneAt: null, sortOrder: t, createdAt: t, want: want(o.want), deferredAt: null, deferCount: 0,
      dueMin: null, remind: null, repeat: "", links: "", deleted: false,
    });
    const r = put("tasks", row);
    const w = taskWhen(r);
    return [`＋ やること「${r.title}」（${dayLabelP(r.day)}` + (w ? `、${w}` : "") + "）", ...String(r.links).split("\n").filter(Boolean).map((x) => `　　開く先: ${x}`)].join("\n");
  }
  if (op === "update_task") {
    const t = find(state, "tasks", o.id);
    let n = { ...t };
    const diff = [];
    if ("title" in o) n.title = text(o, "title", true);
    if ("day" in o) n.day = day(o.day);
    if ("want" in o) n.want = want(o.want);
    if ("note" in o) n.note = text(o, "note", false, 1000);
    n = timing(o, n);
    if ("done" in o) n = o.done ? finishTask(n) : { ...n, doneAt: null };
    if (taskWhen(n) !== taskWhen(t) || (n.links ?? "") !== (t.links ?? "")) diff.push(`時刻まわり →「${taskWhen(n) || "なし"}」`);
    if (n.title !== t.title) diff.push(`題「${t.title}」→「${n.title}」`);
    if ((n.day ?? null) !== (t.day ?? null)) diff.push(`日 ${dayLabelP(t.day)} → ${dayLabelP(n.day)}`);
    if ((n.want ?? "") !== (t.want ?? "")) diff.push(`種類 → ${WANT_LABEL[n.want ?? ""]}`);
    if ((n.note ?? "") !== (t.note ?? "")) diff.push("メモ");
    if ((n.doneAt == null) !== (t.doneAt == null)) diff.push(n.doneAt ? "完了にした" : "未完了に戻した");
    if (!diff.length) throw new OpError(`「${t.title}」は変わるところがありません`);
    put("tasks", n);
    return `✎ やること「${t.title}」: ${diff.join("、")}`;
  }
  if (op === "delete_task") {
    const t = find(state, "tasks", o.id);
    const kids = live(state.tasks).filter((k) => k.parentId === t.id);
    for (const k of kids) put("tasks", { ...k, deleted: true });
    put("tasks", { ...t, deleted: true });
    return `− やること「${t.title}」` + (kids.length ? `（分けた一歩 ${kids.length} 個も）` : "");
  }
  if (op === "add_block") {
    const d = day(o.day);
    if (d == null) throw new OpError("予定には日付が要ります");
    const s = min(o.start);
    if (s >= 1440) throw new OpError(`時刻が読めません（${JSON.stringify(o.start)}）`);
    const e = endOf(o.end, s);
    const rep = blockRepeat(o);
    const row = { id: newId(), day: d, startMin: s, endMin: e, title: text(o, "title", true), note: text(o, "note", false, 1000), activityId: null, doneAt: null, repeat: rep, rule: ruleFor(o, rep, d), until: null, deleted: false };
    if (rep) row.until = untilFor(o, row) ?? null;
    const r = put("blocks", row);
    return `＋ 予定 ${blockRepeatLabel(r) ? blockRepeatLabel(r) + " " : ""}${span(r)}「${r.title}」`;
  }
  if ((op === "update_block" || op === "delete_block") && o.scope != null) return weeklyOp(state, put, o);
  if (op === "update_block") {
    const b = find(state, "blocks", o.id);
    const n = { ...b };
    const diff = [];
    if (b.id.startsWith("cal-") && Object.keys(o).some((k) => !["op", "id", "done"].includes(k)))
      throw new OpError(`「${b.title}」は Google カレンダーの予定なので、ここからはまだ変えられません`);
    if ("day" in o) {
      n.day = day(o.day);
      if (n.day == null) throw new OpError("予定には日付が要ります");
    }
    if ("start" in o) n.startMin = min(o.start);
    if ("end" in o) n.endMin = endOf(o.end, n.startMin);
    if (!(n.startMin >= 0 && n.startMin < 1440 && n.startMin < n.endMin && n.endMin <= 2880)) throw new OpError("終わりが始まりより前です");
    if ("title" in o) n.title = text(o, "title", true);
    if ("note" in o) n.note = text(o, "note", false, 1000);
    if ("repeat" in o) {
      n.repeat = blockRepeat(o);
      n.rule = n.repeat && "rule" in o ? ruleFor(o, n.repeat, n.day) : n.repeat === b.repeat ? (b.rule ?? "") : "";
    } else if ("rule" in o && isRepeating(b)) n.rule = ruleFor(o, b.repeat, n.day);
    if (!n.repeat) n.until = null;
    else { const u = untilFor(o, n); if (u !== undefined) n.until = u; }
    if ((n.until ?? null) !== (b.until ?? null)) diff.push(n.until == null ? "終わりを外した" : `${dayLabelP(n.until)} で終わり`);
    if ((blockRepeatLabel(n) ?? "") !== (blockRepeatLabel(b) ?? "")) diff.push(blockRepeatLabel(n) ? `${blockRepeatLabel(n)}にした` : `${blockRepeatLabel(b)}をやめた`);
    if ("done" in o) {
      if (isRepeating(n)) {
        if (o.done) {
          n.day = dayAfterDone(n, firstOccurrence(n, today()));
          diff.push("この回を済みにした");
        }
        n.doneAt = null;
      } else n.doneAt = o.done ? (b.doneAt ?? nowMs()) : null;
    }
    if (span(n) !== span(b)) diff.push(`${span(b)} → ${span(n)}`);
    if (n.title !== b.title) diff.push(`題「${b.title}」→「${n.title}」`);
    if ((n.note ?? "") !== (b.note ?? "")) diff.push("メモ");
    if ((n.doneAt == null) !== (b.doneAt == null)) diff.push(n.doneAt ? "済みにした" : "済みを外した");
    if (!diff.length) throw new OpError(`「${b.title}」は変わるところがありません`);
    put("blocks", n);
    return `✎ 予定「${b.title}」: ${diff.join("、")}`;
  }
  if (op === "delete_block") {
    const b = find(state, "blocks", o.id);
    if (b.id.startsWith("cal-")) throw new OpError(`「${b.title}」は Google カレンダーの予定なので、ここからはまだ消せません`);
    put("blocks", { ...b, deleted: true });
    return `− 予定 ${span(b)}「${b.title}」`;
  }
  if (op === "add_activity") {
    const r = put("activities", {
      id: newId(), name: text(o, "name", true), firstStep: text(o, "firstStep"), goalId: null, nextNote: "", fieldsJson: "[]", archived: false,
      createdAt: nowMs(), lastUsedAt: null, want: want(o.want), deferredAt: null, deferCount: 0, deleted: false,
    });
    return `＋ やりたいこと「${r.name}」` + (r.want ? `（${WANT_LABEL[r.want]}）` : "");
  }
  if (op === "update_activity") {
    const a = find(state, "activities", o.id);
    const n = { ...a };
    const diff = [];
    if ("name" in o) n.name = text(o, "name", true);
    if ("firstStep" in o) n.firstStep = text(o, "firstStep");
    if ("want" in o) n.want = want(o.want);
    if (n.name !== a.name) diff.push(`名前「${a.name}」→「${n.name}」`);
    if ((n.firstStep ?? "") !== (a.firstStep ?? "")) diff.push(`最初の一歩 →「${n.firstStep}」`);
    if ((n.want ?? "") !== (a.want ?? "")) diff.push(`種類 → ${WANT_LABEL[n.want ?? ""]}`);
    if (!diff.length) throw new OpError(`「${a.name}」は変わるところがありません`);
    put("activities", n);
    return `✎ やりたいこと「${a.name}」: ${diff.join("、")}`;
  }
  if (op === "delete_activity") {
    const a = find(state, "activities", o.id);
    put("activities", { ...a, archived: true });
    return `− やりたいこと「${a.name}」（一覧から外した）`;
  }
  if (op === "add_goal") {
    const r = put("goals", { id: newId(), title: text(o, "title", true), note: text(o, "note", false, 1000), archived: false, createdAt: nowMs(), deleted: false });
    return `＋ 目指していること「${r.title}」`;
  }
  if (op === "update_goal") {
    const g = find(state, "goals", o.id);
    const n = { ...g, title: "title" in o ? text(o, "title", true) : g.title, note: "note" in o ? text(o, "note", false, 1000) : (g.note ?? "") };
    if (n.title === g.title && n.note === (g.note ?? "")) throw new OpError(`「${g.title}」は変わるところがありません`);
    put("goals", n);
    return `✎ 目指していること「${g.title}」` + (n.title !== g.title ? ` →「${n.title}」` : ": メモ");
  }
  if (op === "delete_goal") {
    const g = find(state, "goals", o.id);
    put("goals", { ...g, archived: true });
    return `− 目指していること「${g.title}」（一覧から外した）`;
  }
  if (op === "remember") {
    const t = text(o, "text", true, 300);
    if (live(state.memory ?? {}).some((m) => m.text === t)) throw new OpError(`「${t}」はもう覚えています`);
    put("memory", { id: newId(), text: t, createdAt: nowMs(), deleted: false });
    return `＋ 覚える「${t}」`;
  }
  if (op === "forget") {
    const m = find({ ...state, memory: state.memory ?? {} }, "memory", o.id);
    put("memory", { ...m, deleted: true });
    return `− 覚えていたことを消す「${m.text}」`;
  }
  throw new OpError(`知らない種類の指示です（${JSON.stringify(op)}）`);
}

const MAX_OPS = 60;
const REPLY_MAX = 400;
const PLAN_REPLY_MAX = 1200;
const PLAN_OPS = ["add_block", "update_block", "delete_block", "update_task", "add_task", "add_activity", "remember", "forget"];
const PLAN_TURNS = 8;

/** 指示を順に当てはめて、「何が変わるか」の行を返す。できない指示は「× できなかった: …」 */
export function tryOps(state, put, ops) {
  const lines = [];
  if (ops.length > MAX_OPS) {
    lines.push(`× 指示が多すぎるので、最初の ${MAX_OPS} 個だけにしました（全部で ${ops.length} 個）`);
    ops = ops.slice(0, MAX_OPS);
  }
  for (const o of ops) {
    try {
      lines.push(applyOp(state, put, o));
    } catch (e) {
      if (!(e instanceof OpError)) throw e;
      lines.push(`× できなかった: ${e.message}`);
    }
  }
  return lines;
}

/** 写しの上で試す（本物は変えない）。終わったあとの写しも返す */
function trial(state, ops) {
  const copy = structuredClone({ ...state, memory: state.memory ?? {} });
  const put = (t, row) => (copy[t][row.id] = { ...row });
  return { lines: tryOps(copy, put, ops), after: copy };
}

function parseAi(textOut) {
  const i = textOut.indexOf("{");
  const j = textOut.lastIndexOf("}");
  if (i < 0 || j <= i) throw new Error("JSON がありません");
  const o = JSON.parse(textOut.slice(i, j + 1));
  const reply = o.reply ?? "";
  const ops = o.ops ?? [];
  if (typeof reply !== "string" || !Array.isArray(ops)) throw new Error("形が違います");
  return [reply.trim(), ops];
}


const failed = (ask, e) => ({ ...ask, aiBy: `gemini:${loadAi().model}`, state: "failed", reply: `AI から読める返事が来ませんでした（${String(e?.message ?? e).slice(-200)}）`, changes: "", ops: "", answeredAt: nowMs() });

// ---- ふつうの頼みごと（planner.py の answer_ask） ----

export async function answerAsk(state, ask) {
  let reply, ops;
  try {
    [reply, ops] = parseAi(await callGemini(AI_RULES, `# いまの中身\n${aiContext(state)}\n\n# 頼みごと\n${ask.text}\n`));
  } catch (e) {
    return failed(ask, e);
  }
  if (reply.length > REPLY_MAX) reply = `${reply.slice(0, REPLY_MAX)}…`;
  const { lines } = trial(state, ops);
  const doable = lines.some((x) => !x.startsWith("×"));
  return { ...ask, aiBy: `gemini:${loadAi().model}`, state: doable ? "proposed" : "done", reply, changes: lines.join("\n"), ops: doable ? JSON.stringify(ops.slice(0, MAX_OPS)) : "", answeredAt: nowMs() };
}

// ---- 1 日の予定を話して組む（planner.py の answer_plan） ----

function planThreadOf(state, ask) {
  const out = [];
  const seen = new Set();
  for (let cur = ask; cur && !seen.has(cur.id) && out.length < 40; cur = state.asks[cur.prevId ?? ""]) {
    seen.add(cur.id);
    out.push(cur);
  }
  return out.reverse();
}
function planDay(state, ask) {
  for (const x of planThreadOf(state, ask).reverse()) if (Number.isInteger(x.day)) return x.day;
  return today();
}
function planPrompt(state, ask) {
  const d = planDay(state, ask);
  const talk = [];
  for (const x of planThreadOf(state, ask).slice(-PLAN_TURNS)) {
    talk.push(`利用者: ${x.text ?? ""}`);
    if (x.id === ask.id) break;
    if (x.reply) talk.push(`あなた: ${x.reply}`);
    const st = x.state === "done" && x.aiFrom ? "（この案は実行されて予定表に入った）" : "（この案はまだ予定表に入っていない）";
    if (x.changes) talk.push(`そのときの案${st}:\n${x.changes}`);
  }
  return `# 組む日\n${ymd(d)}（${wd(d)}）${d === today() ? "・今日" : ""}\n\n# いまの中身\n${aiContext(state)}\n\n# これまでの話\n${talk.join("\n")}\n`;
}

function planTimeline(state, ops, d) {
  const before = new Map(blocksOn(Object.values(state.blocks), d).map((b) => [b.id, b]));
  const { lines, after: copy } = trial(state, ops);
  const after = new Map(blocksOn(Object.values(copy.blocks), d).map((b) => [b.id, b]));
  const rows = [];
  for (const [i, b] of after) {
    const old = before.get(i);
    const mark = !old ? "＋" : old.startMin !== b.startMin || old.endMin !== b.endMin || old.title !== b.title ? "✎" : "・";
    rows.push([b.startMin, `${mark} ${hm(b.startMin)}–${endHm(b.endMin)} ${b.title}` + (b.note ? `（${b.note}）` : "")]);
  }
  for (const [i, b] of before) if (!after.has(i)) rows.push([b.startMin, `− ${hm(b.startMin)}–${endHm(b.endMin)} ${b.title}`]);
  rows.sort((a, b) => a[0] - b[0]);
  return [...rows.map((r) => r[1]), ...lines.filter((x) => ["✎ やること", "＋ やること", "＋ やりたいこと", "＋ 覚える", "− 覚えていた"].some((p) => x.startsWith(p))), ...lines.filter((x) => x.startsWith("×"))];
}

function dropOverlaps(state, ops, d) {
  const gone = new Set(ops.filter((o) => o.op === "delete_block").map((o) => o.id));
  const moved = new Map(ops.filter((o) => o.op === "update_block").map((o) => [o.id, o]));
  const keys = [...gone, ...moved.keys()].filter((k) => typeof k === "string" && k.length >= 6);
  const taken = [];
  for (const b of blocksOn(Object.values(state.blocks), d)) {
    const key = keys.find((k) => b.id.startsWith(k));
    if (key && gone.has(key)) continue;
    const o = key ? moved.get(key) : null;
    let st = b.startMin;
    let en = b.endMin;
    try {
      if (o && "start" in o) st = min(o.start);
      if (o && "end" in o) en = endOf(o.end, st);
    } catch {
      [st, en] = [b.startMin, b.endMin];
    }
    taken.push([st, en, b.title]);
  }
  // 前の日から 0 時をまたいで続いている予定も、この日の 0:00 からふさいでいる
  for (const b of carriedInto(Object.values(state.blocks), d)) if (!b.deleted && !gone.has(keys.find((k) => b.id.startsWith(k)))) taken.push([0, b.endMin - 1440, b.title]);
  const keep = [];
  const out = [];
  for (const o of ops) {
    if (o.op !== "add_block") {
      keep.push(o);
      continue;
    }
    let st, en;
    try {
      st = min(o.start);
      en = endOf(o.end, st);
    } catch {
      keep.push(o);
      continue;
    }
    const hit = taken.find((t) => st < t[1] && t[0] < en);
    if (hit) {
      out.push(`× 重なるので外しました: ${hm(st)}–${endHm(en)}「${o.title ?? ""}」（${hm(hit[0])}–${endHm(hit[1])}「${hit[2]}」と重なる）`);
      continue;
    }
    taken.push([st, en, String(o.title ?? "")]);
    keep.push(o);
  }
  return [keep, out];
}

/** 返すのは書き直す頼みごとの行の並び（前の回の案が「実行」待ちなら、やめたにする） */
export async function answerPlan(state, ask) {
  const prompt = planPrompt(state, ask);
  let reply, ops;
  try {
    [reply, ops] = parseAi(await callGemini(PLAN_RULES, prompt));
    if (!reply && !ops.length) [reply, ops] = parseAi(await callGemini(PLAN_RULES, prompt));
  } catch (e) {
    return [failed(ask, e)];
  }
  if (reply.length > PLAN_REPLY_MAX) reply = `${reply.slice(0, PLAN_REPLY_MAX)}…`;
  ops = ops.filter((o) => o && typeof o === "object" && PLAN_OPS.includes(o.op)).slice(0, MAX_OPS)
    .map((o) => (o.op === "update_task" ? Object.fromEntries(Object.entries(o).filter(([k]) => ["op", "id", "day", "done"].includes(k))) : o));
  const d = planDay(state, ask);
  let dropped;
  [ops, dropped] = dropOverlaps(state, ops, d);
  const lines = [...planTimeline(state, ops, d), ...dropped];
  const doable = lines.some((x) => !x.startsWith("×") && !x.startsWith("・"));
  const rows = [];
  const prev = state.asks[ask.prevId ?? ""];
  if (prev && prev.state === "proposed") rows.push({ ...prev, state: "cancelled", ops: "" });
  rows.push({ ...ask, aiBy: `gemini:${loadAi().model}`, day: d, state: doable ? "proposed" : "done", reply, changes: lines.join("\n"), ops: doable ? JSON.stringify(ops) : "", answeredAt: nowMs() });
  return rows;
}

/** 「実行」された案を当てはめる（planner.py の apply_ask）。put は Actions の書き口。書き直した頼みごとの行を返す */
export function applyAsk(state, put, ask, dev) {
  let ops;
  try {
    ops = JSON.parse(ask.ops || "[]");
    if (!Array.isArray(ops)) throw new Error();
  } catch {
    return { ...ask, state: "failed", reply: "案が読めなかったので、何も変えませんでした。" };
  }
  const stamps = [];
  const lines = tryOps(state, (t, row) => {
    const r = put(t, row);
    stamps.push(r.updatedAt);
    return r;
  }, ops);
  let changes = lines.join("\n");
  if (ask.kind === "plan") changes = [ask.changes ?? "", ...lines.filter((x) => x.startsWith("×"))].join("\n").trim();
  return { ...ask, state: "done", changes, ops: "", aiDev: stamps.length ? dev : null, aiFrom: stamps.length ? Math.min(...stamps) : null, aiTo: stamps.length ? Math.max(...stamps) : null };
}

// ---- AI への決まり（planner.py の AI_RULES・PLAN_RULES と同じ文。変えるときは両方） ----

const MEMORY_RULES = `- {"op":"remember","text":"…"} 利用者が、あとの頼みでも効くこと（「〜はもう終わった」「〜はもうしない」「毎週〜がある」「〜は苦手」など）を言ったら、
   1 文で覚える（いつのことか分かるように日付も入れる。例:「2026-12-18 滝プラザの学割はもう取った」）。「覚えていること」に同じものがあれば出さない。
   終わったと言われたやることが「いまの中身」にあれば、update_task の done も一緒に出す。
- {"op":"forget","id":"…"} 覚えていることが古くなった・違うと言われたら消す。
「覚えていること」は利用者が前に言ったことなので、守って組む・答える。
`;

export const AI_RULES = `あなたは個人用アプリ「Conductor」の編集係です。利用者の頼みごとを読み、下の「いまの中身」をどう変えるかを JSON で 1 つだけ返します。

出力は JSON オブジェクト 1 つだけ。前後に文章やコードブロックの記号を付けない。
{"reply": "…", "ops": [ … ]}

reply の決まり（厳守）:
- 変える内容は書かない。何を変えるかはアプリが一覧で見せ、利用者が「実行」を押してから変わる。編集だけの頼みごとなら reply は "" にする。
- 質問されたときだけ、聞かれたことの答えだけを書く。長くても 3 文。
- 「何をしたらいい？」「どうすれば続く？」のように相談されたときは、具体的な案を 1 つ、1〜2 文で答える。
  その案をそのまま始められる形（やること・予定・通知など）にして ops に入れる。利用者が「実行」を押すと登録される。
- 前置き、あいさつ、励まし、頼まれていない助言、確認の質問、自分の考えの説明は書かない。
- 頼みごとがあいまいで決められないときは、何も変えずに、足りないことを 1 文で聞く。
- できないこと（下の ops に無い種類の編集）を頼まれたら、何も変えずに「それはまだできません」とだけ書く。

ops に書けるもの（これ以外は書かない。頼まれていない変更はしない）:
- {"op":"add_task","title":"…","day":"YYYY-MM-DD" か null（いつか）,"want":"future" か "desire" か "","note":"…",
   "time":"HH:MM" か null,"notify":true/false,"repeat":"" か "daily" か "weekdays" か "weekly" か "monthly","links":["https://…", …]}
   time と notify で、その時刻に端末へ通知が出る。repeat を付けると、完了のたびに次の日付へ進む（習慣にしたいものに使う）。
   links は通知を押したときに開くページ。複数あると、押すたびにその中から 1 つが選ばれる。
   time・repeat・links を付けるときは day を必ず入れる（始める日。ふつうは今日か明日）。
- {"op":"update_task","id":"…", 変えたい項目だけ: "title","day","want","note","done"(true/false),"time","notify","repeat","links"}
- {"op":"delete_task","id":"…"}
- {"op":"add_block","day":"YYYY-MM-DD","start":"HH:MM","end":"HH:MM","title":"…","note":"…","repeat":"" か "daily" か "weekly" か "monthly" か "yearly","rule":"…","until":"YYYY-MM-DD","count":回数}
   repeat は、くり返してと頼まれたときだけ付ける。day から、同じ時刻でずっと続く。曜日は 0 = 日 1 = 月 … 6 = 土。
   "daily": 毎日。rule "/3" = 3 日ごと（day が 1 回目）。
   "weekly": rule なしで day の曜日を毎週。"2,3" = 毎週 火・水、"1,2,3,4,5" = 平日、"2/2" = 隔週 火（day の週が 1 回目）、"2,4/2" = 隔週 火・木。
   "monthly": rule "15" = 毎月 15 日、"何番目:曜日" を "," でつないだもの（何番目は 1〜5 か -1 = 最終）。例: 第 2・第 4 日曜 = "2:0,4:0"、第 3 土曜と第 4 月曜 = "3:6,4:1"。
   "yearly": rule "12-25" = 毎年 12 月 25 日（なしなら day の月日）。
   祝日（日本）の回を休みにするときは rule の終わりに "!h" を付ける（例 "1,2,3,4,5!h"、rule が無ければ "!h" だけ）。
   終わりがあるときは "until"（最後の回の日）か "count"（○回で終わり）。
   曜日ごとに時刻が違うときは、時刻ごとに別の add_block にする。終日の予定は "start":"00:00","end":"24:00"。0 時をまたぐ予定は 1 つの add_block のまま、end を次の日の時刻に 24 を足して書く（23:00 から次の日の 1:00 までなら "start":"23:00","end":"25:00"）。
- {"op":"update_block","id":"…", 変えたい項目だけ: "day","start","end","title","note","done","repeat","rule","until","count"}
   （毎週）（毎月…）の予定は 1 つの予定で、同じ id が回ごとに並ぶ。そのまま変える・消すと全部の回に効く。done は、いちばん近い回だけを済みにする。
   ある回だけを変える・消すときは "scope":"this","date":"その回の日 YYYY-MM-DD" を付ける（「この週だけ無い」「今週だけ 1 時間遅い」など）。
   ある回から先を変える・消すときは "scope":"following","date":"その回の日" を付ける（それより前の回はそのまま残る）。
- {"op":"delete_block","id":"…"}
- {"op":"add_activity","name":"…","firstStep":"…","want":"future" か "desire" か ""}
- {"op":"update_activity","id":"…", 変えたい項目だけ: "name","firstStep","want"}
- {"op":"delete_activity","id":"…"}
- {"op":"add_goal","title":"…","note":"…"} / {"op":"update_goal","id":"…","title","note"} / {"op":"delete_goal","id":"…"}
${MEMORY_RULES}
id は「いまの中身」の [ ] の中の文字をそのまま使う。
want は、勉強・練習・運動・仕事など将来の自分のためなら "future"、ゲーム・動画など楽しみなら "desire"、分からなければ ""。
「cal-」で始まる id の予定は Google カレンダーのもので、done 以外は変えられない。
予定は同じ時間に重ねない。時刻は 24 時間制。
links に書くのは、確かに存在すると分かっている有名なサイトの入口のページだけ（例: 放送局のニュースの入口、公式の YouTube チャンネル）。
個別の記事や動画の URL を作らない。あなたはいまネットを見られないので、今日の記事は選べない。`;

export const PLAN_RULES = `あなたは個人用アプリ「Conductor」で、利用者と話しながら 1 日のタイムスケジュールを組む係です。
下の「いまの中身」と「これまでの話」を読み、組む日の予定の案を JSON で 1 つだけ返します。

出力は JSON オブジェクト 1 つだけ。前後に文章やコードブロックの記号を付けない。
{"reply": "…", "ops": [ … ]}

組み方:
- その日のすでにある予定（授業・TA・会議・Google カレンダーの予定、id が cal- のもの）は動かさない。その間を埋める。
- 起きてから寝るまでを、食事・移動・身支度・休憩も含めて、時刻つきのこまで隙間なく並べる。こまは 15 分刻み。
- 集中する作業は 1〜2 時間ごとに区切り、間に 10〜30 分の休憩を入れる。
- やること（今日の日付・期限が近いもの）と、やりたいこと（のばす・あそぶ）、目指していることから、その日に入れるものを選ぶ。
  入れきれないものは無理に詰めない。
- 組む日が今日なら、いまの時刻より前には足さない。
- 利用者が言ったこと（やりたいこと・都合・好み）は、これまでの話も含めて全部守る。言われていないことは、いまの中身から決める。
- こまの題は短く（「研究」「昼食」「ピアノ」など）。何をするか・なぜそこかは note に 1 文で書いてよい。

ops の決まり:
- 予定を足すのは {"op":"add_block","day":"YYYY-MM-DD","start":"HH:MM","end":"HH:MM","title":"…","note":"…"}。
- この会話で前に「実行」されて予定表に入っているこまを直すときは {"op":"update_block","id":"…", 変える項目だけ} か {"op":"delete_block","id":"…"}。
- （毎週）（毎月…）の予定を、組む日の回だけ変える・消すときは "scope":"this","date":"組む日" を付ける（付けないと全部の回が変わる）。
- まだ「実行」されていない前の案は予定表に入っていない。直してほしいと言われたら、前の案を直した全体を、もう一度 add_block で全部出す。
- 予定は同じ時間に重ねない。時刻は 24 時間制。cal- の予定は変えない。
- やることは、利用者が日を変えたい・済んだと言ったときだけ {"op":"update_task","id":"…","day":"YYYY-MM-DD"} か {"op":"update_task","id":"…","done":true} で変える。
- 利用者が「やることに足して」「いつかやる」「忘れないように」のように、これからすることを言ったものは {"op":"add_task","title":"…","day":"YYYY-MM-DD か null","note":"…"}。
  「やりたいこと」「あそぶ」「のばす」と言ったものは {"op":"add_activity","name":"…","want":"desire（あそぶ）か future（のばす）"}。
  声で入れた文は聞き間違いがあるので、題は文脈から正しい言葉に直す（例:「すとしっくす」→「スト6」）。
- それ以外で、やること・やりたいことを足したり変えたりはしない。
${MEMORY_RULES}- 予定と関係のない質問（「今週のやることを教えて」など）には、reply で答えるだけにして ops は空にしてよい。

reply の決まり:
- 1 回目は「今日はこのような予定でどうですか？」で始め、次に「優先したこと」を番号つきで 3〜5 行（1. 研究 3 時間（月曜の締切のため） のように、理由を括弧で短く）。
  そのあと、組むときに考えたこと（動かせない予定・入れきれなかったもの・疲れへの配慮）を 1〜3 文で。
- 2 回目からは、言われたことをどう直したかを 1〜3 文で。優先が変わったときだけ番号つきの行を出し直す。
- 最後に、直したいところがあれば言ってほしい、と短く添える。
- 改行と番号は使ってよい。見出し・太字・表・絵文字は使わない。こまの一覧は書かない（アプリが表で見せる）。`;
