"use client";

import { useEffect } from "react";

/**
 * Резерв місця під плаваючою кнопкою помічника (FAB) — для липких нижніх панелей.
 *
 * Механізм — CSS-змінна `--fab-offset` на <html>. Кнопка й бульбашка помічника стоять
 * на `bottom: calc(1rem + var(--fab-offset, 0px))`, тобто піднімаються рівно на стільки,
 * скільки займає панель. Змінна діє на всіх ширинах (на sm+ — від базового відступу 1.5rem):
 * липка панель «ціна + Купити» на картці товару видна до 1024px, тобто й на планшеті.
 *
 * Використання (наприклад, липка панель «ціна + Купити» на мобільній картці товару):
 *
 *   useFabOffset(barVisible ? 64 : 0); // 64 — висота панелі в px
 *
 * На розмонтуванні змінна знімається, тож на інших сторінках кнопка повертається вниз.
 * Без React можна й руками: `document.documentElement.style.setProperty("--fab-offset", "64px")`.
 */
export const FAB_OFFSET_VAR = "--fab-offset";

export function useFabOffset(px: number): void {
  useEffect(() => {
    const root = document.documentElement;
    if (px > 0) root.style.setProperty(FAB_OFFSET_VAR, `${px}px`);
    else root.style.removeProperty(FAB_OFFSET_VAR);
    return () => {
      root.style.removeProperty(FAB_OFFSET_VAR);
    };
  }, [px]);
}
