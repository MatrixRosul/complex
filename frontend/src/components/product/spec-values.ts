import { groupSpecs } from "@/lib/format";
import type { SpecRow } from "@/lib/api/types";

/**
 * Чи несе рядок характеристик РЕАЛЬНЕ значення.
 *
 * ⚠️ ЗВІДКИ «Немає даних». Це не фронт і не переклад — це ЛІТЕРАЛ, який бекенд кладе в
 * `value` (backend/aispecs/services.py::NO_DATA), щоб сітка характеристик категорії була
 * однаковою в усіх товарів. Для таблиці порівняння така «повна сітка» корисна, а на
 * картці товару це шум: аудит 05.10.2026 нарахував 23% рядків-заглушок, ще й з одиницею
 * («Немає даних °C» — бо formatSpecValue чесно клеїть `u` до `v`).
 *
 * Український рядок «Немає даних» приходить і в RU-видачі (заглушка не перекладається),
 * тому перевіряємо обидва варіанти + типові прочерки.
 *
 * Окремий модуль без "use client" — бо цю ж перевірку робить серверний page.tsx, щоб не
 * показати пункт навігації на секцію, якої не буде.
 */
const PLACEHOLDERS = new Set(["немає даних", "нет данных", "—", "-", "–", "n/a"]);

export function hasSpecValue(row: Pick<SpecRow, "v">): boolean {
  const v = (row.v ?? "").trim().toLowerCase();
  return v.length > 0 && !PLACEHOLDERS.has(v);
}

/** Групи характеристик БЕЗ рядків-заглушок; група, де нічого не лишилось, зникає. */
export function groupFilledSpecs(specs: SpecRow[]) {
  return groupSpecs(specs.filter(hasSpecValue));
}
