"use client";

import { useMemo, useState } from "react";
import { Combobox } from "@base-ui/react/combobox";
import { ChevronDown } from "lucide-react";

import { cn } from "@/lib/utils";
import { useT } from "@/i18n/provider";
import type { NPWarehouseOut } from "@/lib/api/types";

/**
 * Вибір відділення / поштомата НП з пошуком.
 *
 * Замінює нативний <select>, з яким було три біди (UX-аудит 05.10.2026):
 *   1. ~200 пунктів без пошуку — на телефоні це хвилина гортання;
 *   2. сортування рядкове: №1, №10, №100, №11… — номер `number` приходить РЯДКОМ;
 *   3. найдовша назва (99 символів) розсовувала форму — комбобокс цього не робить.
 *
 * Шукає за номером («12», «№12») і за текстом опису/адреси («Собранецька»).
 *
 * ⚠️ Відсіювання точок, куди посилка фізично не влізе, — НЕ тут. Це робить бекенд
 *    (`GET /delivery/warehouses?product_id=…`, з урахуванням повороту коробки).
 *    Компонент показує рівно те, що йому дали.
 */
export function WarehousePicker({
  id,
  warehouses,
  value,
  onChange,
  invalid,
  className,
}: {
  id?: string;
  warehouses: NPWarehouseOut[];
  /** `ref` обраної точки або "" — нічого не обрано. */
  value: string;
  onChange: (ref: string) => void;
  invalid?: boolean;
  className?: string;
}) {
  const t = useT();

  const sorted = useMemo(() => [...warehouses].sort(compareWarehouses), [warehouses]);
  const selected = useMemo(
    () => sorted.find((w) => w.ref === value) ?? null,
    [sorted, value],
  );

  const [query, setQuery] = useState("");

  /**
   * Фільтруємо САМІ, а не покладаємось на вбудований фільтр: після вибору інпут містить
   * повну назву точки, і вбудований фільтр при повторному відкритті лишив би в списку
   * лише її одну. Якщо в полі рівно підпис обраної точки — показуємо весь список.
   */
  const filtered = useMemo(() => {
    const q = query.trim();
    if (!q || (selected && q === labelOf(selected))) return sorted;
    return sorted.filter((w) => matches(w, q));
  }, [sorted, query, selected]);

  return (
    <Combobox.Root<NPWarehouseOut>
      items={sorted}
      filteredItems={filtered}
      value={selected}
      onValueChange={(w) => onChange(w?.ref ?? "")}
      inputValue={query}
      onInputValueChange={setQuery}
      itemToStringLabel={labelOf}
      itemToStringValue={(w) => w.ref}
      isItemEqualToValue={(a, b) => a.ref === b.ref}
      autoHighlight
    >
      <div className={cn("relative min-w-0", className)}>
        <Combobox.Input
          id={id}
          aria-invalid={invalid || undefined}
          placeholder={t("delivery.warehouseSearch")}
          // text-base на мобільному: менше 16px — iOS Safari зумить сторінку при фокусі.
          className={cn(
            "h-10 w-full min-w-0 truncate rounded-md border bg-card pr-9 pl-3 text-base focus-visible:border-ring focus-visible:outline-none md:text-sm",
            invalid ? "border-destructive" : "border-input",
          )}
        />
        <Combobox.Trigger
          aria-label={t("delivery.warehouse")}
          className="absolute inset-y-0 right-0 flex w-9 items-center justify-center text-muted-foreground"
        >
          <ChevronDown aria-hidden className="size-4" />
        </Combobox.Trigger>
      </div>

      <Combobox.Portal>
        <Combobox.Positioner sideOffset={4} className="isolate z-50">
          <Combobox.Popup className="max-h-[min(var(--available-height),22rem)] w-(--anchor-width) min-w-64 overflow-y-auto overscroll-contain rounded-md border border-border bg-popover py-1 text-popover-foreground shadow-lg">
            <Combobox.Empty className="px-3 py-2 text-sm text-muted-foreground empty:hidden">
              {t("delivery.warehouseNotFound")}
            </Combobox.Empty>
            <Combobox.List>
              {(w: NPWarehouseOut) => (
                <Combobox.Item
                  key={w.ref}
                  value={w}
                  className="flex cursor-pointer flex-col gap-0.5 px-3 py-2 text-left text-sm outline-none select-none data-highlighted:bg-accent data-selected:font-medium"
                >
                  <span className="text-foreground">{labelOf(w)}</span>
                </Combobox.Item>
              )}
            </Combobox.List>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
}

function labelOf(w: NPWarehouseOut): string {
  return w.description || w.short_address;
}

/** Числовий номер точки; нечислові («А-12», порожні) — у кінець списку. */
function numberOf(w: NPWarehouseOut): number {
  const n = Number.parseInt(w.number, 10);
  return Number.isFinite(n) ? n : Number.POSITIVE_INFINITY;
}

function compareWarehouses(a: NPWarehouseOut, b: NPWarehouseOut): number {
  return numberOf(a) - numberOf(b) || labelOf(a).localeCompare(labelOf(b), "uk");
}

function matches(w: NPWarehouseOut, rawQuery: string): boolean {
  const q = rawQuery.toLocaleLowerCase("uk");
  // «12», «№12», «#12» — пошук за номером: збіг із початку, щоб «1» не ловило «21».
  const digits = q.replace(/^[№#\s]+/, "");
  if (/^\d+$/.test(digits)) return w.number.startsWith(digits);
  return (
    w.description.toLocaleLowerCase("uk").includes(q) ||
    w.short_address.toLocaleLowerCase("uk").includes(q)
  );
}
