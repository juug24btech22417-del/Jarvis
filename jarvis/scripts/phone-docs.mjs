import { copyFileSync } from "node:fs";
// Keep hand tracking local. The camera and model are only opened on opt-in.
for (const [source,name] of [
  ["node_modules/@mediapipe/tasks-vision/vision_bundle.mjs","air-vision.js"],
  ["public/mediapipe/models/hand_landmarker.task","air-hand.task"],
  ["public/mediapipe/vision/vision_wasm_internal.js","air-runtime.js"],
  ["public/mediapipe/vision/vision_wasm_internal.wasm","air-runtime.wasm"],
]) copyFileSync(new URL("../"+source,import.meta.url),new URL("../phone-app/"+name,import.meta.url));
for (const name of ["pdf", "pdf.worker"]) {
  copyFileSync(new URL("../node_modules/pdfjs-dist/build/" + name + ".min.mjs", import.meta.url),
    new URL("../phone-app/" + name + ".js", import.meta.url));
}
