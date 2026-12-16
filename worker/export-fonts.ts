import bold from "./fonts/Inter-Bold.ttf";
import regular from "./fonts/Inter-Regular.ttf";

// Inter (OFL, see fonts/OFL.txt), subset to Latin and Latin Extended. Workers have no system fonts.
export const fonts = { regular: new Uint8Array(regular), bold: new Uint8Array(bold) };
