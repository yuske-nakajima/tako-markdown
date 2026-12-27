import {
  COMMENT_LIMITS,
  IMAGE_EXTENSIONS,
  type ImageType,
  type Upload,
} from "../../comments.js";
import { messages } from "../language.js";
import { button, element } from "./dom.js";

/** 書きかけの文と画像。文書を切り替えても残す。 */
interface Draft {
  text: string;
  images: Upload[];
}
const drafts = new Map<string, Draft>();

const readImage = (file: File) =>
  new Promise<Upload>((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () =>
      resolve({
        name: file.name || "image",
        type: file.type as ImageType,
        data: String(reader.result).split(",")[1] ?? "",
      }),
    );
    reader.addEventListener("error", () => reject(reader.error));
    reader.readAsDataURL(file);
  });

export interface Composer {
  form: HTMLFormElement;
  focus(): void;
}

/**
 * コメントを書く欄。画像は、貼り付けるか選んで付ける。
 * @param key 書きかけの文を覚える名前
 * @param onSubmit 送れたら欄を空にする。誤りになったら、書いたものを残す
 */
export function createComposer(options: {
  key: string;
  placeholder: string;
  onSubmit: (text: string, images: Upload[]) => Promise<void>;
  onError: (error: unknown) => void;
  onNotice: (text: string) => void;
  onCancel?: () => void;
}): Composer {
  const draft = drafts.get(options.key) ?? { text: "", images: [] };
  drafts.set(options.key, draft);
  const area = element("textarea");
  area.value = draft.text;
  area.placeholder = options.placeholder;
  area.setAttribute("aria-label", options.placeholder);
  area.maxLength = COMMENT_LIMITS.body;
  area.rows = 2;
  const thumbnails = element("div", { className: "thumbnails" });
  const picker = element("input", { hidden: true });
  picker.type = "file";
  picker.multiple = true;
  picker.accept = Object.keys(IMAGE_EXTENSIONS).join(",");
  const submit = element("button", { className: "primary" }, messages.send);
  submit.type = "submit";
  let sending = false;

  const update = () => {
    submit.disabled =
      sending || (area.value.trim() === "" && draft.images.length === 0);
    thumbnails.hidden = draft.images.length === 0;
    thumbnails.replaceChildren(
      ...draft.images.map((image) => {
        const picture = element("img", { title: image.name });
        picture.alt = image.name;
        picture.src = `data:${image.type};base64,${image.data}`;
        return element(
          "span",
          {},
          picture,
          button(
            "×",
            () => {
              draft.images = draft.images.filter((item) => item !== image);
              update();
            },
            { name: messages.removeImage },
          ),
        );
      }),
    );
    // 書いた分だけ高くする。欄が隠れている間は高さが 0 になる
    area.style.height = "auto";
    if (area.scrollHeight > 0) area.style.height = `${area.scrollHeight + 2}px`;
  };
  const attach = async (files: File[]) => {
    const fitting = files.filter(
      ({ type, size }) =>
        type in IMAGE_EXTENSIONS && size <= COMMENT_LIMITS.imageBytes,
    );
    const added = await Promise.all(fitting.map(readImage));
    const room = COMMENT_LIMITS.images - draft.images.length;
    if (fitting.length < files.length || added.length > room)
      options.onNotice(messages.imageLimit);
    draft.images.push(...added.slice(0, Math.max(0, room)));
    update();
  };

  area.addEventListener("input", () => {
    draft.text = area.value;
    update();
  });
  area.addEventListener("paste", (event) => {
    const files = [...(event.clipboardData?.files ?? [])];
    if (files.length === 0) return;
    event.preventDefault();
    void attach(files).catch(options.onError);
  });
  picker.addEventListener("change", () => {
    void attach([...(picker.files ?? [])]).catch(options.onError);
    picker.value = "";
  });
  const form = element(
    "form",
    { className: "composer" },
    area,
    thumbnails,
    element(
      "div",
      { className: "actions" },
      button("🖼", () => picker.click(), { name: messages.attach }),
      picker,
      options.onCancel
        ? button(messages.cancel, () => {
            drafts.delete(options.key);
            options.onCancel?.();
          })
        : null,
      submit,
    ),
  );
  area.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      if (!submit.disabled) form.requestSubmit();
    }
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    sending = true;
    // 送る間に書き足したものを失わないようにする
    area.readOnly = true;
    update();
    options
      .onSubmit(area.value, draft.images)
      .then(() => {
        drafts.delete(options.key);
        draft.text = "";
        draft.images = [];
        area.value = "";
      }, options.onError)
      .finally(() => {
        drafts.set(options.key, draft);
        sending = false;
        area.readOnly = false;
        update();
      });
  });
  update();
  return {
    form,
    focus() {
      update();
      area.focus();
    },
  };
}
