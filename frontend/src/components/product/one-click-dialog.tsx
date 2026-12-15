"use client";

import Link from "next/link";
import { Phone, ShoppingCart } from "lucide-react";

import { buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { useLocale, useT } from "@/i18n/provider";
import { localePath } from "@/i18n/config";
import { formatPhone } from "@/lib/format";
import { PHONES } from "@/lib/site";
import { useCartStore } from "@/store/cart";
import type { ProductDetail } from "@/lib/api/types";

/**
 * «Замовити по телефону» (колишнє «Купити в 1 клік»).
 *
 * ⚠️ ЩО ЗМІНИЛОСЬ (аудит 05.10.2026). Модалка казала «Онлайн-оформлення поки недоступне»,
 * хоча кошик і `POST /orders` давно працюють — тобто відмовляла від покупки на сайті, що
 * вміє продавати. Окремого «швидкого замовлення» на бекенді НЕМАЄ (backend/orders/api.py:
 * лише повний чекаут і читання по токену), тож форму «лишіть номер» не робимо — номер не
 * мав би куди піти.
 *
 * Тому чесно: дзвінок (реальні телефони, tel:, відформатовані як у шапці) АБО звичайне
 * оформлення — кнопка кладе товар у кошик і веде просто на /checkout.
 *
 * Коли з'явиться quick-order ендпоінт — форма приїде сюди, цей компонент єдине місце зміни.
 */
export function OneClickDialog({
  product,
  open,
  onOpenChange,
}: {
  product: ProductDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const add = useCartStore((s) => s.add);
  const inCart = useCartStore((s) => s.lines.some((l) => l.id === product.id));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("product.oneClickTitle")}</DialogTitle>
          <DialogDescription>{t("product.oneClickText")}</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          {/* Код товару — те, що менеджер попросить першим. */}
          <div className="rounded-lg border border-border bg-muted/50 p-3">
            <p className="text-xs text-muted-foreground">{t("product.oneClickCode")}</p>
            <p className="product-code mt-1 text-lg font-semibold text-foreground">{product.sku}</p>
            <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{product.name}</p>
          </div>

          {/* tel: — на телефоні це один тап до дзвінка. Показ — з пробілами, як у шапці. */}
          <div className="flex flex-col gap-2">
            {PHONES.map((phone) => (
              <a
                key={phone}
                href={`tel:${phone}`}
                className="flex min-h-11 items-center gap-2 rounded-md border border-border px-3 py-2.5 text-sm font-medium text-foreground transition-colors hover:border-input hover:bg-accent tnum"
              >
                <Phone aria-hidden className="size-4 text-muted-foreground" />
                {formatPhone(phone)}
              </a>
            ))}
          </div>

          <p className="text-xs text-muted-foreground">{t("product.oneClickHours")}</p>

          {/* Шлях без дзвінка: товар у кошик (якщо ще не там) і одразу оформлення.
              Звичайне посилання — працює і з відкритою модалкою, і без JS-навігації. */}
          <Link
            href={localePath(locale, "/checkout")}
            onClick={() => {
              if (!inCart) add(product.id);
              onOpenChange(false);
            }}
            className={cn(buttonVariants({ size: "2xl" }), "w-full font-semibold")}
          >
            <ShoppingCart aria-hidden className="size-4" />
            {t("product.oneClickCheckout")}
          </Link>
        </div>
      </DialogContent>
    </Dialog>
  );
}
