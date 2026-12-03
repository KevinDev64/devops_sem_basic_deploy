import { t } from "./language.js";

const MiB = 1024 * 1024;
const allowedTypes = new Set(["image/jpeg", "image/png", "image/webp"]);
const clamp = (value) => Math.min(1, Math.max(0, value));

function chooseCrop(image, { width, height }) {
  const dialog = document.createElement("dialog");
  dialog.className = "crop-dialog";
  dialog.setAttribute("aria-labelledby", "crop-title");
  dialog.innerHTML = `
    <h2 id="crop-title">${t("Обрезать фото", "Crop photo")}</h2>
    <canvas class="crop-canvas" tabindex="0" aria-label="${t("Область обрезки", "Crop area")}" aria-describedby="crop-help"></canvas>
    <p class="hint" id="crop-help">${t("Перетащите фото или используйте клавиши со стрелками.", "Drag the photo or use the arrow keys to position it.")}</p>
    <label class="crop-zoom">${t("Масштаб", "Zoom")} <input type="range" min="1" max="4" step="0.05" value="1"></label>
    <p class="form-feedback error" role="status"></p>
    <div class="button-group">
      <button type="button" class="button button-outline" data-cancel>${t("Отмена", "Cancel")}</button>
      <button type="button" class="button button-primary" data-apply>${t("Применить", "Apply crop")}</button>
    </div>`;
  document.body.append(dialog);
  const preview = dialog.querySelector("canvas");
  preview.width = 640;
  preview.height = Math.round(preview.width * height / width);
  const zoom = dialog.querySelector("input");
  const apply = dialog.querySelector("[data-apply]");
  const pan = [0.5, 0.5];
  let drag;

  function geometry(canvas) {
    const scale = Math.max(canvas.width / image.width, canvas.height / image.height) * Number(zoom.value);
    const imageWidth = image.width * scale;
    const imageHeight = image.height * scale;
    return { imageWidth, imageHeight, extraX: imageWidth - canvas.width, extraY: imageHeight - canvas.height };
  }

  function draw(canvas) {
    const { imageWidth, imageHeight, extraX, extraY } = geometry(canvas);
    const context = canvas.getContext("2d");
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, -extraX * pan[0], -extraY * pan[1], imageWidth, imageHeight);
  }

  function move(dx, dy) {
    const { extraX, extraY } = geometry(preview);
    if (extraX > 0) pan[0] = clamp(pan[0] - dx / extraX);
    if (extraY > 0) pan[1] = clamp(pan[1] - dy / extraY);
    draw(preview);
  }

  zoom.addEventListener("input", () => draw(preview));
  preview.addEventListener("pointerdown", (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    preview.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
  });
  preview.addEventListener("pointermove", (event) => {
    if (drag?.id !== event.pointerId) return;
    const scale = preview.width / preview.getBoundingClientRect().width;
    move((event.clientX - drag.x) * scale, (event.clientY - drag.y) * scale);
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
  });
  preview.addEventListener("lostpointercapture", () => { drag = null; });
  preview.addEventListener("keydown", (event) => {
    const delta = { ArrowLeft: [-16, 0], ArrowRight: [16, 0], ArrowUp: [0, -16], ArrowDown: [0, 16] }[event.key];
    if (!delta) return;
    event.preventDefault();
    move(...delta);
  });
  draw(preview);

  return new Promise((resolve) => {
    let result;
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve(result);
    }, { once: true });
    dialog.querySelector("[data-cancel]").addEventListener("click", () => dialog.close());
    apply.addEventListener("click", () => {
      const output = document.createElement("canvas");
      output.width = width;
      output.height = height;
      draw(output);
      apply.disabled = true;
      output.toBlob((blob) => {
        if (!dialog.open) return;
        if (!blob) {
          dialog.querySelector("[role=status]").textContent = t("Не удалось обрезать фото.", "The photo could not be cropped.");
          apply.disabled = false;
          return;
        }
        result = { blob, preview: output };
        dialog.close();
      }, "image/webp", 0.9);
    });
    dialog.showModal();
  });
}

export function bindImageCrop(form, options) {
  const input = form.querySelector("input[type=file]");
  const picker = form.querySelector("[data-pick-photo]");
  const status = form.querySelector("[data-photo-status]");
  const submit = form.querySelector('button[type=submit]');
  let crop;
  const message = (text, error = false) => {
    status.textContent = text;
    status.classList.toggle("error", error);
  };
  picker.addEventListener("click", () => input.click());
  input.addEventListener("change", async () => {
    const file = input.files[0];
    input.value = "";
    if (!file) return;
    if (file.size > options.limit * MiB) {
      message(t(`Размер файла должен быть до ${options.limit} МБ.`, `The file must be ${options.limit} MB or smaller.`), true);
      return;
    }
    picker.disabled = submit.disabled = true;
    message(t("Открываю фото…", "Opening photo…"));
    let bitmap;
    try {
      if (file.type && !allowedTypes.has(file.type)) throw new Error();
      bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      if (!input.isConnected) return;
      const selection = await chooseCrop(bitmap, options);
      if (selection) {
        crop = selection.blob;
        const preview = form.querySelector(".image-preview");
        selection.preview.className = "image-preview";
        selection.preview.setAttribute("role", "img");
        selection.preview.setAttribute("aria-label", t("Обрезанное фото", "Cropped photo"));
        preview.replaceWith(selection.preview);
        const remove = form.querySelector('[name="remove_image"]');
        if (remove) remove.checked = false;
      }
      message(crop ? t("Фото готово к сохранению.", "Photo ready to save.") : "");
    } catch {
      message(t("Не удалось открыть фото. Выберите JPG, PNG или WebP.", "The photo could not be opened. Choose JPG, PNG or WebP."), true);
    } finally {
      bitmap?.close();
      picker.disabled = submit.disabled = false;
    }
  });
  return (data) => {
    if (crop && !data.has("remove_image")) {
      data.set("image", crop, crop.type === "image/webp" ? "photo.webp" : "photo.png");
    }
  };
}
