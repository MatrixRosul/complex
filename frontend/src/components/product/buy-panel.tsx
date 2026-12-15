"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Check, Heart, Phone, Scale, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { useFabOffset } from "@/components/assistant/fab-offset";
import { Button } from "@/components/ui/button";
import { OneClickDialog } from "./one-click-dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useLocale, useT } from "@/i18n/provider";
import { discountAmount, formatPrice } from "@/lib/format";
import { useCartStore } from "@/store/cart";
import { useCompareStore, COMPARE_LIMIT } from "@/store/compare";
import { useWishlistStore } from "@/store/wishlist";
import { useHydrated } from "@/hooks/use-hydrated";
import type { ProductDetail } from "@/lib/api/types";

import { Price } from "./price";
import { DiscountBadge } from "./product-badges";

/**
 * Брейкпоінт, нижче якого живе липка панель «ціна + Купити». Той самий, що `lg:` у
 * Tailwind: на lg ціна й кнопка стоять у правій колонці й так видні поруч із фото.
 */
const STICKY_BAR_QUERY = "(max-width: 1023.98px)";

function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const mq = window.matchMedia(query);
      mq.addEventListener("change", onChange);
      return () => mq.removeEventListener("change", onChange);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

/**
 * Права колонка картки товару: ціна, бейджі, кнопки дії, факти про покупку.
 *
 * ⚠️ ІЄРАРХІЯ КНОПОК (аудит 05.10.2026). Було: «Купити» h-9/14 px поруч із ціною 36 px/700,
 * а «Купити в 1 клік» — заливка майже-чорним #111113, тобто ДРУГОРЯДНА дія виглядала
 * важчою за головну. Тепер «Купити» — 48 px, 16/600, на всю ширину плитки; дзвінок —
 * outline під нею. Це свідомо скасовує давнє «дві менші кнопки в один ряд» (Сайт §3):
 * у пів ширини головна дія не читалась головною.
 *
 * ⚠️ «У КОШИКУ» НЕ МОЖЕ ВИГЛЯДАТИ ЯК «КУПИТИ». Та сама синя заливка з іншим підписом
 * читалась як «натисни, щоб купити ще раз». Тому outline + галочка + «Перейти в кошик» —
 * і дія справді відкриває кошик, а не додає другу штуку.
 *
 * «Купити в кредит» не робимо: оплата частинами — це прапорець товару (installment_*),
 * і показується лише там, де він увімкнений.
 */
export function BuyPanel({ product }: { product: ProductDetail }) {
  const t = useT();
  const locale = useLocale();
  const hydrated = useHydrated();

  const addAndOpenCart = useCartStore((s) => s.addAndOpen);
  const openCart = useCartStore((s) => s.setOpen);
  const removeFromCart = useCartStore((s) => s.remove);
  const inCartRaw = useCartStore((s) => s.lines.some((l) => l.id === product.id));
  // До гідратації кошика (localStorage) показуємо «Купити» — як і сервер.
  const inCart = hydrated && inCartRaw;

  const toggleWish = useWishlistStore((s) => s.toggle);
  const isWished = useWishlistStore((s) => s.ids.includes(product.id));

  const toggleCompare = useCompareStore((s) => s.toggle);
  const compareIds = useCompareStore((s) => s.ids);
  const isComparing = compareIds.includes(product.id);

  const [oneClickOpen, setOneClickOpen] = useState(false);

  const discount = discountAmount(product.price, product.old_price);
  const isOut = product.availability === "out_of_stock";

  const perPayment =
    product.installment_max_payments && product.installment_max_payments > 0
      ? Number(product.price) / product.installment_max_payments
      : null;

  const onPrimary = () => {
    if (isOut) {
      toast(t("product.notifyWhenAvailable"), { description: product.name });
      return;
    }
    if (inCart) {
      openCart(true);
      return;
    }
    addAndOpenCart(product.id);
  };

  const primaryLabel = isOut
    ? t("product.notifyWhenAvailable")
    : inCart
      ? t("product.goToCart")
      : t("product.buy");

  /** Одна й та сама головна кнопка — у плитці і в липкій панелі. */
  const primaryButton = (className?: string) => (
    <Button
      size="2xl"
      variant={isOut ? "secondary" : inCart ? "outline" : "default"}
      className={cn("h-12 w-full text-base font-semibold", className)}
      onClick={onPrimary}
    >
      {inCart && !isOut && <Check aria-hidden className="size-5 text-primary" />}
      {primaryLabel}
    </Button>
  );

  /**
   * Способи оплати — РІВНО ті, що пропонує чекаут (components/checkout/checkout-form.tsx,
   * PAYMENT_METHODS), підписи звідти ж. Два винятки, обидва в бік чесності:
   *   installment — лише коли прапорець товару увімкнений (у чекауті вона так само
   *                 вимкнена, якщо хоч одна позиція її не дозволяє);
   *   online      — не обіцяємо: за словами замовника онлайн-оплата ще в планах.
   *                 Коли запрацює — дописати сюди "online".
   */
  const paymentMethods = [
    t("checkout.paymentMethod.cod"),
    t("checkout.paymentMethod.prepay"),
    ...(product.installment_available ? [t("checkout.paymentMethod.installment")] : []),
  ];

  /**
   * Факти біля кнопки — лише те, що є в даних:
   *   доставка НП — реальна (чекаут + калькулятор нижче);
   *   самовивіз   — тільки з прапорцем pickup_available; місто — з чекауту («Самовивіз (Ужгород)»);
   *   гарантія    — тільки коли warranty_months заповнене. Нуль/порожньо → рядка немає.
   */
  const facts = [
    { label: t("product.factsDelivery"), value: t("product.factsDeliveryNP") },
    ...(product.pickup_available
      ? [{ label: t("product.factsPickup"), value: t("product.factsPickupCity") }]
      : []),
    { label: t("product.factsPayment"), value: paymentMethods.join(" · ") },
    ...(product.warranty_months
      ? [
          {
            label: t("product.warranty"),
            value: t("product.warrantyMonths", { n: product.warranty_months }),
          },
        ]
      : []),
  ];

  // ── Липка панель на мобільному ──────────────────────────────────────────
  const buyRowRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const [buyRowHidden, setBuyRowHidden] = useState(false);
  const isNarrow = useMediaQuery(STICKY_BAR_QUERY);
  // Немає в наявності — панель не потрібна: «Повідомити про наявність» не варта
  // постійного місця внизу екрана.
  const stickyVisible = !isOut && isNarrow && buyRowHidden;

  useEffect(() => {
    const el = buyRowRef.current;
    if (!el) return;
    /**
     * Панель з'являється, коли основний ряд кнопок ПОВНІСТЮ поза екраном (у будь-який
     * бік). На 390×844 «Купити» стояла на y=850, тобто нижче краю — і людина бачила ціну
     * без кнопки. rootMargin зверху — поправка на липку шапку: кнопка під шапкою не видна.
     */
    const observer = new IntersectionObserver(([entry]) => setBuyRowHidden(!entry.isIntersecting), {
      rootMargin: "-64px 0px 0px 0px",
      threshold: 0,
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  /**
   * ⚠️ КОНТРАКТ ІЗ ПЛАВАЮЧОЮ КНОПКОЮ АСИСТЕНТА: `useFabOffset(px)` з
   * components/assistant/fab-offset.ts ставить `--fab-offset` на <html>, і FAB піднімається
   * рівно на висоту панелі. Поки панель схована — 0 (змінна знімається).
   *
   * Висоту міряємо, а не хардкодимо: safe-area на iPhone і стара ціна над новою (знижка)
   * роблять панель вищою за «типові» 64 px.
   */
  const [barHeight, setBarHeight] = useState(0);
  useEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    const ro = new ResizeObserver(() => setBarHeight(bar.offsetHeight));
    ro.observe(bar);
    return () => ro.disconnect();
  }, []);
  const reserved = stickyVisible ? barHeight : 0;
  useFabOffset(reserved);

  // Той самий резерв — під низом сторінки, інакше панель накриває останні рядки футера.
  useEffect(() => {
    if (reserved <= 0) return;
    const body = document.body;
    body.style.paddingBottom = `${reserved}px`;
    return () => {
      body.style.paddingBottom = "";
    };
  }, [reserved]);

  return (
    /* ДРУГА ПЛИТКА правої колонки — гроші й дії («Сайт §3»).
     * Артикул і бейдж наявності — у <IdentityPanel>: там «що це за прилад», тут — «скільки
     * і як купити». */
    <div className="flex flex-col gap-4 rounded-lg border border-border bg-card p-4">
      <div className="flex flex-wrap items-end gap-3">
        {/* size="2xl" — пряме прохання замовника: «плитка з ціною більшого шрифту». */}
        <Price
          price={product.price}
          oldPrice={product.old_price}
          locale={locale}
          size="2xl"
          reserveOldPriceSpace={false}
        />
        {discount !== null && <DiscountBadge amount={discount} locale={locale} className="mb-2" />}
      </div>

      {/* Бейдж «оплата частинами» — лише з прапорцем товару, з тултипом. */}
      {product.installment_available && product.installment_max_payments && (
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                className="inline-flex w-fit items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1.5 text-xs font-semibold text-foreground"
              >
                {t("product.installment", { n: product.installment_max_payments })}
              </button>
            }
          />
          <TooltipContent>
            {t("product.installmentTooltip", {
              n: product.installment_max_payments,
              sum: perPayment ? `${formatPrice(perPayment, locale)} ₴` : "—",
            })}
          </TooltipContent>
        </Tooltip>
      )}

      <div className="flex flex-col gap-2">
        {/* Ряд, за яким стежить липка панель: поки він на екрані, панелі немає. */}
        <div ref={buyRowRef} className="flex flex-col gap-2">
          {primaryButton()}

          {/* Коли товару немає, другої кнопки немає: «Повідомити про наявність» лишається одна.
              Дзвінок — outline, бо це запасний шлях, а не головна дія (див. OneClickDialog). */}
          {!isOut && (
            <Button
              variant="outline"
              size="2xl"
              className="w-full text-sm font-medium"
              onClick={() => setOneClickOpen(true)}
            >
              <Phone aria-hidden className="size-4" />
              {t("product.orderByPhone")}
            </Button>
          )}
        </div>

        {/* ⚠️ Зворотна дія до «Купити»: передумав прямо на картці — прибрав, не йдучи в /cart.
            Посилання «Перейти в кошик», що стояло поруч, прибране: тепер це робить сама
            головна кнопка, а два однакові підписи з різною дією плутали. */}
        {inCart && (
          <Button
            variant="ghost"
            size="lg"
            className="h-11 w-fit text-muted-foreground"
            onClick={() => {
              removeFromCart(product.id);
              toast.success(t("cart.removed"), { description: product.name });
            }}
          >
            <Trash2 className="size-4" />
            {t("product.removeFromCart")}
          </Button>
        )}
      </div>

      {/* h-11 — зона натискання 44 px (аудит: 36 px на телефоні). */}
      <div className="flex gap-2">
        <Button
          variant="outline"
          size="lg"
          className="h-11 flex-1"
          aria-pressed={hydrated ? isWished : undefined}
          onClick={() => {
            toggleWish(product.id);
            // Фідбек, як у «Купити» і ⚖: додавання в бажання мусить підтверджуватись.
            if (!isWished) {
              toast.success(t("wishlist.added"), { description: product.name });
            }
          }}
        >
          <Heart className={cn("size-4", hydrated && isWished && "fill-primary text-primary")} />
          {hydrated && isWished ? t("product.removeFromWishlist") : t("product.addToWishlist")}
        </Button>

        <Button
          variant="outline"
          size="lg"
          className="size-11"
          aria-label={isComparing ? t("product.removeFromCompare") : t("product.addToCompare")}
          aria-pressed={hydrated ? isComparing : undefined}
          onClick={() => {
            if (!isComparing && compareIds.length >= COMPARE_LIMIT) {
              toast.error(t("compare.limitReached"));
              return;
            }
            toggleCompare(product.id);
            // Фідбек, якого не було: іконка 16px, що змінює колір, — це не підтвердження
            // дії, особливо на телефоні (ховера немає, лічильник у хедері не видно).
            if (!isComparing) {
              toast.success(t("compare.added"), { description: product.name });
            }
          }}
        >
          <Scale className={cn("size-4", hydrated && isComparing && "text-primary")} />
        </Button>
      </div>

      {/* Факти про покупку — коротким списком, без жодного вигаданого слова (див. facts). */}
      <dl className="flex flex-col gap-1.5 border-t border-border pt-3 text-xs">
        {facts.map((fact) => (
          <div key={fact.label} className="flex gap-1.5">
            <dt className="shrink-0 text-muted-foreground">{fact.label}:</dt>
            <dd className="text-foreground">{fact.value}</dd>
          </div>
        ))}
      </dl>

      {/* ── Липка панель «ціна + Купити» (лише < lg) ─────────────────────────
       * Рендериться завжди, а ховається зсувом униз: так немає стрибка розмітки й
       * анімація дешева. Схована — `inert` + aria-hidden, щоб Tab і скрінрідер не
       * знаходили невидимі кнопки. */}
      {!isOut && (
        <div
          ref={barRef}
          aria-hidden={!stickyVisible}
          inert={!stickyVisible}
          className={cn(
            "fixed inset-x-0 bottom-0 z-30 border-t border-border bg-card/95 px-4 pt-2 backdrop-blur lg:hidden",
            "pb-[calc(0.5rem+env(safe-area-inset-bottom))] transition-transform duration-200",
            stickyVisible ? "translate-y-0" : "translate-y-full",
          )}
        >
          <div className="mx-auto flex max-w-xl items-center gap-3">
            <Price
              price={product.price}
              oldPrice={product.old_price}
              locale={locale}
              size="lg"
              reserveOldPriceSpace={false}
              className="shrink-0"
            />
            {primaryButton("flex-1")}
          </div>
        </div>
      )}

      <OneClickDialog product={product} open={oneClickOpen} onOpenChange={setOneClickOpen} />
    </div>
  );
}
