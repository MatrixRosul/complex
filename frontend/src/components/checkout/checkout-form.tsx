"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { toast } from "sonner";

import { ApiErrorState } from "@/components/api-error";
import { WarehousePicker } from "@/components/delivery/warehouse-picker";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useLocale, useT } from "@/i18n/provider";
import { localePath, localeToApiLang } from "@/i18n/config";
import { api } from "@/lib/api";
import { ApiError } from "@/lib/api/types";
import { formatPrice, isValidEmail, isValidPhone, normalizePhone } from "@/lib/format";
import { useCartStore } from "@/store/cart";
import { useCartPreview } from "@/hooks/use-cart-preview";
import { useHydrated } from "@/hooks/use-hydrated";
import type {
  DeliveryMethod,
  DeliveryQuoteOut,
  NPCityOut,
  NPWarehouseOut,
  PaymentMethod,
} from "@/lib/api/types";

const DELIVERY_METHODS: DeliveryMethod[] = [
  "np_warehouse",
  "np_postomat",
  "np_courier",
  "pickup",
  "local_courier",
];

const PAYMENT_METHODS: PaymentMethod[] = ["cod", "prepay", "online", "installment"];

const NP_METHODS = new Set<DeliveryMethod>(["np_warehouse", "np_postomat", "np_courier"]);

type FieldName = "lastName" | "firstName" | "phone" | "email" | "city" | "warehouse" | "address";

/** Порядок полів на сторінці — по ньому шукаємо ПЕРШЕ невалідне для скролу й фокусу. */
const FIELD_ORDER: FieldName[] = [
  "lastName",
  "firstName",
  "phone",
  "email",
  "city",
  "warehouse",
  "address",
];

const fieldId = (name: FieldName) => `checkout-${name}`;

/** Стан оцінки доставки в підсумку. `key` — для чого саме вона рахувалась. */
type DeliveryQuoteState =
  | { key: string; status: "loading" }
  | { key: string; status: "done"; quote: DeliveryQuoteOut }
  | { key: string; status: "error" };

/**
 * Чекаут БЕЗ реєстрації (особистого кабінету в проєкті немає).
 *
 * ⚠️ idempotency_key генерується ОДИН раз на відкриття форми, а не на кожен сабміт.
 * Подвійний клік по «Підтвердити», ретрай мережі, F5 у момент відправки — усе це
 * має привести до ОДНОГО замовлення й ОДНОГО платежу. Ключ на кожен клік цю
 * гарантію знищив би.
 *
 * ⚠️ expected_total шлемо разом із замовленням. Сервер перерахує суму з БД, і якщо
 * вона не зійшлася (прайс синкнувся, поки людина заповнювала форму) — поверне 409,
 * а не мовчки спише іншу суму.
 */
export function CheckoutForm() {
  const t = useT();
  const locale = useLocale();
  const router = useRouter();
  const hydrated = useHydrated();

  const lines = useCartStore((s) => s.lines);
  const productIdsKey = [...new Set(lines.map((l) => l.id))].sort((a, b) => a - b).join(",");
  const productIds = useMemo(
    () => (productIdsKey ? productIdsKey.split(",").map(Number) : []),
    [productIdsKey],
  );
  const clearCart = useCartStore((s) => s.clear);
  // ⚠️ `error` НЕ можна ігнорувати. Поки його не діставали, впалий preview давав форму
  // з порожнім списком, сумою «0 ₴» і АКТИВНОЮ кнопкою «Підтвердити»: submit() виходив
  // на `if (!data) return` мовчки — жодного тосту, жодного пояснення, нічого.
  const { data, isLoading, error, reload } = useCartPreview();

  // Один ключ на весь час життя форми.
  const idempotencyKey = useMemo(() => crypto.randomUUID(), []);

  const [lastName, setLastName] = useState("");
  const [firstName, setFirstName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [comment, setComment] = useState("");

  const [deliveryMethod, setDeliveryMethod] = useState<DeliveryMethod>("np_warehouse");
  const [cityQuery, setCityQuery] = useState("");
  const [cities, setCities] = useState<NPCityOut[]>([]);
  const [city, setCity] = useState<NPCityOut | null>(null);
  const [warehouses, setWarehouses] = useState<NPWarehouseOut[]>([]);
  /** Відрізняє «точок немає» від «ще вантажимо» — інакше порожній стан блимає. */
  const [warehousesLoaded, setWarehousesLoaded] = useState(false);
  const [warehouseRef, setWarehouseRef] = useState("");
  const [address, setAddress] = useState("");

  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>("cod");

  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  const needsNP = NP_METHODS.has(deliveryMethod);
  const needsAddress = deliveryMethod === "np_courier" || deliveryMethod === "local_courier";
  // Без email немає куди слати квитанцію і немає ідентифікатора платника.
  const emailRequired = paymentMethod === "online" || paymentMethod === "installment";

  useEffect(() => {
    if (cityQuery.trim().length < 2 || city) {
      // Скидання/прапорець мусять спрацювати СИНХРОННО, до await: інакше між
      // зміною входу й відповіддю буде кадр зі старими даними.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setCities([]);
      return;
    }
    const timer = setTimeout(() => {
      void api.searchCities(cityQuery).then(setCities);
    }, 300);
    return () => clearTimeout(timer);
  }, [cityQuery, city]);

  useEffect(() => {
    if (!city) {
      // Скидання/прапорець мусять спрацювати СИНХРОННО, до await: інакше між
      // зміною входу й відповіддю буде кадр зі старими даними.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setWarehouses([]);
      setWarehousesLoaded(false);
      setWarehouseRef("");
      return;
    }
    let cancelled = false;
    setWarehousesLoaded(false);
    setWarehouseRef("");
    // ⚠️ Точку НЕ обираємо автоматично. Раніше підставлявся list[0] — «Відділення №1»,
    // і людина, що не помітила селект, отримувала посилку на інший кінець міста.
    void loadPoints(city.ref, deliveryMethod === "np_postomat", productIds)
      .catch(() => [] as NPWarehouseOut[])
      .then((list) => {
        if (cancelled) return;
        setWarehouses(list);
        setWarehousesLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [city, deliveryMethod, productIds]);

  /** Точки під обраний спосіб: поштомат — лише поштомати, відділення — усе, крім них. */
  const points = useMemo(
    () =>
      warehouses.filter((w) =>
        deliveryMethod === "np_postomat"
          ? w.service_type === "WarehousePostomat"
          : w.service_type !== "WarehousePostomat",
      ),
    [warehouses, deliveryMethod],
  );
  const needsPoint = needsNP && deliveryMethod !== "np_courier";
  // Похідне, а не стан: перемкнули «відділення» → «поштомат» — стара точка просто
  // перестає бути обраною, без окремого скидання.
  const warehouse = needsPoint ? (points.find((w) => w.ref === warehouseRef) ?? null) : null;

  // ── Оцінка доставки для підсумку (POST /delivery/quote) ──────────────────
  // Рахуємо лише коли відомо КУДИ: місто + точка (або місто для кур'єра).
  const linesKey = lines.map((l) => `${l.id}:${l.qty}`).join(",");
  const quoteKey =
    needsNP && city && (deliveryMethod === "np_courier" || warehouse)
      ? `${city.ref}|${deliveryMethod}|${warehouse?.ref ?? ""}|${linesKey}`
      : "";
  const [quoteState, setQuoteState] = useState<DeliveryQuoteState | null>(null);

  useEffect(() => {
    if (!quoteKey || !city) return;
    let cancelled = false;
    // Дебаунс: ендпоінт тротлиться 30/хв на IP, а людина може клацати точки підряд.
    const timer = setTimeout(() => {
      setQuoteState({ key: quoteKey, status: "loading" });
      api
        .quoteDelivery({
          settlement_ref: city.ref,
          warehouse_ref: warehouse?.ref ?? "",
          // Для точки бекенд сам бере ServiceType, прив'язаний до НЕЇ (поштомат ≠ відділення).
          service_type: deliveryMethod === "np_courier" ? "WarehouseDoors" : "",
          items: lines.map((l) => ({ product_id: l.id, qty: l.qty })),
        })
        .then((quote) => {
          if (!cancelled) setQuoteState({ key: quoteKey, status: "done", quote });
        })
        .catch(() => {
          if (!cancelled) setQuoteState({ key: quoteKey, status: "error" });
        });
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // Усе, від чого залежить запит, уже зашито в `quoteKey`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quoteKey]);

  // Відповідь для СТАРОГО ключа (інше місто/точка) — не показуємо.
  const currentQuote = quoteKey && quoteState?.key === quoteKey ? quoteState : null;

  const values = { lastName, firstName, phone, email, address };

  /** Помилки по всіх полях. `override` — щойно введене значення, якого ще немає в стані. */
  const collectErrors = (override: Partial<typeof values> = {}) => {
    const v = { ...values, ...override };
    const next: Partial<Record<FieldName, string>> = {};

    if (!v.lastName.trim()) next.lastName = t("checkout.required");
    if (!v.firstName.trim()) next.firstName = t("checkout.required");
    if (!v.phone.trim()) next.phone = t("checkout.required");
    else if (!isValidPhone(v.phone)) next.phone = t("checkout.invalidPhone");

    if (emailRequired && !v.email.trim()) next.email = t("checkout.required");
    else if (v.email.trim() && !isValidEmail(v.email)) next.email = t("checkout.invalidEmail");

    if (needsNP && !city) next.city = t("checkout.required");
    else if (needsPoint && city && !warehouse) next.warehouse = t("checkout.required");
    if (needsAddress && !v.address.trim()) next.address = t("checkout.required");

    return next;
  };

  const setFieldError = (name: FieldName, message: string | undefined) =>
    setErrors((prev) => {
      if (prev[name] === message) return prev;
      const next = { ...prev };
      if (message) next[name] = message;
      else delete next[name];
      return next;
    });

  /**
   * Перевірка формату на blur — лише для заповненого поля: «Обов'язкове поле» під
   * інпутом, з якого людина просто перейшла Tab'ом далі, дратує більше, ніж допомагає.
   * «0501234» чи «abc@» тепер червоніють одразу, а не після «Підтвердити».
   */
  const validateOnBlur = (name: "phone" | "email", value: string) => {
    if (!value.trim()) return;
    setFieldError(name, collectErrors({ [name]: value })[name]);
  };

  /** Поле вже з помилкою — перевіряємо на кожен ввід, щоб червоне зникло, щойно виправили. */
  const revalidateOnChange = (name: keyof typeof values, value: string) => {
    if (errors[name]) setFieldError(name, collectErrors({ [name]: value })[name]);
  };

  const validate = (): boolean => {
    const next = collectErrors();
    setErrors(next);

    const first = FIELD_ORDER.find((name) => next[name]);
    if (!first) return true;

    // ⚠️ На телефоні кнопка «Підтвердити» — внизу, а помилки — на екран-два вище:
    // людина тиснула, нічого не бачила й тиснула ще раз. Ведемо її до першої помилки.
    const el = document.getElementById(fieldId(first));
    if (el) {
      el.scrollIntoView({ block: "center", behavior: "smooth" });
      el.focus({ preventScroll: true });
    }
    return false;
  };

  const submit = async () => {
    if (lines.length === 0) {
      toast.error(t("checkout.emptyCart"));
      return;
    }
    // Кошик не порахувався (мережа/бекенд) — кажемо про це вголос, а не виходимо мовчки.
    if (!data) {
      toast.error(t("checkout.cartLoadFailed"), { description: t("checkout.cartLoadFailedHint") });
      void reload();
      return;
    }
    if (!validate()) return;

    setSubmitting(true);
    try {
      const order = await api.createOrder(
        {
          items: lines,
          // Сервер перевірить: розбіжність → 409, а не тиха зміна суми.
          expected_total: data.subtotal,
          idempotency_key: idempotencyKey,

          last_name: lastName.trim(),
          first_name: firstName.trim(),
          phone: normalizePhone(phone),
          email: email.trim() || undefined,
          comment: comment.trim() || undefined,

          delivery_method: deliveryMethod,
          np_city_ref: city?.ref,
          np_city_name: city?.name,
          np_warehouse_ref: warehouse?.ref,
          np_warehouse_name: warehouse?.description,
          delivery_address: needsAddress ? address.trim() : undefined,

          payment_method: paymentMethod,
        },
        localeToApiLang[locale],
      );

      clearCart();

      // Онлайн-оплата — редірект до провайдера (LiqPay).
      if (order.payment_url) {
        window.location.href = order.payment_url;
        return;
      }

      // ⚠️ Роут по ПУБЛІЧНОМУ ТОКЕНУ, не по номеру.
      router.push(localePath(locale, `/order/${order.public_token}`));
    } catch (e) {
      // 409 = ціни змінились між preview і сабмітом. Не оформлюємо мовчки —
      // перезавантажуємо кошик і показуємо нову суму.
      if (e instanceof ApiError && e.status === 409) {
        toast.error(t("cart.priceChanged"), { description: t("cart.priceChangedHint") });
        void reload();
      } else if (e instanceof ApiError && e.status === 501) {
        // ⚠️ POST /orders на бекенді ще НЕ НАПИСАНИЙ (див. lib/api/http.ts).
        // Кошик НЕ чистимо і нікуди не редіректимо: краще чесне «недоступно»,
        // ніж «замовлення прийнято», якого насправді ніхто не отримав.
        toast.error(t("checkout.unavailable"), { description: t("checkout.unavailableHint") });
      } else {
        toast.error(t("common.error"));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const anyInstallment = (data?.items ?? []).some((item) => item.installment_available);

  const deliveryText = !currentQuote
    ? t("cart.deliveryByCarrier")
    : currentQuote.status === "loading"
      ? t("delivery.loading")
      : currentQuote.status === "done" && currentQuote.quote.ok && currentQuote.quote.cost
        ? t("checkout.deliveryEstimate", {
            price: `${formatPrice(currentQuote.quote.cost, locale)} ₴`,
          })
        : // 🔴 ok:false (НП лежить, нема габаритів) — НЕ блокує замовлення.
          t("delivery.unavailable");

  if (!hydrated) return <Skeleton className="h-96 w-full" />;

  // Ціни не завантажились — форму не показуємо взагалі. Чекаут з невідомою сумою
  // гірший за чесне «сервіс недоступний»: кошик при цьому лишається на місці.
  if (error && lines.length > 0) {
    return <ApiErrorState onRetry={reload} />;
  }

  if (lines.length === 0) {
    return (
      <div className="rounded-lg border border-border bg-muted/40 p-12 text-center">
        <p className="text-h3 text-foreground">{t("cart.empty")}</p>
        <Link
          href={localePath(locale, "/catalog")}
          className={cn(buttonVariants({ size: "xl" }), "mt-6")}
        >
          {t("cart.goToCatalog")}
        </Link>
      </div>
    );
  }

  return (
    <form
      className="grid gap-8 lg:grid-cols-[1fr_360px]"
      // noValidate: інакше браузер на type="email" сам блокує сабміт своєю бульбашкою
      // і наш validate() зі скролом до першої помилки не запускається.
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="flex flex-col gap-8">
        {/* ── Контакти ────────────────────────────────────────────── */}
        <section className="flex flex-col gap-4">
          <h2 className="text-h2 text-foreground">{t("checkout.contacts")}</h2>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              id={fieldId("lastName")}
              label={t("checkout.lastName")}
              value={lastName}
              onChange={(v) => {
                setLastName(v);
                revalidateOnChange("lastName", v);
              }}
              error={errors.lastName}
              autoComplete="family-name"
              required
            />
            <Field
              id={fieldId("firstName")}
              label={t("checkout.firstName")}
              value={firstName}
              onChange={(v) => {
                setFirstName(v);
                revalidateOnChange("firstName", v);
              }}
              error={errors.firstName}
              autoComplete="given-name"
              required
            />
            <Field
              id={fieldId("phone")}
              label={t("checkout.phone")}
              value={phone}
              onChange={(raw) => {
                const v = formatPhoneInput(raw);
                setPhone(v);
                revalidateOnChange("phone", v);
              }}
              onBlur={(v) => validateOnBlur("phone", v)}
              error={errors.phone}
              type="tel"
              autoComplete="tel"
              placeholder="+380 XX XXX XX XX"
              required
            />
            <Field
              id={fieldId("email")}
              label={t("checkout.email")}
              value={email}
              onChange={(v) => {
                setEmail(v);
                revalidateOnChange("email", v);
              }}
              onBlur={(v) => validateOnBlur("email", v)}
              error={errors.email}
              type="email"
              autoComplete="email"
              required={emailRequired}
              hint={emailRequired ? t("checkout.emailRequiredForOnline") : undefined}
            />
          </div>

          <label className="flex flex-col gap-1.5">
            <span className="text-sm font-medium text-foreground">
              {t("checkout.comment")}
            </span>
            <textarea
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              rows={3}
              // text-base до md: шрифт <16px у полі змушує iOS Safari зумити сторінку при фокусі.
              className="rounded-md border border-input bg-card p-3 text-base focus-visible:border-ring focus-visible:outline-none md:text-sm"
            />
          </label>
        </section>

        {/* ── Доставка ────────────────────────────────────────────── */}
        <section className="flex flex-col gap-4">
          <h2 className="text-h2 text-foreground">{t("checkout.delivery")}</h2>

          <div className="flex flex-col gap-2">
            {DELIVERY_METHODS.map((method) => (
              <label
                key={method}
                className={cn(
                  "flex cursor-pointer items-center gap-3 rounded-md border p-3 text-sm transition-colors",
                  deliveryMethod === method
                    ? "border-primary bg-brand-subtle text-brand-subtle-foreground"
                    : "border-border hover:border-input",
                )}
              >
                <input
                  type="radio"
                  name="delivery"
                  value={method}
                  checked={deliveryMethod === method}
                  onChange={() => setDeliveryMethod(method)}
                  className="accent-primary"
                />
                {t(`checkout.deliveryMethod.${method}` as "checkout.deliveryMethod.pickup")}
              </label>
            ))}
          </div>

          {needsNP && (
            <div className="flex flex-col gap-4">
              <div className="relative flex flex-col gap-1.5">
                <label
                  htmlFor={fieldId("city")}
                  className="text-sm font-medium text-foreground"
                >
                  {t("checkout.city")} *
                </label>
                <input
                  id={fieldId("city")}
                  type="text"
                  autoComplete="off"
                  value={city ? city.name : cityQuery}
                  onChange={(e) => {
                    setCity(null);
                    setCityQuery(e.target.value);
                  }}
                  placeholder={t("checkout.cityPlaceholder")}
                  aria-invalid={Boolean(errors.city)}
                  className={cn(
                    "h-10 rounded-md border bg-card px-3 text-base focus-visible:border-ring focus-visible:outline-none md:text-sm",
                    errors.city ? "border-destructive" : "border-input",
                  )}
                />
                {errors.city && (
                  <span className="text-xs text-destructive">{errors.city}</span>
                )}

                {cities.length > 0 && (
                  <ul className="absolute top-full z-20 mt-1 w-full overflow-hidden rounded-md border border-border bg-popover shadow-lg">
                    {cities.map((c) => (
                      <li key={c.ref}>
                        <button
                          type="button"
                          onClick={() => {
                            setCity(c);
                            setCityQuery(c.name);
                            setCities([]);
                            setFieldError("city", undefined);
                          }}
                          className="flex w-full flex-col px-3 py-2 text-left hover:bg-accent"
                        >
                          <span className="text-sm text-foreground">{c.name}</span>
                          <span className="text-xs text-muted-foreground">{c.area}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {needsPoint && city && warehousesLoaded && (
                <div className="flex min-w-0 flex-col gap-1.5">
                  <label
                    htmlFor={fieldId("warehouse")}
                    className="text-sm font-medium text-foreground"
                  >
                    {t(
                      deliveryMethod === "np_postomat"
                        ? "checkout.deliveryMethod.np_postomat"
                        : "checkout.warehouse",
                    )}{" "}
                    *
                  </label>
                  {points.length > 0 ? (
                    <WarehousePicker
                      // key: зміна способу (відділення ↔ поштомат) скидає і текст пошуку.
                      key={deliveryMethod}
                      id={fieldId("warehouse")}
                      warehouses={points}
                      value={warehouse?.ref ?? ""}
                      onChange={(ref) => {
                        setWarehouseRef(ref);
                        if (ref) setFieldError("warehouse", undefined);
                      }}
                      invalid={Boolean(errors.warehouse)}
                    />
                  ) : (
                    // id + tabIndex: сюди веде скрол «до першої помилки», коли точок немає.
                    <p
                      id={fieldId("warehouse")}
                      tabIndex={-1}
                      className="text-sm text-muted-foreground outline-none"
                    >
                      {t("checkout.noPoints")}
                    </p>
                  )}
                  {errors.warehouse && points.length > 0 && (
                    <span className="text-xs text-destructive">{errors.warehouse}</span>
                  )}
                </div>
              )}
            </div>
          )}

          {needsAddress && (
            <Field
              id={fieldId("address")}
              label={t("checkout.address")}
              value={address}
              onChange={(v) => {
                setAddress(v);
                revalidateOnChange("address", v);
              }}
              error={errors.address}
              autoComplete="street-address"
              required
            />
          )}
        </section>

        {/* ── Оплата ──────────────────────────────────────────────── */}
        <section className="flex flex-col gap-4">
          <h2 className="text-h2 text-foreground">{t("checkout.payment")}</h2>

          <div className="flex flex-col gap-2">
            {PAYMENT_METHODS.map((method) => {
              // Оплата частинами вмикається в адмінці ПОТОВАРНО. Жоден товар кошика її
              // не має — пункту просто немає (сірий пункт без пояснень лише збивав з пантелику).
              // Має частина — показуємо вимкненим З ПОЯСНЕННЯМ: сервер приймає частинами
              // лише коли дозволяють УСІ позиції (data.installment_allowed рахує він, не фронт).
              if (method === "installment" && !anyInstallment) return null;
              const disabled = method === "installment" && !data?.installment_allowed;

              return (
                <label
                  key={method}
                  className={cn(
                    "flex cursor-pointer items-center gap-3 rounded-md border p-3 text-sm transition-colors",
                    paymentMethod === method
                      ? "border-primary bg-brand-subtle text-brand-subtle-foreground"
                      : "border-border hover:border-input",
                    disabled && "cursor-not-allowed opacity-50",
                  )}
                >
                  <input
                    type="radio"
                    name="payment"
                    value={method}
                    checked={paymentMethod === method}
                    disabled={disabled}
                    onChange={() => setPaymentMethod(method)}
                    className="accent-primary"
                  />
                  <span className="flex flex-col gap-0.5">
                    {t(`checkout.paymentMethod.${method}` as "checkout.paymentMethod.cod")}
                    {disabled && (
                      <span className="text-xs text-muted-foreground">
                        {t("checkout.installmentNotAll")}
                      </span>
                    )}
                  </span>
                </label>
              );
            })}
          </div>
        </section>
      </div>

      {/* ── Підсумок ──────────────────────────────────────────────── */}
      <aside className="h-fit rounded-lg border border-border bg-card p-5 lg:sticky lg:top-32">
        <h2 className="text-h3 text-foreground">{t("checkout.yourOrder")}</h2>

        <ul className="mt-4 flex flex-col gap-3">
          {(data?.items ?? []).map((item) => (
            <li key={item.id} className="flex justify-between gap-3 text-sm">
              <span className="line-clamp-2 text-muted-foreground">
                {item.name}
                {item.qty > 1 && <span className="tnum"> × {item.qty}</span>}
              </span>
              <span className="shrink-0 font-medium text-foreground tnum">
                {formatPrice(item.line_total, locale)} ₴
              </span>
            </li>
          ))}
        </ul>

        {/* Доставка — ОЦІНКА за тарифами НП (POST /delivery/quote), не частина суми:
            платиться перевізнику окремо, тому й «до сплати» підписане «без доставки». */}
        {needsNP && (
          <div className="mt-4 flex items-baseline justify-between gap-3 border-t border-border pt-4 text-sm">
            <span className="text-muted-foreground">{t("cart.delivery")}</span>
            <span className="text-right text-foreground tnum">{deliveryText}</span>
          </div>
        )}

        <div
          className={cn(
            "flex items-baseline justify-between gap-3",
            needsNP ? "mt-3" : "mt-4 border-t border-border pt-4",
          )}
        >
          <span className="text-sm text-muted-foreground">
            {needsNP ? t("checkout.totalWithoutDelivery") : t("cart.total")}
          </span>
          <span className="price text-price-xl whitespace-nowrap text-price-regular">
            {isLoading ? "…" : `${formatPrice(data?.subtotal ?? "0", locale)} ₴`}
          </span>
        </div>

        <Button type="submit" size="xl" className="mt-5 w-full" disabled={submitting}>
          {submitting ? t("checkout.submitting") : t("checkout.submit")}
        </Button>

        <p className="mt-3 text-xs text-muted-foreground">{t("checkout.agreement")}</p>
      </aside>
    </form>
  );
}

function Field({
  id,
  label,
  value,
  onChange,
  onBlur,
  error,
  hint,
  type = "text",
  required,
  placeholder,
  autoComplete,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  onBlur?: (value: string) => void;
  error?: string;
  hint?: string;
  type?: string;
  required?: boolean;
  placeholder?: string;
  autoComplete?: string;
}) {
  const messageId = `${id}-message`;
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-sm font-medium text-foreground">
        {label}
        {required && " *"}
      </span>
      <input
        id={id}
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur ? (e) => onBlur(e.target.value) : undefined}
        placeholder={placeholder}
        autoComplete={autoComplete}
        aria-invalid={Boolean(error)}
        aria-describedby={error || hint ? messageId : undefined}
        // text-base до md: шрифт <16px у полі змушує iOS Safari зумити сторінку при фокусі
        // (аудит 05.10.2026: усі поля чекауту були 14px).
        className={cn(
          "h-10 rounded-md border bg-card px-3 text-base focus-visible:border-ring focus-visible:outline-none md:text-sm",
          error ? "border-destructive" : "border-input",
        )}
      />
      {error ? (
        <span id={messageId} className="text-xs text-destructive">
          {error}
        </span>
      ) : hint ? (
        <span id={messageId} className="text-xs text-muted-foreground">
          {hint}
        </span>
      ) : null}
    </label>
  );
}

/**
 * Легка маска телефону: будь-який український запис → «+380 XX XXX XX XX» прямо під час
 * введення. Приймає 0XXXXXXXXX, 80XXXXXXXXX, 380…, +380…, вставку «+38 (050) 123-45-67».
 *
 * На бекенд іде НЕ це, а `normalizePhone()` → «+380XXXXXXXXX» (той самий формат, до якого
 * зводить backend/orders/services/checkout.py::normalize_phone). Пробіли — лише для очей.
 *
 * ⚠️ Каретка при правці в СЕРЕДИНІ номера стрибає в кінець — свідомий компроміс
 *    «легкої» маски без бібліотеки; набір і стирання з кінця працюють природно.
 */
function formatPhoneInput(raw: string): string {
  let d = raw.replace(/\D/g, "");
  if (!d) return raw.trim().startsWith("+") ? "+" : "";

  if (d.startsWith("380")) {
    // уже повний міжнародний формат
  } else if (d.startsWith("80")) {
    d = `3${d}`;
  } else if (d.startsWith("0")) {
    d = `38${d}`;
  } else if ("38".startsWith(d)) {
    // «3», «38» — людина набирає +380 з початку, не заважаємо
  } else if (d.startsWith("8")) {
    d = `3${d}`;
  } else {
    // 9 цифр без нуля: «501234567»
    d = `380${d}`;
  }

  d = d.slice(0, 12);
  const groups = [d.slice(0, 3), d.slice(3, 5), d.slice(5, 8), d.slice(8, 10), d.slice(10, 12)];
  return `+${groups.filter(Boolean).join(" ")}`;
}

/** Скільки товарів кошика перевіряємо на «влізе / не влізе» — далі запитів забагато. */
const MAX_FIT_CHECKS = 5;

/**
 * Точки видачі для чекауту.
 *
 * 🔴 Питаємо ПО ТИПУ, а не все підряд: бекенд віддає ≤500 точок, а в Києві їх 7679 —
 *    без розбивки поштомати й пункти видачі витісняли частину відділень.
 * 🔴 `product_id` — кожен товар кошика окремо, далі ПЕРЕТИН: точка годиться, лише якщо
 *    в неї влазить КОЖНА посилка. Так холодильнику не пропонуються «до 30 кг» і поштомати.
 */
async function loadPoints(
  settlementRef: string,
  postomat: boolean,
  productIds: number[],
): Promise<NPWarehouseOut[]> {
  const categories = postomat ? ["Postomat"] : ["Branch", "DropOff"];
  const checks = productIds.slice(0, MAX_FIT_CHECKS);
  const perCategory = await Promise.all(
    categories.map(async (category) => {
      if (checks.length === 0) return api.getWarehouses(settlementRef, { category, limit: 500 });
      const lists = await Promise.all(
        checks.map((productId) =>
          api.getWarehouses(settlementRef, { category, productId, limit: 500 }),
        ),
      );
      const [first, ...rest] = lists;
      const allowed = rest.map((l) => new Set(l.map((w) => w.ref)));
      return first.filter((w) => allowed.every((set) => set.has(w.ref)));
    }),
  );
  return perCategory.flat();
}
