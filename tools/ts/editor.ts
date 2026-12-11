// Photo row editor. Local tool, served by `rake tools`; the page that loads
// this is tools/editor/index.html.
//
// Everything is wrapped in an IIFE because `module: "none"` puts every file in
// one global scope, and gallery.ts already owns names like `rowTemplate` and
// `PhotoRow`.
(() => {
  // Rows are laid out with equal `1fr` columns, so photos of different shapes
  // end up different heights. 97% of existing rows use a single aspect ratio;
  // the next closest cluster is 10% away, so 2% cleanly separates them.
  const RATIO_TOLERANCE = 1.02;

  // No existing row has ever held more than four.
  const MAX_PER_ROW = 4;

  const DRAG_THRESHOLD = 4;

  // Extra vertical slop around a gap so it can be hit without reflowing it.
  const GAP_HIT_MARGIN = 14;

  // On screen, the strip between two rows' photos is 22px at full size.
  const GAP_STRIP = 22;

  // A long post needs the view to follow the pointer while dragging.
  const AUTOSCROLL_EDGE = 90;
  const AUTOSCROLL_SPEED = 18;

  const UNDO_LIMIT = 50;

  interface Photo {
    name: string;
    url: string;
    width: number;
    height: number;
    ratio: number;
    // Kept so it can be written to IndexedDB; `url` dies with the page.
    file: Blob;
  }

  // What IndexedDB holds per photo: everything but the blob URL.
  interface StoredPhoto {
    name: string;
    width: number;
    height: number;
    blob: Blob;
  }

  interface SavedState {
    blocks: Block[];
    cover: string | null;
    undoStack: Snapshot[];
    redoStack: Snapshot[];
    zoom: number;
  }

  type Block =
    | { kind: "row"; photos: string[] }
    | { kind: "text"; markdown: string };

  type Target =
    | { kind: "cover"; via: "toolbar" | "cover" }
    | { kind: "gap"; before: Block | null }
    | { kind: "slot"; row: Block; neighbor: string; side: "left" | "right" }
    | { kind: "after"; row: Block }
    | null;

  // The cover lives outside `blocks`, so history has to carry both.
  interface Snapshot {
    blocks: Block[];
    cover: string | null;
  }

  interface Slot {
    row: Block;
    name: string;
    left: number;
    top: number;
    right: number;
    bottom: number;
  }

  interface GapRect {
    before: Block | null;
    left: number;
    top: number;
    right: number;
    bottom: number;
  }

  const photos = new Map<string, Photo>();
  let blocks: Block[] = [];
  let undoStack: Snapshot[] = [];
  let redoStack: Snapshot[] = [];
  let previewing = false;
  let zoom = 1;

  // Front matter, not a block: 44 of the 50 existing covers appear only as the
  // cover and never in the body, and lint:posts counts the front matter as a use.
  let cover: string | null = null;

  const $ = (id: string) => document.getElementById(id)!;
  const canvas = $("canvas");
  const dropzone = $("dropzone");
  const insertion = $("insertion");
  const proxy = $("proxy") as HTMLImageElement;

  // ---- Model ----

  const rowOf = (name: string): Block | null => {
    for (const block of blocks) {
      if (block.kind === "row" && block.photos.includes(name)) return block;
    }
    return null;
  };

  const isPlaced = (name: string): boolean =>
    cover === name || rowOf(name) !== null;

  // Every photo something could still show: the post itself, or a step undo
  // or redo can get back to. A removed photo stays loaded until nothing
  // refers to it, or undoing the removal would have nothing to draw.
  const referencedPhotos = (): Set<string> => {
    const names = new Set<string>();
    const add = (state: Snapshot) => {
      if (state.cover) names.add(state.cover);
      for (const block of state.blocks) {
        if (block.kind === "row") block.photos.forEach((n) => names.add(n));
      }
    };
    add({ blocks, cover });
    undoStack.forEach(add);
    redoStack.forEach(add);
    return names;
  };

  const placedCount = (): number =>
    blocks.reduce((n, b) => n + (b.kind === "row" ? b.photos.length : 0), 0) +
    (cover ? 1 : 0);

  const compareNames = (a: string, b: string) =>
    a.localeCompare(b, undefined, { numeric: true });

  const sameShape = (a: string, b: string): boolean => {
    const one = photos.get(a);
    const two = photos.get(b);
    if (!one || !two) return false;
    const spread =
      one.ratio > two.ratio ? one.ratio / two.ratio : two.ratio / one.ratio;
    return spread < RATIO_TOLERANCE;
  };

  const isHomogeneous = (names: string[]): boolean =>
    names.every((name) => sameShape(name, names[0]));

  const captureState = (): Snapshot => ({
    blocks: blocks.map((b) =>
      b.kind === "row" ? { kind: "row", photos: [...b.photos] } : { ...b },
    ),
    cover,
  });

  const restore = (state: Snapshot) => {
    blocks = state.blocks;
    cover = state.cover;
  };

  const snapshot = () => {
    undoStack.push(captureState());
    if (undoStack.length > UNDO_LIMIT) undoStack.shift();

    // A fresh edit invalidates anything that was undone.
    redoStack = [];
  };

  const undo = () => {
    const previous = undoStack.pop();
    if (!previous) return;

    redoStack.push(captureState());
    restore(previous);
    render();
  };

  const redo = () => {
    const next = redoStack.pop();
    if (!next) return;

    undoStack.push(captureState());
    restore(next);
    render();
  };

  // ---- Grouping ----

  // Split into runs that share an aspect ratio, then chunk each run. Landscape
  // photos get their own row; portraits pair or triple up. Both match what the
  // existing posts do, and any of it is one drag away from being changed.
  const group = (names: string[]): Block[] => {
    const out: Block[] = [];
    let index = 0;

    while (index < names.length) {
      let end = index + 1;
      while (end < names.length && sameShape(names[end], names[index]))
        end += 1;

      const run = names.slice(index, end);
      const photo = photos.get(run[0])!;
      const sizes =
        photo.ratio > 1 ? run.map(() => 1) : chunkPortrait(run.length);

      let taken = 0;
      for (const size of sizes) {
        out.push({ kind: "row", photos: run.slice(taken, taken + size) });
        taken += size;
      }

      index = end;
    }

    return out;
  };

  const chunkPortrait = (count: number): number[] => {
    const sizes: number[] = [];
    let left = count;

    while (left > 0) {
      if (left === 4) {
        sizes.push(2, 2);
        left = 0;
      } else if (left <= 3) {
        sizes.push(left);
        left = 0;
      } else {
        sizes.push(3);
        left -= 3;
      }
    }

    return sizes;
  };

  // ---- Rendering ----

  // A <photo-row> is write-only: connectedCallback empties its light DOM and is
  // not idempotent, so a row is never moved or mutated, only rebuilt.
  const buildRow = (names: string[]): HTMLElement => {
    const row = document.createElement("photo-row");

    // editor.css can't cross the shadow boundary, and WebKit will happily
    // start its own image drag on top of ours.
    const style = document.createElement("style");
    style.textContent =
      "img { -webkit-user-drag: none; -webkit-user-select: none; user-select: none; }";
    row.shadowRoot?.appendChild(style);

    for (const name of names) {
      const photo = photos.get(name)!;
      const img = document.createElement("img");
      img.src = photo.url;
      img.setAttribute("width", String(photo.width));
      img.setAttribute("height", String(photo.height));
      row.appendChild(img);
    }

    // Swallow the click that ends a drag so the lightbox doesn't open.
    row.addEventListener(
      "click",
      (event) => {
        if (dragMoved) {
          event.stopPropagation();
          event.preventDefault();
        }
      },
      true,
    );

    return row;
  };

  const gapElement = (before: Block | null): HTMLElement => {
    const gap = document.createElement("div");
    gap.className = "gap";
    (gap as unknown as { _before: Block | null })._before = before;
    return gap;
  };

  const addTextButton = (
    block: Block,
    where: "above" | "below",
  ): HTMLElement => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `add-text ${where}`;
    button.textContent = "+ Text";
    button.title = `Add a text block ${where} this one`;
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      snapshot();
      const at = blocks.indexOf(block);
      blocks.splice(where === "above" ? at : at + 1, 0, {
        kind: "text",
        markdown: "",
      });
      render();
    });
    return button;
  };

  const render = () => {
    // The rebuild momentarily empties the canvas, which would otherwise clamp
    // the scroll position to the top.
    const scroll = window.scrollY;
    canvas.textContent = "";

    if (previewing) {
      renderPreview();
    } else {
      renderEditor();
    }

    renderCover();
    $("total").textContent = String(placedCount());
    updateOutput();
    window.scrollTo(0, scroll);
    ($("undo") as HTMLButtonElement).disabled = undoStack.length === 0;
    ($("redo") as HTMLButtonElement).disabled = redoStack.length === 0;
    scheduleSave();
  };

  // `rake tools` renders this through the site's own Redcarpet setup, so the
  // preview can't drift from what Jekyll will produce.
  const rendered = new Map<string, string>();

  const renderMarkdown = async (markdown: string) => {
    const source = markdown.trim();
    if (!source || rendered.has(source)) return;

    try {
      const response = await fetch("/render", { method: "POST", body: source });
      if (!response.ok) throw new Error(String(response.status));
      rendered.set(source, await response.text());
    } catch {
      // Opened without the rake task, so fall back to paragraphs.
      const escaped = source
        .split(/\n\s*\n/)
        .filter((paragraph) => paragraph.trim())
        .map((paragraph) => {
          const p = document.createElement("p");
          p.textContent = paragraph.trim();
          return p.outerHTML;
        })
        .join("");
      rendered.set(source, escaped);
    }
  };

  // Deliberately no wrappers: the canvas ends up the same shape as a rendered
  // post, so base.css's own rules (`photo-row + p`, paragraph margins) apply
  // instead of being approximated.
  const renderPreview = () => {
    for (const block of blocks) {
      if (block.kind === "row") {
        canvas.appendChild(buildRow(block.photos));
        continue;
      }

      const html = rendered.get(block.markdown.trim());
      if (!html) continue;

      const template = document.createElement("template");
      template.innerHTML = html;
      canvas.appendChild(template.content);
    }
  };

  const renderEditor = () => {
    for (const block of blocks) {
      canvas.appendChild(gapElement(block));

      const wrapper = document.createElement("div");
      wrapper.className = "block";
      (wrapper as unknown as { _block: Block })._block = block;

      const handle = document.createElement("div");
      handle.className = "handle";
      handle.title = "Drag to move this block";
      wrapper.appendChild(handle);

      if (block.kind === "row") {
        if (!isHomogeneous(block.photos)) {
          wrapper.classList.add("mismatch");
          const badge = document.createElement("span");
          badge.className = "badge";
          badge.textContent = "mixed shapes";
          wrapper.appendChild(badge);
        }
        wrapper.appendChild(buildRow(block.photos));
      } else {
        const area = document.createElement("textarea");
        area.value = block.markdown;
        area.placeholder = "Markdown\u2026";
        area.addEventListener("input", () => {
          block.markdown = area.value;
          autosize(area);
          updateOutput();
          scheduleSave();
        });
        wrapper.appendChild(area);
      }

      wrapper.appendChild(addTextButton(block, "above"));
      wrapper.appendChild(addTextButton(block, "below"));

      canvas.appendChild(wrapper);
    }

    canvas.appendChild(gapElement(null));
    placePhotoButtons();

    // Needs to be in the document before scrollHeight means anything.
    canvas.querySelectorAll("textarea").forEach(autosize);
  };

  // Grow to fit the prose rather than making the author scroll a small box.
  const autosize = (area: HTMLTextAreaElement) => {
    area.style.height = "auto";
    area.style.height = `${area.scrollHeight}px`;
  };

  const renderCover = () => {
    const holder = $("cover");
    holder.textContent = "";
    holder.hidden = cover === null;
    if (!cover) return;

    const img = document.createElement("img");
    img.src = photos.get(cover)!.url;
    img.loading = "eager";
    holder.appendChild(img);

    if (previewing) return;

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "remove";
    remove.title = "Move the cover back into the post";
    remove.addEventListener("click", () => {
      snapshot();
      const name = cover!;
      cover = null;
      blocks.unshift({ kind: "row", photos: [name] });
      render();
    });
    holder.appendChild(remove);
  };

  // The photos live in a shadow root, so the remove controls are light-DOM
  // siblings measured into place rather than laid out with the grid.
  const placePhotoButtons = () => {
    for (const wrapper of Array.from(canvas.querySelectorAll(".block"))) {
      wrapper
        .querySelectorAll(".remove, .make-cover")
        .forEach((button) => button.remove());

      const block = (wrapper as unknown as { _block: Block })._block;
      if (block.kind !== "row") continue;

      const row = wrapper.querySelector("photo-row");
      if (!row || !row.shadowRoot) continue;

      // Rects are measured after the zoom transform but `left` and `top` are
      // laid out before it, so convert back. Each button is scaled up from its
      // top-right corner to stay full size, so pin that corner on screen: the
      // remove button 4px in from the photo's edge, the cover button 4px left
      // of it, both 6px down.
      const base = wrapper.getBoundingClientRect();
      Array.from(row.shadowRoot.querySelectorAll("img")).forEach(
        (img, index) => {
          const name = block.photos[index];
          if (!name) return;

          const rect = img.getBoundingClientRect();
          const button = (
            className: string,
            title: string,
            inset: number,
            action: () => void,
          ) => {
            const element = document.createElement("button");
            element.type = "button";
            element.className = className;
            element.title = title;
            element.style.left = `${(rect.right - base.left - inset) / zoom - 22}px`;
            element.style.top = `${(rect.top - base.top + 6) / zoom}px`;
            element.addEventListener("click", (event) => {
              event.stopPropagation();
              action();
            });
            wrapper.appendChild(element);
          };

          button("make-cover", `Make ${name} the cover`, 30, () =>
            makeCover(name),
          );
          button("remove", `Remove ${name} from the post`, 4, () => {
            snapshot();
            detach(name);
            render();
          });
        },
      );
    }
  };

  window.addEventListener("resize", () => placePhotoButtons());

  // ---- Zoom ----

  const main = document.querySelector("main")!;

  // A transform leaves the layout box full size, so without this the page
  // would keep scrolling through empty space below the shrunken content.
  const fitZoomedHeight = () => {
    main.style.marginBottom = `${-(1 - zoom) * main.offsetHeight}px`;
  };

  new ResizeObserver(fitZoomedHeight).observe(main);

  const setZoom = (next: number) => {
    if (next === zoom) return;

    // Keep whatever is in the middle of the window there, rather than letting
    // the content shrink or grow away from it toward the top.
    const top = main.offsetTop;
    const middle = window.scrollY + window.innerHeight / 2;
    const local = (middle - top) / zoom;

    zoom = next;
    document.body.style.setProperty("--zoom", String(zoom));
    fitZoomedHeight();
    placePhotoButtons();

    for (const button of Array.from($("zoom").querySelectorAll("button"))) {
      button.classList.toggle("on", Number(button.dataset.zoom) === zoom);
    }

    window.scrollTo(0, top + local * zoom - window.innerHeight / 2);
    scheduleSave();
  };

  $("zoom").addEventListener("click", (event) => {
    const button = (event.target as Element).closest("button");
    if (button) setZoom(Number(button.dataset.zoom));
  });

  // ---- Serialization ----

  const serialize = (): string => {
    const parts: string[] = [];
    let previousWasRow = false;

    if (cover) parts.push(`---\ncover_image: ${cover}\n---\n\n`);

    for (const block of blocks) {
      if (block.kind === "text") {
        const markdown = block.markdown.trim();
        if (!markdown) continue;
        if (parts.length && !previousWasFrontMatter()) parts.push("\n\n");
        parts.push(markdown);
        previousWasRow = false;
      } else {
        if (!block.photos.length) continue;
        if (parts.length && !previousWasFrontMatter()) {
          parts.push(previousWasRow ? "\n" : "\n\n");
        }
        const lines = block.photos.map((name) => `  <img src="${name}">`);
        parts.push(`<photo-row>\n${lines.join("\n")}\n</photo-row>`);
        previousWasRow = true;
      }
    }

    return parts.join("") + "\n";

    function previousWasFrontMatter() {
      return parts.length === 1 && parts[0].startsWith("---\n");
    }
  };

  const updateOutput = () => {
    ($("markup") as HTMLTextAreaElement).value = serialize();
  };

  // ---- Ingest ----

  const readDirectory = async (entry: any): Promise<File[]> => {
    const reader = entry.createReader();
    const files: File[] = [];

    // readEntries returns at most 100 at a time and has to be drained.
    for (;;) {
      const batch: any[] = await new Promise((resolve, reject) =>
        reader.readEntries(resolve, reject),
      );
      if (!batch.length) break;
      for (const child of batch) files.push(...(await readEntry(child)));
    }

    return files;
  };

  const readEntry = async (entry: any): Promise<File[]> => {
    if (entry.isDirectory) return readDirectory(entry);
    const file: File = await new Promise((resolve, reject) =>
      entry.file(resolve, reject),
    );
    return [file];
  };

  const measure = async (
    file: File,
  ): Promise<{ width: number; height: number }> => {
    if (typeof createImageBitmap === "function") {
      try {
        const bitmap = await createImageBitmap(file);
        const size = { width: bitmap.width, height: bitmap.height };
        bitmap.close();
        return size;
      } catch {
        // fall through to the <img> path
      }
    }

    const img = new Image();
    img.src = URL.createObjectURL(file);
    await img.decode();
    const size = { width: img.naturalWidth, height: img.naturalHeight };
    URL.revokeObjectURL(img.src);
    return size;
  };

  const ingest = async (files: File[]) => {
    const usable = files
      .filter(
        (file) =>
          /\.(jpe?g|png)$/i.test(file.name) && !file.name.startsWith("."),
      )
      .sort((a, b) => compareNames(a.name, b.name));

    if (!usable.length) {
      showError(
        `Found ${files.length} file${files.length === 1 ? "" : "s"}, but no JPEGs or PNGs.`,
      );
      return;
    }

    const existing = photos.size > 0;
    if (existing) snapshot();

    dropzone.classList.remove("over");
    dropzone.style.top = "";
    dropzone.hidden = true;
    $("progress").hidden = false;

    const added: string[] = [];
    let done = 0;

    for (const file of usable) {
      done += 1;
      $("progress-label").textContent =
        `Reading ${done} of ${usable.length}\u2026`;
      ($("bar") as HTMLElement).style.width =
        `${(done / usable.length) * 100}%`;

      // A photo removed earlier but still held for undo comes back without
      // being read again; one that's already in the post is skipped.
      if (photos.has(file.name)) {
        if (!isPlaced(file.name)) added.push(file.name);
        continue;
      }

      const size = await measure(file);
      added.push(file.name);
      photos.set(file.name, {
        name: file.name,
        url: URL.createObjectURL(file),
        width: size.width,
        height: size.height,
        ratio: size.width / size.height,
        file,
      });
    }

    storePhotos(added);

    $("progress").hidden = true;
    $("toolbar").hidden = false;
    $("output").hidden = false;

    if (existing) {
      // Adding to a post already in progress: append the new photos rather
      // than regrouping and throwing away the arrangement.
      blocks = blocks.concat(group(added.sort(compareNames)));
    } else {
      blocks = group([...photos.keys()].sort(compareNames));
      undoStack = [];
      redoStack = [];
    }

    render();
  };

  const showError = (message: string) => {
    const existing = dropzone.querySelector(".error");
    if (existing) existing.remove();
    const p = document.createElement("p");
    p.className = "error";
    p.textContent = message;
    dropzone.firstElementChild!.appendChild(p);
  };

  // ---- Dragging ----

  let dragName: string | null = null;
  let dragBlock: Block | null = null;
  let dragMoved = false;
  let startX = 0;
  let startY = 0;
  let slots: Slot[] = [];
  let gaps: GapRect[] = [];
  let target: Target = null;

  const pageRect = (element: Element) => {
    const rect = element.getBoundingClientRect();
    return {
      left: rect.left + window.scrollX,
      top: rect.top + window.scrollY,
      right: rect.right + window.scrollX,
      bottom: rect.bottom + window.scrollY,
    };
  };

  const measureTargets = () => {
    slots = [];
    gaps = [];

    for (const wrapper of Array.from(canvas.querySelectorAll(".block"))) {
      const block = (wrapper as unknown as { _block: Block })._block;
      if (block.kind !== "row") continue;

      const row = wrapper.querySelector("photo-row");
      if (!row || !row.shadowRoot) continue;

      const images = Array.from(row.shadowRoot.querySelectorAll("img"));
      images.forEach((img, index) => {
        slots.push({ row: block, name: block.photos[index], ...pageRect(img) });
      });
    }

    // Gaps are only 14px tall, which is a hard target. Grow the hit zone here
    // rather than in CSS -- resizing them on drag would reflow the page out
    // from under the pointer.
    for (const gap of Array.from(canvas.querySelectorAll(".gap"))) {
      const before = (gap as unknown as { _before: Block | null })._before;
      const rect = pageRect(gap);
      gaps.push({
        before,
        left: rect.left,
        right: rect.right,
        top: rect.top - GAP_HIT_MARGIN,
        bottom: rect.bottom + GAP_HIT_MARGIN,
      });
    }
  };

  const findTarget = (x: number, y: number): Target => {
    // Dropping on the toolbar makes it the cover; dropping on an existing
    // cover swaps with it.
    if (dragName !== null) {
      const bar = $("toolbar").getBoundingClientRect();
      if (y - window.scrollY <= bar.bottom) {
        return { kind: "cover", via: "toolbar" };
      }

      if (cover) {
        const box = pageRect($("cover"));
        if (y >= box.top && y <= box.bottom) {
          return { kind: "cover", via: "cover" };
        }
      }
    }

    // A whole block only ever lands between other blocks, so snap to the
    // nearest gap rather than asking the pointer to hit a 14px strip.
    if (dragBlock) {
      let best: GapRect | null = null;
      let bestDistance = Infinity;

      for (const gap of gaps) {
        const distance = Math.abs((gap.top + gap.bottom) / 2 - y);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = gap;
        }
      }

      return best ? { kind: "gap", before: best.before } : null;
    }

    // Zoomed out, the strip between rows shrinks with everything else and the
    // photos on either side win it. Give gaps back their full-size strip so
    // dropping between rows is as easy as it is at 100%.
    if (zoom < 1) {
      for (const gap of gaps) {
        if (Math.abs((gap.top + gap.bottom) / 2 - y) <= GAP_STRIP / 2) {
          return { kind: "gap", before: gap.before };
        }
      }
    }

    for (const slot of slots) {
      if (x < slot.left || x > slot.right || y < slot.top || y > slot.bottom) {
        continue;
      }

      const row = slot.row as { kind: "row"; photos: string[] };
      const alreadyHere = dragName !== null && row.photos.includes(dragName);
      if (row.photos.length >= MAX_PER_ROW && !alreadyHere) {
        return { kind: "after", row: slot.row };
      }

      const side = x < (slot.left + slot.right) / 2 ? "left" : "right";
      return { kind: "slot", row: slot.row, neighbor: slot.name, side };
    }

    for (const gap of gaps) {
      if (y >= gap.top && y <= gap.bottom)
        return { kind: "gap", before: gap.before };
    }

    return null;
  };

  const showInsertion = (found: Target) => {
    const via = found?.kind === "cover" ? found.via : null;
    $("toolbar").classList.toggle("target", via === "toolbar");
    $("cover").classList.toggle("target", via === "cover");

    if (!found || found.kind === "cover") {
      insertion.hidden = true;
      return;
    }

    insertion.hidden = false;
    insertion.textContent = "";
    insertion.classList.remove("warn");

    if (found.kind === "slot") {
      const slot = slots.find((s) => s.name === found.neighbor)!;
      const x = found.side === "left" ? slot.left : slot.right;
      insertion.style.left = `${x - window.scrollX - 1.5}px`;
      insertion.style.top = `${slot.top - window.scrollY}px`;
      insertion.style.width = "3px";
      insertion.style.height = `${slot.bottom - slot.top}px`;

      const row = found.row as { kind: "row"; photos: string[] };
      const candidate = row.photos
        .filter((n) => n !== dragName)
        .concat(dragName ? [dragName] : []);
      if (!isHomogeneous(candidate)) insertion.classList.add("warn");
      return;
    }

    const wrappers = Array.from(canvas.querySelectorAll(".block"));
    let rect: {
      left: number;
      top: number;
      right: number;
      bottom: number;
    } | null = null;

    if (found.kind === "after") {
      const wrapper = wrappers.find(
        (w) => (w as unknown as { _block: Block })._block === found.row,
      );
      if (wrapper) rect = pageRect(wrapper);
      if (rect) rect = { ...rect, top: rect.bottom };
    } else {
      const gap = gaps.find((g) => g.before === found.before);
      if (gap) {
        rect = {
          left: gap.left,
          right: gap.right,
          top: (gap.top + gap.bottom) / 2,
          bottom: 0,
        };
      }
    }

    if (!rect) {
      insertion.hidden = true;
      return;
    }

    insertion.style.left = `${rect.left - window.scrollX}px`;
    insertion.style.top = `${rect.top - window.scrollY - 1.5}px`;
    insertion.style.width = `${rect.right - rect.left}px`;
    insertion.style.height = "3px";

    if (found.kind === "after") {
      insertion.classList.add("warn");
      const pill = document.createElement("span");
      pill.className = "pill";
      pill.textContent = "row full — new row";
      insertion.appendChild(pill);
    }
  };

  // Page coordinates stay valid while scrolling, so targets don't need remeasuring.
  const autoscroll = (clientY: number) => {
    if (clientY < AUTOSCROLL_EDGE) {
      window.scrollBy(0, -AUTOSCROLL_SPEED);
    } else if (clientY > window.innerHeight - AUTOSCROLL_EDGE) {
      window.scrollBy(0, AUTOSCROLL_SPEED);
    }
  };

  const detach = (name: string) => {
    if (cover === name) {
      cover = null;
      return;
    }

    const row = rowOf(name);
    if (!row || row.kind !== "row") return;
    row.photos = row.photos.filter((n) => n !== name);
    if (!row.photos.length) blocks = blocks.filter((b) => b !== row);
  };

  // The cover is front matter, not part of the body, so the photo leaves the
  // page. Any previous cover takes the slot the new one came from.
  const makeCover = (name: string) => {
    if (cover === name) return;

    snapshot();
    const previous = cover;
    const row = rowOf(name);
    const at = row && row.kind === "row" ? row.photos.indexOf(name) : -1;

    if (previous !== null && row !== null && row.kind === "row" && at >= 0) {
      row.photos[at] = previous;
    } else {
      detach(name);
      if (previous !== null) {
        blocks.unshift({ kind: "row", photos: [previous] });
      }
    }

    // A first cover appears above everything, which would shove the photo
    // being worked on down the page. Keep the canvas where it was instead.
    const before = canvas.getBoundingClientRect().top;
    cover = name;
    render();
    window.scrollBy(0, canvas.getBoundingClientRect().top - before);
  };

  const applyDrop = (found: Target) => {
    if (!found) return;

    if (dragBlock) {
      if (found.kind !== "gap") return;

      const moving = dragBlock;

      // The gap directly above a block names that block, so this is a drop
      // back where it started -- not an instruction to move to the end.
      if (found.before === moving) return;

      const rest = blocks.filter((b) => b !== moving);
      const at = found.before ? rest.indexOf(found.before) : rest.length;
      if (at < 0) return;

      const next = [...rest];
      next.splice(at, 0, moving);

      // Dropping a block back where it started shouldn't cost an undo.
      if (next.every((block, index) => block === blocks[index])) return;

      snapshot();
      blocks = next;
      render();
      return;
    }

    const name = dragName!;

    // Dropping a photo onto itself is a no-op, not a reason to rebuild.
    if (found.kind === "slot" && found.neighbor === name) return;

    if (found.kind === "cover") {
      makeCover(name);
      return;
    }

    snapshot();

    if (found.kind === "gap") {
      // Resolve the destination before detaching. Detaching the last photo in
      // a row deletes that row, and if the gap named it -- which is exactly
      // what "directly above where it already is" means -- the later lookup
      // would miss and send the photo to the end of the post.
      const index = found.before ? blocks.indexOf(found.before) : blocks.length;
      const row = rowOf(name);
      const rowIndex = row ? blocks.indexOf(row) : -1;
      const alone =
        row !== null && row.kind === "row" && row.photos.length === 1;

      detach(name);

      // A removed row above the insertion point shifts everything below it up.
      let at = alone && rowIndex >= 0 && rowIndex < index ? index - 1 : index;
      if (at < 0 || at > blocks.length) at = blocks.length;

      blocks.splice(at, 0, { kind: "row", photos: [name] });
      render();
      return;
    }

    detach(name);

    if (found.kind === "after") {
      const at = blocks.indexOf(found.row);
      blocks.splice(at < 0 ? blocks.length : at + 1, 0, {
        kind: "row",
        photos: [name],
      });
    } else {
      const row = found.row as { kind: "row"; photos: string[] };
      if (!blocks.includes(found.row)) {
        blocks.push({ kind: "row", photos: [name] });
      } else {
        let at = row.photos.indexOf(found.neighbor);
        if (at < 0) at = row.photos.length - 1;
        row.photos.splice(found.side === "left" ? at : at + 1, 0, name);
      }
    }

    render();
  };

  const photoFromPath = (path: EventTarget[]): string | null => {
    for (const node of path) {
      if (!(node instanceof HTMLImageElement)) continue;

      // Dragging the cover moves it back into the post.
      if (cover !== null && node.parentElement === $("cover")) return cover;

      const root = node.getRootNode();
      if (!(root instanceof ShadowRoot)) continue;

      const wrapper = root.host.parentElement;
      if (!wrapper) continue;

      const block = (wrapper as unknown as { _block: Block })._block;
      if (!block || block.kind !== "row") continue;

      const images = Array.from(root.querySelectorAll("img"));
      const index = images.indexOf(node);
      if (index >= 0 && index < block.photos.length) return block.photos[index];
    }
    return null;
  };

  document.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    const path = event.composedPath();

    const handle = path.find(
      (n) => n instanceof HTMLElement && n.classList.contains("handle"),
    );

    if (handle) {
      dragBlock = (
        (handle as HTMLElement).parentElement as unknown as {
          _block: Block;
        }
      )._block;
      dragName = null;
    } else {
      const name = photoFromPath(path);
      if (!name) return;
      dragName = name;
      dragBlock = null;
    }

    // We're handling this gesture, so keep the browser from starting a text
    // selection or a native image drag alongside it.
    event.preventDefault();

    startX = event.clientX;
    startY = event.clientY;
    dragMoved = false;
  });

  canvas.addEventListener("dragstart", (event) => event.preventDefault());

  document.addEventListener("selectstart", (event) => {
    if (dragName !== null || dragBlock !== null) event.preventDefault();
  });

  document.addEventListener("pointermove", (event) => {
    if (dragName === null && dragBlock === null) return;

    if (!dragMoved) {
      if (
        Math.abs(event.clientX - startX) < DRAG_THRESHOLD &&
        Math.abs(event.clientY - startY) < DRAG_THRESHOLD
      ) {
        return;
      }
      dragMoved = true;
      document.body.classList.add("dragging");
      measureTargets();

      if (dragName) {
        proxy.src = photos.get(dragName)!.url;
        proxy.hidden = false;
      }
    }

    event.preventDefault();

    if (!proxy.hidden) {
      proxy.style.left = `${event.clientX}px`;
      proxy.style.top = `${event.clientY}px`;
    }

    autoscroll(event.clientY);

    target = findTarget(
      event.clientX + window.scrollX,
      event.clientY + window.scrollY,
    );
    showInsertion(target);
  });

  document.addEventListener("pointerup", () => {
    if (dragMoved) applyDrop(target);

    dragName = null;
    dragBlock = null;
    target = null;
    proxy.hidden = true;
    insertion.hidden = true;
    $("toolbar").classList.remove("target");
    $("cover").classList.remove("target");
    document.body.classList.remove("dragging");

    // Cleared after the click event that follows pointerup has been swallowed.
    setTimeout(() => {
      dragMoved = false;
    }, 0);
  });

  // ---- Folder drop ----

  // Once photos are placed the drop zone is out of the way, so bring it back
  // as an overlay while something is dragged in from outside.
  const showDropzone = () => {
    dropzone.hidden = false;
    dropzone.classList.add("over");

    // Leave the toolbar reachable once there is one.
    if (photos.size) {
      dropzone.style.top = `${$("toolbar").getBoundingClientRect().bottom}px`;
    }
  };

  const hideDropzone = () => {
    dropzone.classList.remove("over");

    if (photos.size) {
      dropzone.hidden = true;
      dropzone.style.top = "";
    }
  };

  // dragleave fires when crossing between child elements, so count the nesting
  // rather than hiding on the first one.
  let dragDepth = 0;

  document.addEventListener("dragenter", (event) => {
    event.preventDefault();
    dragDepth += 1;
    showDropzone();
  });

  document.addEventListener("dragover", (event) => event.preventDefault());

  document.addEventListener("dragleave", () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) hideDropzone();
  });

  document.addEventListener("drop", async (event) => {
    event.preventDefault();
    dragDepth = 0;
    hideDropzone();

    const transfer = (event as DragEvent).dataTransfer;
    if (!transfer) return;

    // Both of these have to be read synchronously; the transfer is emptied as
    // soon as this handler yields.
    const dropped = Array.from(transfer.files);
    const entries = Array.from(transfer.items)
      .map((item) => (item as any).webkitGetAsEntry?.())
      .filter(Boolean);

    const files: File[] = [];

    try {
      for (const entry of entries) files.push(...(await readEntry(entry)));
    } catch (error) {
      // Safari can refuse to walk a dropped directory; fall back below.
      console.error(error);
    }

    // A folder drop that yielded nothing usually means directory reading was
    // refused. The plain file list is the next best thing.
    if (!files.length) files.push(...dropped);

    if (!files.length) {
      showError(
        "Nothing could be read from that drop. Use “Choose folder…” instead — " +
          "some browsers won’t open a dropped folder from a local file.",
      );
      return;
    }

    await ingest(files);
  });

  // ---- Toolbar ----

  ($("picker") as HTMLInputElement).addEventListener("change", (event) => {
    const input = event.target as HTMLInputElement;
    ingest(Array.from(input.files ?? []));
  });

  const setPreviewing = async (on: boolean) => {
    const button = $("preview") as HTMLButtonElement;

    if (on) {
      button.disabled = true;
      await Promise.all(
        blocks
          .filter((block) => block.kind === "text")
          .map((block) =>
            renderMarkdown((block as { markdown: string }).markdown),
          ),
      );
      button.disabled = false;
    }

    previewing = on;
    document.body.classList.toggle("preview", on);
    button.textContent = on ? "Done" : "Preview";
    render();
  };

  $("preview").addEventListener("click", () => setPreviewing(!previewing));

  $("undo").addEventListener("click", undo);
  $("redo").addEventListener("click", redo);

  $("copy").addEventListener("click", () => {
    const button = $("copy") as HTMLButtonElement;
    const text = serialize();
    const flash = (label: string) => {
      button.textContent = label;
      setTimeout(() => {
        button.textContent = "Copy markup";
      }, 1500);
    };

    // Called straight from the click so Safari keeps the user gesture.
    const promise = navigator.clipboard?.writeText(text);
    if (promise) {
      promise.then(
        () => flash("Copied ✓"),
        () => legacyCopy(text, flash),
      );
      return;
    }

    legacyCopy(text, flash);
  });

  const legacyCopy = (text: string, flash: (label: string) => void) => {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.cssText = "position:fixed;left:-9999px;top:0";
    document.body.appendChild(area);
    area.select();
    area.setSelectionRange(0, text.length);

    let copied = false;
    try {
      copied = document.execCommand("copy");
    } catch {
      copied = false;
    }
    area.remove();

    if (copied) {
      flash("Copied ✓");
      return;
    }

    // Last resort: show the markup and let them copy it themselves.
    ($("output") as HTMLDetailsElement).open = true;
    const output = $("markup") as HTMLTextAreaElement;
    output.focus();
    output.select();
    flash("Press ⌘C");
  };

  // ---- Persistence ----

  // Photos (the files themselves, not blob URLs, which die with the page) and
  // the arrangement live in IndexedDB, so a reload picks up where it left off.
  // Photos are written once when they're added; the arrangement is small and
  // rewritten shortly after every change.
  const SAVE_DELAY = 250;
  const SCROLL_KEY = "photo-rows-scroll";

  let db: IDBDatabase | null = null;
  let saveTimer = 0;
  let writing = 0;

  const openDatabase = () =>
    new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("photo-rows", 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore("photos", { keyPath: "name" });
        request.result.createObjectStore("state");
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });

  // Counted so a reload mid-write can warn instead of silently losing it.
  const track = (tx: IDBTransaction) => {
    writing += 1;
    return new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(tx.error);
    })
      .catch((error) => console.error(error))
      .finally(() => {
        writing -= 1;
      });
  };

  const storePhotos = (names: string[]) => {
    if (!db || !names.length) return;

    const tx = db.transaction("photos", "readwrite");
    const store = tx.objectStore("photos");
    for (const name of names) {
      const photo = photos.get(name)!;
      const stored: StoredPhoto = {
        name,
        width: photo.width,
        height: photo.height,
        blob: photo.file,
      };
      store.put(stored);
    }
    track(tx);
  };

  const saveState = () => {
    clearTimeout(saveTimer);
    saveTimer = 0;
    if (!db) return;

    const tx = db.transaction(["state", "photos"], "readwrite");
    const state: SavedState = { blocks, cover, undoStack, redoStack, zoom };
    tx.objectStore("state").put(state, "current");

    // Let go of photos that were removed and have since fallen out of the
    // undo history, both here and in storage. This is also what empties the
    // store on Start over.
    const referenced = referencedPhotos();
    for (const [name, photo] of photos) {
      if (referenced.has(name)) continue;
      URL.revokeObjectURL(photo.url);
      photos.delete(name);
    }

    const store = tx.objectStore("photos");
    const keys = store.getAllKeys();
    keys.onsuccess = () => {
      for (const key of keys.result) {
        if (!photos.has(String(key))) store.delete(key);
      }
    };

    track(tx);
  };

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(saveState, SAVE_DELAY);
  }

  const restoreSaved = async (): Promise<boolean> => {
    try {
      db = await openDatabase();
    } catch (error) {
      // Without storage the editor still works; it just forgets on reload.
      console.error(error);
      return false;
    }

    const tx = db.transaction(["state", "photos"], "readonly");
    const stateRequest = tx.objectStore("state").get("current");
    const photosRequest = tx.objectStore("photos").getAll();
    await track(tx);

    const saved = stateRequest.result as SavedState | undefined;
    const stored = (photosRequest.result ?? []) as StoredPhoto[];
    if (!saved || !stored.length) return false;

    for (const photo of stored) {
      photos.set(photo.name, {
        name: photo.name,
        url: URL.createObjectURL(photo.blob),
        width: photo.width,
        height: photo.height,
        ratio: photo.width / photo.height,
        file: photo.blob,
      });
    }

    // If a photo write failed, drop its name rather than render a row that
    // points at nothing.
    const known = (block: Block): Block =>
      block.kind === "row"
        ? { kind: "row", photos: block.photos.filter((n) => photos.has(n)) }
        : block;
    const usable = (block: Block) =>
      block.kind === "text" || block.photos.length > 0;
    const clean = (list: Block[]) => list.map(known).filter(usable);

    blocks = clean(saved.blocks);
    cover = saved.cover && photos.has(saved.cover) ? saved.cover : null;
    undoStack = (saved.undoStack ?? []).map((s) => ({
      ...s,
      blocks: clean(s.blocks),
    }));
    redoStack = (saved.redoStack ?? []).map((s) => ({
      ...s,
      blocks: clean(s.blocks),
    }));

    $("toolbar").hidden = false;
    $("output").hidden = false;
    render();
    setZoom(saved.zoom ?? 1);

    const scroll = Number(sessionStorage.getItem(SCROLL_KEY));
    if (scroll) window.scrollTo(0, scroll);
    return true;
  };

  // The content arrives after an async read, too late for the browser's own
  // scroll restoration, so do it by hand.
  history.scrollRestoration = "manual";
  window.addEventListener("pagehide", () => {
    sessionStorage.setItem(SCROLL_KEY, String(window.scrollY));
  });

  // Saves are a moment behind each change. Only warn if one hasn't landed.
  window.addEventListener("beforeunload", (event) => {
    if (saveTimer) saveState();
    if (!writing) return;
    event.preventDefault();
    event.returnValue = "";
  });

  // Reloading used to be the way to start a new post, so this replaces it.
  $("reset").addEventListener("click", () => {
    const message =
      "Start over? This clears the photos and arrangement saved in this " +
      "browser. Your files aren\u2019t touched.";
    if (!confirm(message)) return;

    if (previewing) {
      previewing = false;
      document.body.classList.remove("preview");
      $("preview").textContent = "Preview";
    }

    for (const photo of photos.values()) URL.revokeObjectURL(photo.url);
    photos.clear();
    blocks = [];
    cover = null;
    undoStack = [];
    redoStack = [];
    setZoom(1);
    render();
    saveState();

    $("toolbar").hidden = true;
    $("output").hidden = true;
    dropzone.hidden = false;
    window.scrollTo(0, 0);
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && previewing) {
      setPreviewing(false);
      return;
    }

    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
      // Leave the textarea's own history alone while it has focus.
      if (document.activeElement instanceof HTMLTextAreaElement) return;

      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
    }
  });

  // gallery.js is a build product, so say so rather than rendering nothing.
  if (!customElements.get("photo-row")) {
    dropzone.firstElementChild!.innerHTML =
      '<h2>Build the site assets first</h2><p class="hint">Run <code>npm run build</code> in the repo root, then reload.</p>';
    dropzone.hidden = false;
  } else {
    // The drop zone starts hidden so a restored post doesn't flash it first.
    restoreSaved().then((restored) => {
      if (!restored) dropzone.hidden = false;
    });
  }
})();
