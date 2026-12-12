(() => {
  if (typeof ResizeObserver !== "function" || typeof IntersectionObserver !== "function") return;
  // Paint decorative rings only. The small wordmark always uses its still SVG.
  document.querySelectorAll(".gold-orbit").forEach((orbit) => {
  const canvas = orbit.querySelector("canvas");
  const ctx = canvas?.getContext("2d");
  if (!ctx) return;

  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const fullTurn = 2 * Math.PI;
  const theme = document.documentElement;
  const loader = Boolean(orbit.closest("#halo-loading"));
  const frontLight = "#ffe6a0";
  const amberLight = "#e5a441";
  const paleLight = "#fff8e8";
  const compactLight = ["#814309", "#ab6118", "#d48329"];
  const compactMark = () => orbit.classList.contains("account-orbit");

  // Stable particle identities prevent flashes on resize or theme change.
  let seed = 13579;
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  const grains = Array.from({ length: 1250 }, (_, index) => ({
    angle: index * 2.399963,
    lane: (random() - random()) * 1.5,
    lift: (random() - random()) * 1.5,
    phase: random() * fullTurn,
    speed: 1.06 + random() * .8,
    size: .54 + random() ** 2.6 * 1.85,
    hue: index % 9 < 5 ? 0 : index % 9 < 8 ? 1 : 2,
  }));
  const motes = Array.from({ length: 148 }, (_, index) => ({
    offset: index / 148,
    angle: random() * fullTurn,
    duration: 1.6 + random() * 2,
    drift: (random() - .5) * 77,
    reach: 36 + random() * 112,
    size: .7 + random() ** 3 * 2.3,
    hue: index % 3,
  }));

  let width = 0;
  let height = 0;
  let orbitHeight = 0;
  let elapsed = 0;
  let lastFrame = 0;
  let frame = 0;
  let visible = false;
  let dark = false;

  // Project an oblique, gently precessing ring. Near-side particles appear
  // larger and brighter while the far side remains thin and recedes.
  function project(angle, time, lane = 0, lift = 0) {
    const depth = Math.sin(angle);
    const scale = 1 / (1 - depth * .13);
    const radius = width * (.397 + lane * .019);
    const roll = -.16 + Math.sin(time * .85) * .065;
    const inclination = .24 + Math.sin(time * .7) * .042;
    const x = Math.cos(angle) * radius * scale;
    const wave = Math.sin(angle * 2 - time * 2.35) * .055 + Math.sin(angle * 3 + time * 1.2) * .024;
    const y = orbitHeight * (inclination * depth + wave + lift * (.042 + .026 * Math.max(0, depth))) * scale;
    return [
      width * .5 + x * Math.cos(roll) - y * Math.sin(roll),
      orbitHeight * .49 + x * Math.sin(roll) + y * Math.cos(roll),
      (depth + 1) / 2,
      scale,
    ];
  }

  function moteSprite(stops) {
    const sprite = document.createElement("canvas");
    sprite.width = sprite.height = 48;
    const paint = sprite.getContext("2d");
    const gradient = paint.createRadialGradient(24, 24, 0, 24, 24, 24);
    for (const [offset, shade] of stops) gradient.addColorStop(offset, shade);
    paint.fillStyle = gradient;
    paint.fillRect(0, 0, 48, 48);
    return sprite;
  }
  const colors = [amberLight, frontLight, paleLight];
  const makeSprites = palette => palette.map(color => moteSprite([[0,color], [.22,color], [.48,color + "bd"], [1,color + "00"]]));
  const standardSprites = makeSprites(colors);
  const contrastSprites = makeSprites(compactLight);
  const bloom = moteSprite([[0,paleLight], [.14,frontLight + "ca"], [.4,amberLight + "4a"], [1,amberLight + "00"]]);
  function paint(sprite, x, y, radius, alpha) {
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
    ctx.drawImage(sprite, x - radius, y - radius, radius * 2, radius * 2);
  }

  function draw(time) {
    if (!width || !height) return;
    ctx.clearRect(0, 0, width, height);
    const compact = compactMark();
    const useContrast = (compact || orbit.dataset.position === "download") && !dark;
    const sprites = useContrast ? contrastSprites : standardSprites;
    const unit = width / 352;
    const count = Math.min(compact ? 146 : grains.length, Math.round(width * (loader ? 2.1 : 3.5)));
    const cascadeCount = compact ? 0 : Math.min(motes.length, Math.round(width * (loader ? .19 : .42)));
    const stream = time * 1.68;
    const highlights = [stream, stream + 2.3, stream - 1.82];

    function waveStrength(angle) {
      return Math.max(0, Math.cos(angle - stream), Math.cos(angle - stream - 2.3), Math.cos(angle - stream + 1.82)) ** 10;
    }

    // Soft, stretched concentrations lead the drifting points of light.
    for (let h = 0; !compact && h < highlights.length; h++) {
      for (let n = 0; n < 16; n++) {
        const angle = highlights[h] - n * .071;
        const [x, y, depth] = project(angle, time, Math.sin(n * .24) * .33);
        paint(bloom, x, y, (31 - n * .78) * unit,
          (1 - n / 16) * (.13 + depth * .19) * (dark ? 1.06 : .73));
      }
    }

    // Paint rear and front separately so the overlapping energy strands read
    // more like a deep ribbon and less like a flat outline.
    for (const near of [false, true]) {
      for (let strand = -1; strand <= 1; strand++) {
        const segments = compact ? 24 : 48;
        for (let i = 0; i < segments; i++) {
          const a = (near ? 0 : Math.PI) + i * Math.PI / segments;
          const b = a + Math.PI / segments;
          const lift = Math.sin(a * 2.4 - time * 2 + strand) * .31 + strand * .32;
          const [x, y, depth] = project(a, time, strand * .33, lift);
          const [ex, ey] = project(b, time, strand * .33, lift);
          const surge = waveStrength(a);
          ctx.globalAlpha = compact ? (.35 + surge * .46) * (.65 + depth * .35)
            : (.09 + surge * .33) * (.4 + depth * .6);
          ctx.strokeStyle = useContrast ? compactLight[0] : dark || loader ? frontLight : amberLight;
          ctx.lineWidth = Math.max(compact ? .85 : .48, unit * (.56 + depth * .75));
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(ex, ey);
          ctx.stroke();
        }
      }
      for (let i = 0; i < count; i++) {
        const grain = grains[i];
        const angle = grain.angle + time * grain.speed;
        if ((Math.sin(angle) >= 0) !== near) continue;
        const ripple = Math.sin(grain.phase + angle * 2 + time * 2.7);
        const surge = waveStrength(angle);
        const [x, y, depth, perspective] = project(angle, time,
          grain.lane * (.8 + surge * .48), grain.lift + ripple * .34);
        const size = Math.max(.62, grain.size * unit * perspective * (.77 + depth * .58 + surge * .39));
        const alpha = (compact ? .24 + depth * .32 + surge * .35 : .18 + depth * .29 + surge * .31)
          * (.82 + ripple * .17);
        paint(sprites[grain.hue], x, y, size, alpha);
      }
    }

    for (let i = 0; i < cascadeCount; i++) {
      const mote = motes[i];
      const progress = (time / mote.duration + mote.offset) % 1;
      const birth = time - progress * mote.duration;
      const [startX, startY, depth] = project(mote.angle + birth * 1.68, birth);
      const x = startX + unit * (mote.drift * progress + Math.sin(progress * 5.8 + mote.angle) * 18 * progress);
      const y = startY + mote.reach * Math.max(.68, unit) * (.42 * progress + .58 * progress ** 1.6);
      const opacity = Math.min(1, progress * 9) * (1 - progress) ** 2.15 * (.43 + depth * .57);
      const size = Math.max(.63, mote.size * unit);
      if (mote.size > 1.35) paint(bloom, x, y, size * 4.2, opacity * .55);
      paint(sprites[mote.hue], x, y, size, opacity);
    }
    ctx.globalAlpha = 1;
  }

  function tick(now) {
    frame = 0;
    if (compactMark() && lastFrame && now - lastFrame < 31) {
      update();
      return;
    }
    if (lastFrame) elapsed += Math.min(.05, (now - lastFrame) / 1000);
    lastFrame = now;
    draw(elapsed);
    update();
  }

  function update() {
    const splash = document.querySelector("#halo-loading");
    const splashActive = theme.classList.contains("show-halo-loading") && splash && !splash.classList.contains("is-ready");
    const onScreen = visible || orbit.classList.contains("home-halo-travel");
    const running = orbit.isConnected && onScreen && orbit.dataset.docked !== "true" && !document.hidden && !motion.matches
      && (!splashActive || orbit.closest("#halo-loading"));
    if (running && !frame) frame = requestAnimationFrame(tick);
    if (!running) {
      cancelAnimationFrame(frame);
      frame = lastFrame = 0;
      if (onScreen && !document.hidden && motion.matches) draw(2.5);
    }
  }

  function resize() {
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    orbitHeight = orbit.clientHeight;
    const pixelRatio = Math.min(1.75, devicePixelRatio || 1);
    canvas.width = Math.round(width * pixelRatio);
    canvas.height = Math.round(height * pixelRatio);
    ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    draw(motion.matches ? 2.5 : elapsed);
    if (width && height) orbit.classList.add("is-drawn");
  }

  function updateTheme() {
    dark = theme.dataset.theme === "dark";
    if (visible) draw(motion.matches ? 2.5 : elapsed);
  }

  new ResizeObserver(resize).observe(orbit);
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    update();
  }).observe(orbit);
  new MutationObserver(updateTheme).observe(theme, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  orbit.addEventListener("halo:dock-change", update);
  motion.addEventListener("change", update);
  document.addEventListener("visibilitychange", update);
  document.addEventListener("halo:loader-hidden", update);
  updateTheme();
  resize();
  });
})();
