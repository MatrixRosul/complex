"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { Mascot } from "@/components/assistant/mascot";
import { ChatPanel } from "@/components/assistant/chat-panel";
import { FoxNudge } from "@/components/assistant/fox-nudge";
import {
  isCheckoutPath,
  isPurchaseFlowPath,
  useNudgeTrigger,
} from "@/components/assistant/use-nudge";
import { useAssistantStore } from "@/store/assistant";
import { useHydrated } from "@/hooks/use-hydrated";
import { useT } from "@/i18n/provider";
import { cn } from "@/lib/utils";

type FoxVisualState = "idle" | "hover" | "thinking" | "talking";

/**
 * Плаваюча кнопка з маскотом (fixed bottom-right) + чат-панель.
 *
 * ⚠️ z-index (PLAN §3). Кнопка — `z-40`, свідомо НИЖЧЕ за Dialog/Sheet (`z-50`):
 * якщо користувач відкрив кошик чи фільтри, той шар важливіший за виклик асистента,
 * і лисичка мусить під ним ховатись, а не пробиватись зверху. Панель чату — `z-50`,
 * той самий поверх, що й діалоги, але вона НЕ Dialog і не блокує сторінку (немає
 * backdrop) — двом речам на z-50 нема з чим конфліктувати, бо панель ніколи не
 * накладається на модалку: поки модалка відкрита, кнопка виклику чату вже схована.
 * Нових z-поверхів не заводимо — найвищий у проєкті лишається 50.
 *
 * ⚠️ useHydrated(). І `messages`, і `sessionToken` — persist-стан (store/assistant.ts).
 * Поки localStorage не прочитаний, віджет узагалі не рендериться: `isOpen` на сервері
 * й до гідратації завжди `false` (він поза partialize), тож технічно hydration
 * mismatch тут малоймовірний, але це єдине місце, де монтується ChatPanel — і саме
 * вона читає persisted-історію, тож гейт ставимо тут, а не розкидаємо по дітях.
 *
 * ⚠️ ДЕ КНОПКИ НЕМАЄ (аудит UX 05.10.2026). На оформленні й сторінці замовлення —
 * взагалі (перекривала «Підтвердити замовлення»), у кошику — на мобільному (там підсумок
 * із «Оформити» внизу екрана; на десктопі він липне вгорі справа, кнопці не заважає).
 * Відкриту панель чату НЕ закриваємо: якщо людина перейшла туди з чату, розмова лишається.
 *
 * ⚠️ НЕ ПЕРЕКРИВАТИ CTA. На мобільному кнопка ховається, поки людина гортає вниз, і
 * повертається на скрол угору — так вона не сидить на «В 1 клік»/«Купити» в момент, коли
 * людина до них догортала. Липкі нижні панелі резервують місце через `--fab-offset`
 * (див. fab-offset.ts) — кнопка й бульбашка піднімаються над ними.
 *
 * ⚠️ ЛІНИВЕ ЗАВАНТАЖЕННЯ. Маскот — спрайт cat.webp (~62 KB). Кнопка монтується лише
 * після `load` + idle, щоб картинка не змагалась за мережу з LCP-зображенням сторінки.
 */
export function FoxWidget() {
  const hydrated = useHydrated();
  const ready = useIdleAfterLoad();
  const t = useT();
  const pathname = usePathname();
  const [hovered, setHovered] = useState(false);
  const scrolledAway = useHiddenOnScrollDown();

  const isOpen = useAssistantStore((s) => s.isOpen);
  const isStreaming = useAssistantStore((s) => s.isStreaming);
  const streamPhase = useAssistantStore((s) => s.streamPhase);
  const toggle = useAssistantStore((s) => s.toggle);
  const close = useAssistantStore((s) => s.close);
  const nudgeVisible = useAssistantStore((s) => s.nudgeVisible);
  const hasOpenedChat = useAssistantStore((s) => s.hasOpenedChat);
  const nudgeDismissedAt = useAssistantStore((s) => s.nudgeDismissedAt);

  // Тригер бульбашки (скрол/затримка) — хук завжди викликається; усередині сам вирішує,
  // чи ставити слухачі. Гейтимо параметром, а не умовним викликом (правила хуків).
  useNudgeTrigger(hydrated && ready);

  if (!hydrated) return null;

  const hideFab = !ready || isCheckoutPath(pathname);
  const hideFabOnMobile = isPurchaseFlowPath(pathname);
  // Ховаємо на скролі вниз лише «порожню» кнопку: з бульбашкою чи відкритим чатом — ні.
  const slideAway = scrolledAway && !isOpen && !nudgeVisible;

  const foxState: FoxVisualState = isStreaming
    ? streamPhase === "talking"
      ? "talking"
      : "thinking"
    : hovered
      ? "hover"
      : "idle";

  // Тиха крапка на кнопці ПІСЛЯ того, як бульбашку закрили, але чат так і не відкрили:
  // лишається натяк «тут щось є», без повторного нудіння. Зникає назавжди по відкритті чату.
  const showDot = !isOpen && !hasOpenedChat && nudgeDismissedAt !== null && !nudgeVisible;

  return (
    <>
      {/* Одноразовий «махнути» кнопкою в момент появи бульбашки — зв'язує бульбашку з маскотом. */}
      <style>{WIGGLE_KEYFRAMES}</style>
      {hideFab ? null : (
        <button
          type="button"
          onClick={toggle}
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
          onFocus={() => setHovered(true)}
          onBlur={() => setHovered(false)}
          aria-label={t(isOpen ? "assistant.widget.closeLabel" : "assistant.widget.openLabel")}
          aria-expanded={isOpen}
          className={cn(
            // 56×72 — тач-таргет із запасом над мінімальними 44px (PLAN §3).
            //
            // ⚠️ ПОРТРЕТНА, і rounded-2xl замість rounded-full. Кругла кнопка 56×56
            // була під лисичку: її SVG вписувався в коло. Кіт сидить — його пропорція
            // 160:264, і в квадрат він влазить лише обрізаний по шию. Спершу тут і
            // стояв портрет-голова, але кіт має бути ВЕСЬ: хвіст — головний рух усієї
            // анімації, без нього лишається майже нерухома морда. Тому оправу
            // витягнули під пропорцію маскота, а не маскота під оправу.
            //
            // bottom на мобільному = 1rem + --fab-offset (резерв під липку панель, fab-offset.ts).
            "fixed right-4 bottom-[calc(1rem+var(--fab-offset,0px))] z-40 flex h-18 w-14 items-center justify-center rounded-2xl",
            "bg-card shadow-lg ring-1 ring-border transition-[translate,bottom] duration-200",
            "hover:-translate-y-0.5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none",
            "motion-reduce:transition-none motion-reduce:hover:translate-y-0",
            "sm:right-6 sm:bottom-[calc(1.5rem+var(--fab-offset,0px))]",
            nudgeVisible && "cx-fox-wiggle",
            hideFabOnMobile && "max-sm:hidden",
            // За правий край, а не просто opacity: невидима кнопка ловила б тапи.
            slideAway && "max-sm:translate-x-[calc(100%+1rem)]",
          )}
        >
          {/* Висота 64px → ширина 39px за aspect-ratio самого маскота; у плашці
              56×72 це дає ~4px полів згори/знизу і ~8px з боків. */}
          <Mascot state={foxState} className="h-16 w-auto" />
          {showDot ? (
            <span
              aria-hidden="true"
              className="absolute top-0.5 right-0.5 size-3 rounded-full bg-primary ring-2 ring-card"
            />
          ) : null}
        </button>
        )}

      <FoxNudge />

      {isOpen ? <ChatPanel onClose={close} /> : null}
    </>
  );
}

/**
 * true після `load` + простою головного потоку (requestIdleCallback, з таймаутом).
 * Раніше кнопка — а з нею й спрайт маскота — монтувалась одразу після гідратації і
 * качалась паралельно з hero/фото товару.
 */
function useIdleAfterLoad(): boolean {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let idleId: number | null = null;
    let timerId: number | null = null;

    const schedule = () => {
      if (typeof window.requestIdleCallback === "function") {
        idleId = window.requestIdleCallback(() => setReady(true), { timeout: 3000 });
      } else {
        timerId = window.setTimeout(() => setReady(true), 1500);
      }
    };

    if (document.readyState === "complete") schedule();
    else window.addEventListener("load", schedule, { once: true });

    return () => {
      window.removeEventListener("load", schedule);
      if (idleId !== null) window.cancelIdleCallback(idleId);
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, []);

  return ready;
}

/** Поріг, щоб дрібне тремтіння пальця не смикало кнопку туди-сюди. */
const SCROLL_DELTA_PX = 12;
/** Біля самого верху кнопка видима завжди. */
const SCROLL_TOP_ZONE_PX = 120;

/** true, поки людина гортає ВНИЗ; false — на скролі вгору чи біля верху сторінки. */
function useHiddenOnScrollDown(): boolean {
  const [hidden, setHidden] = useState(false);
  const lastY = useRef(0);

  useEffect(() => {
    lastY.current = window.scrollY;
    const onScroll = () => {
      const y = window.scrollY;
      const delta = y - lastY.current;
      if (y < SCROLL_TOP_ZONE_PX) {
        setHidden(false);
        lastY.current = y;
      } else if (Math.abs(delta) >= SCROLL_DELTA_PX) {
        setHidden(delta > 0);
        lastY.current = y;
      }
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  return hidden;
}

// Один короткий «махок» при появі бульбашки. Не цикл (це дратувало б і ламало б дисципліну
// акценту). У reduced-motion — нічого.
const WIGGLE_KEYFRAMES = `
  @keyframes cx-fox-wiggle {
    0%, 100% { transform: rotate(0deg); }
    25%      { transform: rotate(-9deg); }
    60%      { transform: rotate(7deg); }
    80%      { transform: rotate(-3deg); }
  }
  .cx-fox-wiggle { animation: cx-fox-wiggle 0.6s ease-in-out 1; }
  @media (prefers-reduced-motion: reduce) {
    .cx-fox-wiggle { animation: none; }
  }
`;
