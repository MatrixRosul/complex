"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { useAssistantStore } from "@/store/assistant";

/**
 * Логіка проактивної бульбашки-нуджа: КОЛИ показати і ЯКИЙ текст.
 *
 * Правила (аудит UX 05.10.2026 — на мобільному бульбашка ~256×90 px з'являлась сама
 * і перекривала «Підтвердити замовлення», підказки міст, ціну на картці товару, «Купити»):
 *   • НІКОЛИ на кошику, оформленні й сторінці замовлення — там людина вже купує,
 *     будь-який попап поверх форми = втрачене замовлення;
 *   • лише ЗА СИГНАЛОМ ЗАЛУЧЕНОСТІ: людина провела на сторінці щонайменше MIN_DWELL_MS
 *     І проскролила більше за SCROLL_TRIGGER_RATIO екрана. Самого таймера більше
 *     недостатньо — бульбашка «з нізвідки» при завантаженні якраз і дратувала;
 *   • НЕ ЧАСТІШЕ ОДНОГО РАЗУ ЗА СЕСІЮ браузера (sessionStorage — переживає навігацію
 *     й F5, але не закриття вкладки);
 *   • НІКОЛИ, якщо чат уже відкривали (`hasOpenedChat`) або бульбашку закрили
 *     хрестиком (`nudgeDismissedAt`) — обидва прапорці persist;
 *   • текст — КОНТЕКСТНИЙ під тип сторінки (товар/категорія/пошук/інше).
 */

const MIN_DWELL_MS = 8_000;
/** Частка висоти екрана, після якої скрол вважаємо «людина читає, а не пробігає повз». */
const SCROLL_TRIGGER_RATIO = 0.6;
const SESSION_KEY = "complex.assistant.nudgeShown";

export type NudgeContext = "product" | "category" | "cart" | "search" | "generic";

/** Розділ сайту з URL. Шлях — `/{locale}/{section}/…`, локаль відкидаємо. */
function sectionFromPath(pathname: string): string {
  return pathname.split("/").filter(Boolean)[1] ?? "";
}

/** Тип сторінки з URL — для вибору тексту бульбашки. */
export function nudgeContextFromPath(pathname: string): NudgeContext {
  switch (sectionFromPath(pathname)) {
    case "p":
      return "product";
    case "c":
    case "catalog":
      return "category";
    case "cart":
      return "cart";
    case "search":
      return "search";
    default:
      return "generic";
  }
}

/** Воронка покупки: тут не показуємо НІ бульбашку, НІ (на оформленні/замовленні) кнопку. */
const CHECKOUT_SECTIONS = new Set(["checkout", "order"]);

/** Кошик, оформлення, сторінка замовлення — бульбашці там не місце. */
export function isPurchaseFlowPath(pathname: string): boolean {
  const section = sectionFromPath(pathname);
  return section === "cart" || CHECKOUT_SECTIONS.has(section);
}

/** Оформлення й сторінка замовлення — плаваючу кнопку теж ховаємо повністю. */
export function isCheckoutPath(pathname: string): boolean {
  return CHECKOUT_SECTIONS.has(sectionFromPath(pathname));
}

function shownThisSession(): boolean {
  try {
    return window.sessionStorage.getItem(SESSION_KEY) === "1";
  } catch {
    // sessionStorage недоступний — не ризикуємо показати бульбашку на кожній сторінці.
    return true;
  }
}

function markShownThisSession(): void {
  try {
    window.sessionStorage.setItem(SESSION_KEY, "1");
  } catch {
    // див. shownThisSession
  }
}

/**
 * Ставить тригер (дволанковий: час на сторінці + скрол) і показує бульбашку.
 * Викликається один раз із FoxWidget (після гідратації).
 */
export function useNudgeTrigger(enabled: boolean): void {
  const pathname = usePathname();
  const isOpen = useAssistantStore((s) => s.isOpen);
  const hasOpenedChat = useAssistantStore((s) => s.hasOpenedChat);
  const nudgeVisible = useAssistantStore((s) => s.nudgeVisible);
  const nudgeDismissedAt = useAssistantStore((s) => s.nudgeDismissedAt);
  const showNudge = useAssistantStore((s) => s.showNudge);
  const hideNudge = useAssistantStore((s) => s.hideNudge);

  const blockedHere = isPurchaseFlowPath(pathname);

  // Бульбашка вже висить, а людина перейшла в кошик/оформлення — прибираємо мовчки
  // (не dismiss: «ні» вона не казала, але й повторно в цій сесії не покажемо).
  useEffect(() => {
    if (blockedHere && nudgeVisible) hideNudge();
  }, [blockedHere, nudgeVisible, hideNudge]);

  useEffect(() => {
    if (!enabled || blockedHere) return;
    const canArm =
      !isOpen &&
      !hasOpenedChat &&
      !nudgeVisible &&
      nudgeDismissedAt === null &&
      !shownThisSession();
    if (!canArm) return;

    let dwelled = false;
    let scrolled = false;
    let done = false;
    const fire = () => {
      if (done || !dwelled || !scrolled) return;
      done = true;
      markShownThisSession();
      showNudge();
    };

    const timer = window.setTimeout(() => {
      dwelled = true;
      fire();
    }, MIN_DWELL_MS);
    const onScroll = () => {
      if (window.scrollY > window.innerHeight * SCROLL_TRIGGER_RATIO) {
        scrolled = true;
        fire();
      }
    };
    window.addEventListener("scroll", onScroll, { passive: true });

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("scroll", onScroll);
    };
  }, [enabled, blockedHere, pathname, isOpen, hasOpenedChat, nudgeVisible, nudgeDismissedAt, showNudge]);
}

/** Контекст поточної сторінки — для вибору тексту бульбашки. */
export function useNudgeContext(): NudgeContext {
  return nudgeContextFromPath(usePathname());
}
