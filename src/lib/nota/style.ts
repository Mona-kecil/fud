type Styles = Record<string, string | number | null | undefined | false>;
type Style = Styles | string | undefined | null | false;

const unitless = new Set([
  "flex",
  "flexGrow",
  "flexShrink",
  "fontWeight",
  "lineHeight",
  "opacity",
  "order",
  "zIndex",
]);

/** Keep React's numeric pixel values when sharing the existing CSS module. */
export function css(value: Style | Style[]): string {
  if (Array.isArray(value)) return value.map(css).filter(Boolean).join(";");
  if (!value) return "";
  if (typeof value === "string") return value;
  return Object.entries(value)
    .filter(([, value]) => value !== null && value !== undefined && value !== false)
    .map(([key, value]) => {
      const property = key.startsWith("--")
        ? key
        : key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
      const unit =
        typeof value === "number" && value !== 0 && !unitless.has(key) && !key.startsWith("--")
          ? "px"
          : "";
      return `${property}:${value}${unit}`;
    })
    .join(";");
}
