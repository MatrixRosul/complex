"use client";

import Image from "next/image";
import Link from "next/link";
import { Heart, ImageOff, Scale } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { discountPercent } from "@/lib/format";
import { useLocale, useT } from "@/i18n/provider";
import { localePath } from "@/i18n/config";
import { useCartStore } from "@/store/cart";
import { useCompareStore, COMPARE_LIMIT } from "@/store/compare";
import { useWishlistStore } from "@/store/wishlist";
import { useHydrated } from "@/hooks/use-hydrated";
import type { ProductListItem } from "@/lib/api/types";

import { AvailabilityBadge } from "./availability-badge";
import { Price } from "./price";
import {
  ConditionBadge,
  DiscountBadge,
  InstallmentBadge,
  SwatchDots,
} from "./product-badges";

/**
 * Назва → [тип товару, бренд+модель], якщо бренд стоїть усередині назви.
 *
 * ⚠️ НАВІЩО. Назви з прайсу мають вигляд «Варильна поверхня індукційна Whirlpool WF S9365 BF/IXL»:
 * спільний префікс з'їдав обидва рядки обрізки, і в усіх 24 картках категорії читалось те саме
 * «Варильна поверхня індукційна…» — бренду й моделі, тобто єдиного, що їх розрізняє, не було видно.
 * Тому префікс іде окремим дрібним рядком, а бренд+модель — основним, і обрізається вже він.
 *
 * Бренд на самому початку назви або відсутній у ній → null, картка покаже назву цілою.
 */
function splitTitle(name: string, brand: string | undefined): [string, string] | null {
  if (!brand) return null;
  const at = name.toLocaleLowerCase().indexOf(brand.toLocaleLowerCase());
  if (at <= 0) return null;
  const prefix = name.slice(0, at).trim();
  const model = name.slice(at).trim();
  return prefix && model ? [prefix, model] : null;
}

/**
 * Картка товару (DESIGN_SYSTEM §4.1).
 *
 * Структура рівно як у специфікації:
 *   бейджі (л.вгорі) · ♡ ⚖ (пр.вгорі) · фото 1:1 · свотчі · статус · назва · ціна ·
 *   бейдж «частинами» · кнопка «Купити»
 *
 * ⚠️ Уся картка — посилання. Кнопка «Купити» та іконки ♡/⚖ — ВКЛАДЕНІ кнопки:
 * їм потрібен preventDefault + stopPropagation, інакше клік по «Купити» ще й
 * навігує на товар, і людина втрачає сітку.
 *
 * ⚠️ Висота ціни зарезервована завжди (навіть без старої ціни) — інакше картки
 * зі знижкою і без неї мають різну висоту, і сітка «стрибає».
 */
export function ProductCard({
  product,
  priority = false,
  className,
}: {
  product: ProductListItem;
  /** true для перших карток у сітці — LCP-фото. */
  priority?: boolean;
  className?: string;
}) {
  const t = useT();
  const locale = useLocale();
  const hydrated = useHydrated();

  const addAndOpenCart = useCartStore((s) => s.addAndOpen);
  const openCart = useCartStore((s) => s.setOpen);
  const inCart = useCartStore((s) => s.lines.some((l) => l.id === product.id));

  const toggleWish = useWishlistStore((s) => s.toggle);
  const isWished = useWishlistStore((s) => s.ids.includes(product.id));

  const toggleCompare = useCompareStore((s) => s.toggle);
  const compareIds = useCompareStore((s) => s.ids);
  const isComparing = compareIds.includes(product.id);

  // null, якщо old_price порожня або не більша за price → бейдж не з'явиться.
  const discount = discountPercent(product.price, product.old_price);
  const isOut = product.availability === "out_of_stock";
  const href = localePath(locale, `/p/${product.id}/${product.slug}`);
  const title = splitTitle(product.name, product.brand?.name);

  const stop = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div
      className={cn(
        // `@container` — щоб верстка всередині реагувала на ширину САМОЇ КАРТКИ.
        // ⚠️ Без цього ламалось так: брейкпоінт `sm:` міряє ЕКРАН, а не картку. На
        // широкому моніторі сітка дає 5–6 колонок по ~230 px, але `sm:` уже спрацював —
        // ціна й кнопка ставали в рядок, довга кнопка («Повідомити про наявність»)
        // виштовхувала ціну ЗА МЕЖІ картки. Тепер вирішує ширина картки (див. нижче).
        "group @container relative flex flex-col rounded-lg border border-border bg-card p-3",
        // Без тіні у спокої. Підняття на hover — фото НЕ зумиться:
        // у побутовій техніці зум фото не додає інформації.
        "transition-all duration-150 ease-out hover:-translate-y-0.5 hover:border-transparent hover:shadow-lg",
        "focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2",
        className,
      )}
    >
      <Link href={href} className="flex flex-1 flex-col outline-none">
        <span className="sr-only">{product.name}</span>

        {/* ── Фото 1:1 ─────────────────────────────────────────────── */}
        <div className="relative aspect-square w-full">
          {product.main_image_url ? (
            <Image
              src={product.main_image_url}
              alt={product.name}
              fill
              sizes="(max-width: 640px) 45vw, (max-width: 1024px) 30vw, 20vw"
              className={cn(
                "object-contain p-3",
                isOut && "opacity-60 grayscale",
              )}
              priority={priority}
            />
          ) : (
            // Порожній стан — заглушка, ніколи не битий <img>.
            <div className="flex size-full items-center justify-center rounded-md bg-muted">
              <ImageOff aria-hidden className="size-8 text-muted-foreground" />
            </div>
          )}
        </div>

        {/* Свотчі кольорів — видно варіанти, не заходячи в товар. */}
        <SwatchDots swatches={product.swatches} className="mt-1 min-h-4" />

        {/* ── Статус ────────────────────────────────────────────────── */}
        <AvailabilityBadge
          availability={product.availability}
          leadDays={product.order_lead_days}
          className="mt-2"
        />

        {/* ── Назва: тип дрібно + бренд/модель основним рядком (див. splitTitle) ──
            Висота зарезервована під 3 рядки (min-h-15 = 3 × 1.25rem) в обох варіантах,
            тож ціни в рядку сітки стоять на одній лінії незалежно від довжини назви. */}
        <h3 className="mt-1 min-h-15 text-sm text-foreground">
          {title ? (
            <>
              <span className="block truncate text-xs text-muted-foreground">{title[0]}</span>
              <span className="mt-0.5 line-clamp-2 font-semibold">{title[1]}</span>
            </>
          ) : (
            <span className="line-clamp-3 font-medium">{product.name}</span>
          )}
        </h3>
      </Link>

      {/* ── Оплата частинами ─────────────────────────────────────────────
          ⚠️ РАНІШЕ ТУТ ЗАВЖДИ ВИСІВ ПОРОЖНІЙ БЛОК `min-h-7` — «щоб сітка не стрибала».
          Ціна цього: 36 px мертвого простору в КОЖНІЙ картці (виміряно — 48 px діри між
          назвою і кнопкою), хоча оплату частинами має 0 товарів із 315. Замовник це й
          побачив як «якась велика відстань між купити і назвою».

          Картки лишаються однакового розміру й без резервування: у CSS-сітці рядок
          розтягується до найвищої картки, а `flex-1` на <Link> вище з'їдає різницю —
          тож ціна з кнопкою в усіх картках рядка стоять рівно на одній лінії. Тобто
          заглушка була не потрібна навіть тоді, коли банер частинами з'явиться. */}
      {/* ⚠️ Той самий рядок, що й оплата частинами, і з тієї ж причини: обидва бейджі —
          «умови покупки», обидва трапляються рідко, і кожен окремий блок коштував би
          вертикального простору в КОЖНІЙ картці. `flex-wrap` — щоб у вузькій колонці
          вони спали один під одного, а не виштовхнули один одного за рамку. */}
      {/* ⚠️ Бейдж «Доступний для самовивозу» з картки ПРИБРАНО (аудит 05.10.2026): він
          однаковий майже в усіх товарів, тож нічого не розрізняв, був важчим за статус
          наявності й на 768 px переносився на два рядки. Картка товару (PDP) його показує. */}
      {product.installment_available && product.installment_max_payments ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          <InstallmentBadge payments={product.installment_max_payments} />
        </div>
      ) : null}

      {/* ── Ціна + кнопка одним рядком (почерк jabko.ua) ──────────────────
          Ціна і дія стоять поруч, а не одне під одним: погляд не мусить стрибати
          через усю картку, щоб зіставити «скільки це коштує» і «як це купити».

          ⚠️ В РЯДОК — ЗА ШИРИНОЮ КАРТКИ (`@[13rem]`), А НЕ ЕКРАНА. Раніше стояло `sm:`,
          тобто брейкпоінт екрана: на широкому моніторі сітка дає 5–6 вузьких колонок,
          `sm:` уже спрацював — і в картці ~230 px довга кнопка «Повідомити про наявність»
          виштовхувала ціну ЗА МЕЖІ картки (замовник це й побачив). Тепер поки картка
          вузька — стовпчик, від 13rem — рядок, незалежно від розміру вікна.

          ⚠️ `flex-wrap` теж не косметика. Кнопка Button має власний `shrink-0`, тож
          стиснути її не можна: з довгим підписом («Повідомити про наявність» — 204 px
          у картці 254 px) ціну виштовхувало ЗА рамку. З переносом вона просто спадає
          на рядок нижче — усередині картки.

          Немає в наявності → secondary + «Повідомити про наявність», але ціна
          лишається на місці: людина має бачити, скільки це коштує. */}
      <div className="mt-2 flex flex-col items-stretch gap-2 @[13rem]:flex-row @[13rem]:flex-wrap @[13rem]:items-center @[13rem]:justify-between">
        <Price
          price={product.price}
          oldPrice={product.old_price}
          locale={locale}
          size="lg"
          className="order-1 @[13rem]:order-2 @[13rem]:text-right"
        />

        <Button
          variant={isOut ? "secondary" : "default"}
          size="lg"
          // h-10 (40 px) замість 36 — кнопка головної дії; на тач-екранах 44 px (WCAG 2.5.5).
          className="order-2 h-10 w-full pointer-coarse:h-11 @[13rem]:order-1 @[13rem]:w-auto"
          /**
           * ⚠️ Клік відкриває панель кошика, а не показує тост.
           *
           * Тост підтверджував додавання, але лишав людину в сітці: щоб оформити, треба
           * було знайти 🛒 в шапці й перейти на /cart. Замовник (Артур) на це й вказав —
           * у побутовій техніці кошик з 5 позицій майже не збирають, типовий чек — одна
           * машинка. Тому дія за замовчуванням — показати кошик, а не натякнути на нього.
           *
           * Товар уже в кошику → просто відкриваємо панель: другий клік по «У кошику»
           * мовчки додавав ще одну одиницю, і люди про це дізнавались уже на чекауті.
           */
          onClick={(e) => {
            stop(e);
            if (isOut) {
              toast(t("product.notifyWhenAvailable"), { description: product.name });
              return;
            }
            if (inCart) {
              openCart(true);
              return;
            }
            addAndOpenCart(product.id);
          }}
        >
          {isOut
            ? t("product.notifyWhenAvailable")
            : hydrated && inCart
              ? t("product.inCart")
              : t("product.buy")}
        </Button>
      </div>

      {/* ── Бейджі, лівий верхній кут (стек, max 2) ───────────────── */}
      <div className="pointer-events-none absolute left-3 top-3 flex flex-col items-start gap-1">
        <DiscountBadge percent={discount} locale={locale} />
        <ConditionBadge condition={product.condition} />
      </div>

      {/* ── ♡ / ⚖, правий верхній кут ──────────────────────────────────
          Ховаються лише там, де hover СПРАВДІ існує (`@media (hover: hover)`), а не за
          шириною екрана: раніше стояло `md:opacity-0`, і на iPad (768/1024) іконки були
          невидимі назавжди — навести на них пальцем неможливо.

          На тач-екранах (`pointer-coarse`) кнопка 36 px + невидимий `after` по 4 px з кожного
          боку = зона дотику 44 px; `gap-2` (8 px) — щоб зони двох кнопок не перекривались. */}
      <div className="absolute right-3 top-3 flex flex-col gap-1 opacity-100 transition-opacity pointer-coarse:gap-2 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-focus-within:opacity-100">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={isWished ? t("product.removeFromWishlist") : t("product.addToWishlist")}
          aria-pressed={hydrated ? isWished : undefined}
          className="relative bg-card/80 backdrop-blur-sm pointer-coarse:size-9 pointer-coarse:after:absolute pointer-coarse:after:-inset-1"
          onClick={(e) => {
            stop(e);
            toggleWish(product.id);
            // ⚠️ Той самий фідбек, що в «Купити» і ⚖. Без тосту ♡ був ЄДИНОЮ кнопкою в
            // картці, яка на дотик не підтверджувала нічого: на телефоні ховера немає,
            // а зміну заливки серця 16px людина просто не помічає.
            if (!isWished) {
              toast.success(t("wishlist.added"), { description: product.name });
            }
          }}
        >
          <Heart
            className={cn("size-4", hydrated && isWished && "fill-primary text-primary")}
          />
        </Button>

        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={isComparing ? t("product.removeFromCompare") : t("product.addToCompare")}
          aria-pressed={hydrated ? isComparing : undefined}
          className="relative bg-card/80 backdrop-blur-sm pointer-coarse:size-9 pointer-coarse:after:absolute pointer-coarse:after:-inset-1"
          onClick={(e) => {
            stop(e);
            if (!isComparing && compareIds.length >= COMPARE_LIMIT) {
              toast.error(t("compare.limitReached"));
              return;
            }
            toggleCompare(product.id);
            // ⚠️ Єдиною ознакою успіху була зміна кольору іконки 16px. На телефоні (де
            // ховера немає, а лічильник у хедері був СХОВАНИЙ) людина тицяла ⚖ на кількох
            // товарах і не розуміла, чи спрацювало. «Купити» тост показує — тут теж мусить.
            if (!isComparing) {
              toast.success(t("compare.added"), { description: product.name });
            }
          }}
        >
          <Scale className={cn("size-4", hydrated && isComparing && "text-primary")} />
        </Button>
      </div>
    </div>
  );
}

/** Скелет — ті самі розміри блоків, щоб при завантаженні нічого не смикалось. */
export function ProductCardSkeleton() {
  return (
    <div className="flex flex-col rounded-lg border border-border bg-card p-3">
      <div className="aspect-square w-full animate-pulse rounded-md bg-muted" />
      <div className="mt-3 h-4 w-24 animate-pulse rounded bg-muted" />
      <div className="mt-2 h-15 w-full animate-pulse rounded bg-muted" />
      <div className="mt-2 h-5 w-16 animate-pulse rounded bg-muted" />
      <div className="mt-1 h-6 w-24 animate-pulse rounded bg-muted" />
      <div className="mt-2 h-10 w-full animate-pulse rounded bg-muted" />
    </div>
  );
}
