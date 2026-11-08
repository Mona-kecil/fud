export const resolve = (path: string) => path.replace(/\/\[\[[^\]]+\]\]/g, "");
