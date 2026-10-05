/**
 * ЗАВАНТАЖУВАЧ ЗОБРАЖЕНЬ: розмір рахує Cloudinary, а не Vercel.
 *
 * ⚠️ НАВІЩО. Фото товарів лежать у Cloudinary, який сам уміє віддати потрібну ширину
 * й формат (`f_auto` → AVIF/WebP за заголовком браузера). Вбудований оптимізатор Next
 * робив те саме ВДРУГЕ: качав оригінал на дино Vercel, перетискав, писав у кеш блобів
 * і віддавав зі свого CDN. Платимо за це тричі — Fluid CPU, Blob-операції й запити CDN,
 * і саме ці три лічильники першими підійшли до стелі Hobby (CPU 3год24хв з 4год).
 *
 * Тепер `<Image>` віддає URL Cloudinary напряму: браузер іде по фото ПОВЗ Vercel.
 * Решта поведінки `next/image` (srcset, lazy, розміри, запобігання стрибкам) лишається.
 *
 * ⚠️ Файл НЕ імпортує нічого: Next вантажить його і на сервері, і в браузер, тож будь-яка
 * залежність поїде в кожен бандл. Тут навмисно самий лише рядковий розбір.
 */

/** Межа, після якої URL Cloudinary має трансформації: .../image/upload/<тут>/v123/file.jpg */
const UPLOAD_MARKER = "/image/upload/";

type LoaderArgs = {
  src: string;
  width: number;
  /** next/image передає з `quality` пропа; за замовчуванням не передає нічого. */
  quality?: number;
};

export default function cloudinaryLoader({ src, width, quality }: LoaderArgs): string {
  const marker = src.indexOf(UPLOAD_MARKER);

  // Не Cloudinary — віддаємо як є: відносні `/media/**` (дев, rewrite на Django),
  // picsum у демо-даних, data:/blob:. Для них оптимізації просто не буде, і це дешевше
  // за прогін дрібних іконок через окремий раунд перетискання.
  if (marker === -1 || !/^https:\/\/res\.cloudinary\.com\//i.test(src)) return src;

  const head = src.slice(0, marker + UPLOAD_MARKER.length);
  const tail = src.slice(marker + UPLOAD_MARKER.length);

  /**
   * `c_limit` — НЕ `c_fill`: зменшує до потрібної ширини, але ніколи не збільшує й не
   * ріже кадр. Для картки товару обрізання було б гіршим за дрібну картинку: у побутовій
   * техніці силует і є те, що впізнають.
   *
   * `q_auto:good` замість `q_auto` — на фото білої техніки агресивна квантизація дає
   * видимі сходинки на градієнті дверцят.
   */
  const transform = `f_auto,q_${quality ?? "auto:good"},c_limit,w_${width}`;

  // Трансформації, які вже є в URL (напр. з адмінки), лишаємо — Cloudinary застосовує
  // ланцюжком, наша ширина йде першою й не конфліктує з наступними.
  return `${head}${transform}/${tail}`;
}
