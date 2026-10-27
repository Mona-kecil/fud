export function slimHtml(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(head|style|script)(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<\/?([a-z][\w:-]*)\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi, (tag, name: string) => {
      if (/^(head|style|script|img)$/i.test(name)) return "";
      const closing = tag.startsWith("</") ? "/" : "";
      const selfClosing = /\/\s*>$/.test(tag) ? "/" : "";
      return `<${closing}${name}${selfClosing}>`;
    })
    .replace(/\s+/g, " ")
    .trim();
}
