// `/hike` is built once and read later, so anything relative to now is worked
// out here.
(() => {
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ["day", 86400],
    ["hour", 3600],
    ["minute", 60],
  ];
  const format = new Intl.RelativeTimeFormat("en-US", { numeric: "auto" });

  function update() {
    document
      .querySelectorAll<HTMLTimeElement>("time[data-relative]")
      .forEach((time) => {
        const seconds = (Date.now() - Date.parse(time.dateTime)) / 1000;
        const unit = units.find(([, length]) => seconds >= length);
        time.textContent = unit
          ? format.format(-Math.floor(seconds / unit[1]), unit[0])
          : "just now";
      });
  }

  update();
  setInterval(update, 60_000);

  // A dot on the map can link to a check-in that's folded away, in its day or
  // with the earlier ones.
  function reveal() {
    const target = document.getElementById(location.hash.slice(1));
    let details = target?.closest<HTMLDetailsElement>("details:not([open])");
    if (!target || !details) return;
    while (details) {
      details.open = true;
      details = target.closest<HTMLDetailsElement>("details:not([open])");
    }
    target.scrollIntoView();
  }

  // The mile and the height under the pointer, on the elevation chart.
  function trace(profile: HTMLElement) {
    const cursor = profile.querySelector<HTMLElement>(".cursor");
    const label = cursor?.querySelector("p");
    if (!cursor || !label) return;
    const points: [number, number, number][] = JSON.parse(
      profile.dataset.points ?? "[]",
    );
    const length = Number(profile.dataset.miles);

    profile.addEventListener("pointermove", (event) => {
      const box = profile.getBoundingClientRect();
      const across = Math.min(
        1,
        Math.max(0, (event.clientX - box.left) / box.width),
      );
      const mile = across * length;
      const found = points.findIndex(([at]) => at >= mile);
      const after = found < 0 ? points.length - 1 : found;
      const [end, start] = [points[after], points[Math.max(0, after - 1)]];
      if (!end || !start) return;
      const span = end[0] - start[0];
      const feet =
        start[2] + (end[2] - start[2]) * (span ? (mile - start[0]) / span : 0);
      cursor.hidden = false;
      cursor.style.left = `${across * 100}%`;
      cursor.style.setProperty("--shift", `${-across * 100}%`);
      label.textContent = `Mile ${mile.toLocaleString("en-US", { maximumFractionDigits: 0 })} · about ${(Math.round(feet / 100) * 100).toLocaleString("en-US")} ft`;
    });
    profile.addEventListener("pointerleave", () => {
      cursor.hidden = true;
    });
  }

  document.querySelectorAll<HTMLElement>(".hike .profile").forEach(trace);

  reveal();
  addEventListener("hashchange", reveal);
})();
