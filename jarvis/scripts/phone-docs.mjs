import { copyFileSync } from "node:fs";
for (const name of ["pdf", "pdf.worker"]) {
  copyFileSync(new URL("../node_modules/pdfjs-dist/build/" + name + ".min.mjs", import.meta.url),
    new URL("../phone-app/" + name + ".js", import.meta.url));
}
