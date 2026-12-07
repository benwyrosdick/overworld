import { MAP_SIZES, MIN_MAP_SIZE, MAX_MAP_COLS, MAX_MAP_ROWS,
  MAX_MAP_NAME, MIN_MAP_SEED, MAX_MAP_SEED, randomMapSeed, validateNewMap } from "../convex/newMap.ts";

export function initNewMap(create, cleanError) {
  const button = document.getElementById("newMap");
  const dialog = document.getElementById("newMapDialog");
  const form = document.getElementById("newMapForm");
  const name = document.getElementById("newMapName");
  const sizes = document.getElementById("newMapSizes");
  const cols = document.getElementById("newMapCols");
  const rows = document.getElementById("newMapRows");
  const seed = document.getElementById("newMapSeed");
  const reroll = document.getElementById("rerollSeed");
  const error = document.getElementById("newMapError");
  const submit = document.getElementById("createMap");
  const cancel = document.getElementById("cancelNewMap");
  let busy = false;
  name.maxLength = MAX_MAP_NAME;
  cols.min = rows.min = MIN_MAP_SIZE;
  cols.max = MAX_MAP_COLS;
  rows.max = MAX_MAP_ROWS;
  seed.min = MIN_MAP_SEED;
  seed.max = MAX_MAP_SEED;
  for (const [i, size] of [...MAP_SIZES, { name: "Custom" }].entries()) {
    const label = document.createElement("label");
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "size";
    radio.value = i;
    radio.defaultChecked = i === 1;
    label.append(radio, size.name + (size.cols ? ` — ${size.cols} × ${size.rows} hexes` : ""));
    sizes.append(label);
  }
  const sync = () => {
    const custom = form.elements.size.value === "3";
    cols.disabled = rows.disabled = !custom || busy;
  };
  sizes.addEventListener("change", sync);
  reroll.addEventListener("click", () => {
    if (busy) return;
    seed.value = String(randomMapSeed());
  });
  button.disabled = !create;
  button.addEventListener("click", () => {
    form.reset();
    seed.value = String(randomMapSeed());
    error.textContent = "";
    sync();
    dialog.showModal();
  });
  cancel.addEventListener("click", () => dialog.close());
  dialog.addEventListener("cancel", e => { if (busy) e.preventDefault(); });
  form.addEventListener("submit", async e => {
    e.preventDefault();
    if (busy) return;
    error.textContent = "";
    try {
      const preset = MAP_SIZES[Number(form.elements.size.value)];
      const width = preset ? preset.cols : cols.valueAsNumber;
      const height = preset ? preset.rows : rows.valueAsNumber;
      const mapSeed = seed.valueAsNumber;
      const title = validateNewMap(name.value, width, height, mapSeed);
      busy = true;
      for (const el of form.elements) el.disabled = true;
      submit.textContent = "Creating…";
      await create({ name: title, cols: width, rows: height, seed: mapSeed });
      dialog.close();
    } catch (err) {
      error.textContent = cleanError(err);
    } finally {
      busy = false;
      for (const el of form.elements) el.disabled = false;
      submit.textContent = "Create";
      sync();
    }
  });
}
