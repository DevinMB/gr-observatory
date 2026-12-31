// Virtualized Grand Rapids Skyline — Live Atmospheric, Solar, Aurora & Airspace Renderer
// Models the real downtown GR horizon looking east across the Grand River:
// River House · Plaza Towers · Amway Grand Plaza · JW Marriott · McKay Tower · Bridgewater · Blue Bridge

export class VirtualSkyline {
  constructor(canvas, onPinClick) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { colorSpace: 'display-p3' }) || canvas.getContext('2d');
    this.onPinClick = onPinClick;
    this.data = {
      telemetry: null,
      airspace: null,
      cameras: [],
    };
    this.particles = Array.from({ length: 72 }, () => ({
      x: Math.random(),
      y: Math.random(),
      r: 0.7 + Math.random() * 1.8,
      s: 0.25 + Math.random() * 0.85,
      drift: (Math.random() - 0.5) * 0.35,
    }));
    this.stars = Array.from({ length: 85 }, (_, i) => ({
      x: ((i * 73.137) % 100) / 100,
      y: ((i * 31.719) % 58) / 100,
      r: 0.5 + ((i * 19) % 10) / 10,
      tw: (i * 1.7) % 6.28,
    }));
    this.pinHits = [];
    this.hoveredPin = null;
    this.t = 0;

    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);
    this.canvas.addEventListener('mousemove', (e) => this.handleMove(e));
    this.canvas.addEventListener('mouseleave', () => {
      this.hoveredPin = null;
      this.canvas.style.cursor = 'default';
    });
    this.canvas.addEventListener('click', (e) => this.handleClick(e));

    this.resize();
    this.loop();
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(320, Math.round(rect.width));
    const h = Math.max(160, Math.round(rect.height));
    if (this.canvas.width !== w * dpr || this.canvas.height !== h * dpr) {
      this.canvas.width = w * dpr;
      this.canvas.height = h * dpr;
    }
    this.w = w;
    this.h = h;
    this.dpr = dpr;
  }

  update(partial) {
    Object.assign(this.data, partial);
  }

  getPinForCoords(x, y) {
    for (const p of this.pinHits) {
      const dx = x - p.x;
      const dy = y - p.y;
      if (dx * dx + dy * dy <= 196) return p;
    }
    return null;
  }

  handleMove(e) {
    const rect = this.canvas.getBoundingClientRect();
    const hit = this.getPinForCoords(e.clientX - rect.left, e.clientY - rect.top);
    this.hoveredPin = hit ? hit.id : null;
    this.canvas.style.cursor = hit ? 'pointer' : 'default';
  }

  handleClick(e) {
    const rect = this.canvas.getBoundingClientRect();
    const hit = this.getPinForCoords(e.clientX - rect.left, e.clientY - rect.top);
    if (hit && this.onPinClick) this.onPinClick(hit.camId, hit.label);
  }

  loop() {
    this.t += 0.016;
    this.draw();
    requestAnimationFrame(() => this.loop());
  }

  skyPalette(elevDeg, cloudPct, smokeFlag) {
    // Smooth dark-mode-calibrated sky gradients across real GR solar elevation
    const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
    let top, mid, hor;
    if (elevDeg <= -12) {
      // Deep obsidian night
      top = [3, 5, 11];
      mid = [7, 12, 24];
      hor = [13, 21, 38];
    } else if (elevDeg <= -3) {
      // Civil / Nautical twilight
      const k = clamp((elevDeg + 12) / 9, 0, 1);
      top = [4 + k * 9, 7 + k * 12, 16 + k * 24];
      mid = [11 + k * 22, 16 + k * 22, 32 + k * 34];
      hor = [20 + k * 56, 26 + k * 30, 44 + k * 28];
    } else if (elevDeg <= 9) {
      // Golden hour / sunrise / sunset
      const k = clamp((elevDeg + 3) / 12, 0, 1);
      top = [13 + k * 10, 21 + k * 24, 42 + k * 42];
      mid = [34 + k * 8, 38 + k * 28, 66 + k * 40];
      hor = [84 + k * 18, 56 + k * 24, 68 + k * 34];
    } else {
      // Daylight (restrained dark-glass observatory aesthetic)
      const k = clamp((elevDeg - 9) / 35, 0, 1);
      top = [10 + k * 8, 22 + k * 20, 46 + k * 36];
      mid = [18 + k * 14, 38 + k * 28, 72 + k * 42];
      hor = [36 + k * 22, 58 + k * 28, 86 + k * 34];
    }

    // Overcast desaturation
    const c = clamp((cloudPct ?? 40) / 100, 0, 1) * 0.45;
    const grey = (rgb) => {
      const avg = (rgb[0] + rgb[1] + rgb[2]) / 3;
      return rgb.map((v) => Math.round(v * (1 - c) + avg * c));
    };
    top = grey(top);
    mid = grey(mid);
    hor = grey(hor);

    if (smokeFlag) {
      hor = [Math.min(255, hor[0] + 45), Math.min(255, hor[1] + 18), Math.max(0, hor[2] - 12)];
    }
    return {
      top: `rgb(${top.join(',')})`,
      mid: `rgb(${mid.join(',')})`,
      hor: `rgb(${hor.join(',')})`,
    };
  }

  draw() {
    const { ctx, w, h, dpr } = this;
    ctx.save();
    ctx.scale(dpr, dpr);

    const tel = this.data.telemetry;
    const wx = tel?.weather || {};
    const metar = tel?.metar || {};
    const astro = tel?.astronomy || {};
    const aq = tel?.airQuality || {};
    const kp = tel?.spaceWeather?.kp ?? 0;
    const riverCfs = tel?.river?.flowCfs ?? 2500;
    const elev = astro.solarElevationDeg ?? 12;
    const cloudPct = wx.cloudCoverPct ?? 45;
    const tempF = wx.tempF ?? 32;
    const windMph = wx.windMph ?? 6;
    const visMi = wx.visibilityMi ?? 10;
    const wxStr = String(metar.wxString || '').toUpperCase();
    const isNight = elev < -2;
    const waterY = Math.round(h * 0.8);

    // 1. Sky Gradient
    const pal = this.skyPalette(elev, cloudPct, aq.smokeFlag);
    const sky = ctx.createLinearGradient(0, 0, 0, waterY);
    sky.addColorStop(0, pal.top);
    sky.addColorStop(0.58, pal.mid);
    sky.addColorStop(1, pal.hor);
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, waterY);

    // 2. Stars (visible at twilight/night, faded by clouds)
    const starVis = Math.max(0, Math.min(1, (-elev - 2) / 14)) * (1 - (cloudPct / 100) * 0.78);
    if (starVis > 0.03) {
      for (const s of this.stars) {
        const twinkle = 0.55 + 0.45 * Math.sin(this.t * 1.4 + s.tw);
        ctx.fillStyle = `rgba(235, 244, 255, ${(starVis * twinkle * 0.85).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(s.x * w, s.y * waterY, s.r, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 3. Aurora Curtain (live NOAA Kp >= 3.5 shimmer on northern horizon)
    if (kp >= 3.5 && elev < 4) {
      const aStrength = Math.min(0.65, (kp - 3.0) * 0.16) * (elev < -4 ? 1 : 0.45);
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      for (let i = 0; i < 7; i++) {
        const cx = w * (0.12 + i * 0.13) + Math.sin(this.t * 0.35 + i * 1.2) * 28;
        const bandH = waterY * (0.55 + 0.15 * Math.sin(this.t * 0.5 + i));
        const g = ctx.createLinearGradient(cx, waterY - bandH, cx, waterY);
        g.addColorStop(0, 'rgba(130, 80, 255, 0)');
        g.addColorStop(0.35, `rgba(120, 90, 255, ${(aStrength * 0.4).toFixed(3)})`);
        g.addColorStop(0.75, `rgba(48, 240, 145, ${(aStrength * 0.75).toFixed(3)})`);
        g.addColorStop(1, 'rgba(48, 240, 145, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.ellipse(cx, waterY * 0.52, w * 0.08, bandH * 0.55, 0.12 * Math.sin(this.t * 0.3 + i), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // 4. Sun or Moon Disc
    const az = astro.solarAzimuthDeg ?? 165;
    if (elev > -4) {
      const sx = w * Math.max(0.08, Math.min(0.92, (az - 65) / 230));
      const sy = waterY - Math.max(30, Math.min(waterY - 26, ((elev + 10) / 52) * (waterY - 24)));
      const glow = ctx.createRadialGradient(sx, sy, 2, sx, sy, 58);
      glow.addColorStop(0, elev < 7 ? 'rgba(255, 200, 130, 0.85)' : 'rgba(255, 244, 214, 0.75)');
      glow.addColorStop(0.35, elev < 7 ? 'rgba(255, 140, 80, 0.25)' : 'rgba(155, 205, 255, 0.2)');
      glow.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(sx, sy, 58, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = elev < 7 ? 'rgba(255, 218, 165, 0.92)' : 'rgba(255, 250, 238, 0.9)';
      ctx.beginPath();
      ctx.arc(sx, sy, 9.5, 0, Math.PI * 2);
      ctx.fill();
    } else {
      // Moon with phase shadow
      const mx = w * 0.78;
      const my = waterY * 0.28;
      const mr = 10;
      const illum = (astro.moonIllumPct ?? 50) / 100;
      const glow = ctx.createRadialGradient(mx, my, 2, mx, my, 38);
      glow.addColorStop(0, `rgba(210, 228, 255, ${(0.18 + illum * 0.25).toFixed(2)})`);
      glow.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(mx, my, 38, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = 'rgba(226, 236, 252, 0.92)';
      ctx.beginPath();
      ctx.arc(mx, my, mr, 0, Math.PI * 2);
      ctx.fill();
      if (illum < 0.95) {
        ctx.fillStyle = pal.top;
        ctx.beginPath();
        const offset = (illum - 0.5) * 2 * mr * 1.35;
        ctx.arc(mx + offset, my, mr * 0.98, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 5. Drifting Cloud Bands (driven by live cloudCoverPct)
    if (cloudPct > 10) {
      const nClouds = Math.max(2, Math.round((cloudPct / 100) * 9));
      const speed = 0.004 + (windMph / 100) * 0.02;
      for (let i = 0; i < nClouds; i++) {
        const cx = (((i * 0.19 + this.t * speed * (0.6 + (i % 3) * 0.25)) % 1.3) - 0.15) * w;
        const cy = waterY * (0.18 + (i % 4) * 0.13);
        const rw = 85 + (i % 3) * 48;
        const rh = 16 + (i % 2) * 10;
        const alpha = (cloudPct / 100) * (isNight ? 0.13 : 0.22);
        const cg = ctx.createRadialGradient(cx, cy, 4, cx, cy, rw);
        cg.addColorStop(0, `rgba(210, 224, 245, ${alpha.toFixed(3)})`);
        cg.addColorStop(1, 'rgba(210, 224, 245, 0)');
        ctx.fillStyle = cg;
        ctx.beginPath();
        ctx.ellipse(cx, cy, rw, rh, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 6. Live ADS-B Aircraft Silhouettes crossing the GR horizon
    const aircraft = (this.data.airspace?.aircraft || []).slice(0, 8);
    for (let i = 0; i < aircraft.length; i++) {
      const ac = aircraft[i];
      // Map lon [-86.2 .. -85.1] to x across skyline
      const normX = Math.max(0.04, Math.min(0.96, (ac.lon - -86.15) / 1.0));
      const alt = Math.max(800, Math.min(38000, ac.altFt ?? 12000));
      const normY = 0.12 + (1 - Math.log10(alt / 700) / 1.8) * 0.5;
      const ax = normX * w;
      const ay = Math.max(18, Math.min(waterY - 52, normY * waterY));
      const col = ac.isMil || ac.isEmergency ? '#ff453a' : ac.isLow ? '#ff9f0a' : '#7dd3fc';

      // Subtle contrail
      ctx.strokeStyle = ac.isLow ? 'rgba(255,159,10,0.22)' : 'rgba(180,220,255,0.16)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      const dir = (ac.track ?? 90) > 180 ? 1 : -1;
      ctx.moveTo(ax, ay);
      ctx.lineTo(ax + dir * 24, ay);
      ctx.stroke();

      // Blinking nav strobe
      const pulse = 0.45 + 0.55 * Math.sin(this.t * 4.5 + i * 2.1);
      ctx.fillStyle = col;
      ctx.globalAlpha = pulse;
      ctx.beginPath();
      ctx.arc(ax, ay, ac.isLow || ac.isMil ? 2.5 : 1.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    }

    // 7. Horizon Mist / Visibility Haze (BR / FG / Smoke)
    const mistAlpha = aq.smokeFlag
      ? 0.34
      : visMi < 5 || wxStr.includes('BR') || wxStr.includes('FG')
        ? 0.24
        : 0.08;
    const haze = ctx.createLinearGradient(0, waterY - 55, 0, waterY);
    haze.addColorStop(0, 'rgba(0,0,0,0)');
    haze.addColorStop(
      1,
      aq.smokeFlag
        ? `rgba(210, 145, 75, ${mistAlpha})`
        : `rgba(165, 192, 222, ${mistAlpha})`
    );
    ctx.fillStyle = haze;
    ctx.fillRect(0, waterY - 55, w, 55);

    // 8. Grand Rapids Downtown Architecture Silhouette
    this.drawGrandRapidsBuildings(ctx, w, waterY, isNight || elev < 4);

    // 9. Grand River Foreground + Animated Reflections (scaled to USGS cfs)
    const riverGrad = ctx.createLinearGradient(0, waterY, 0, h);
    riverGrad.addColorStop(0, '#090d16');
    riverGrad.addColorStop(1, '#030407');
    ctx.fillStyle = riverGrad;
    ctx.fillRect(0, waterY, w, h - waterY);

    // Subtle shimmer ripples along the Grand River
    const rippleSpeed = 0.7 + Math.min(2.2, riverCfs / 4500);
    ctx.lineWidth = 1;
    for (let r = 0; r < 14; r++) {
      const ry = waterY + 4 + (r / 14) * (h - waterY - 6);
      const rx = ((r * 137 + this.t * 14 * rippleSpeed) % (w + 120)) - 60;
      const rw = 26 + (r % 4) * 18;
      ctx.strokeStyle = `rgba(130, 185, 255, ${(0.04 + (r % 3) * 0.025).toFixed(3)})`;
      ctx.beginPath();
      ctx.moveTo(rx, ry);
      ctx.lineTo(rx + rw, ry);
      ctx.stroke();
    }

    // Blue Bridge reflection glow
    const bridgeX = w * 0.67;
    const bridgeW = w * 0.21;
    const brGlow = ctx.createLinearGradient(bridgeX, waterY, bridgeX, h);
    brGlow.addColorStop(0, 'rgba(56, 152, 255, 0.2)');
    brGlow.addColorStop(1, 'rgba(56, 152, 255, 0)');
    ctx.fillStyle = brGlow;
    ctx.fillRect(bridgeX, waterY + 1, bridgeW, h - waterY);

    // 10. Precipitation Particles (Snow / Rain when active)
    const hasSnow = wxStr.includes('SN') || ((wx.precipMm ?? 0) > 0 && tempF <= 33);
    const hasRain = !hasSnow && (wxStr.includes('RA') || wxStr.includes('DZ') || (wx.precipMm ?? 0) > 0.1);
    if (hasSnow || hasRain) {
      for (const p of this.particles) {
        p.y = (p.y + (hasSnow ? 0.0025 : 0.014) * p.s) % 1;
        p.x = (p.x + (hasSnow ? p.drift * 0.0025 : 0.001) + (windMph / 100) * 0.003 + 1) % 1;
        const px = p.x * w;
        const py = p.y * h;
        if (hasSnow) {
          ctx.fillStyle = 'rgba(235, 245, 255, 0.55)';
          ctx.beginPath();
          ctx.arc(px, py, p.r, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.strokeStyle = 'rgba(150, 200, 255, 0.35)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.lineTo(px + 2, py + 9);
          ctx.stroke();
        }
      }
    }

    // 11. Interactive Skyline Camera Pins
    this.drawCameraPins(ctx, w, waterY);

    ctx.restore();
  }

  drawGrandRapidsBuildings(ctx, w, baseY, lit) {
    const scaleH = baseY / 170;
    const S = (px) => px * scaleH;
    const fillMain = '#07090e';
    const fillBack = '#0d111a';
    const edge = 'rgba(255, 255, 255, 0.14)';

    // Background mid-rise silhouettes (west side & medical mile hill)
    const backBlocks = [
      [0.02, 26, 0.045], [0.07, 36, 0.05], [0.13, 30, 0.055], [0.22, 42, 0.05],
      [0.34, 48, 0.06], [0.47, 44, 0.055], [0.59, 38, 0.05], [0.76, 34, 0.055],
      [0.84, 42, 0.05], [0.91, 28, 0.06],
    ];
    ctx.fillStyle = fillBack;
    for (const [fx, bh, fw] of backBlocks) {
      ctx.fillRect(w * fx, baseY - S(bh), w * fw, S(bh));
    }

    // Iconic foreground GR Towers (xFrac, widthFrac, heightPx, style)
    const towers = [
      // 1. River House Condominiums (tallest slender GR tower)
      { x: 0.16, w: 0.036, h: 118, kind: 'riverhouse', label: 'River House' },
      // 2. Bridgewater / Varnum Place (broad stepped riverfront)
      { x: 0.215, w: 0.056, h: 72, kind: 'stepped', label: 'Bridgewater' },
      // 3. Plaza Towers (signature angled crown)
      { x: 0.295, w: 0.044, h: 108, kind: 'plaza', label: 'Plaza Towers' },
      // 4. Amway Grand Plaza (curved glass tower + historic Pantlind base)
      { x: 0.365, w: 0.046, h: 104, kind: 'amway', label: 'Amway Grand' },
      { x: 0.411, w: 0.042, h: 52, kind: 'pantlind', label: '' },
      // 5. JW Marriott (sleek glass monolith on the river)
      { x: 0.472, w: 0.048, h: 88, kind: 'jw', label: 'JW Marriott' },
      // 6. McKay Tower (Art Deco setbacks + iconic spire/beacon)
      { x: 0.542, w: 0.038, h: 92, kind: 'mckay', label: 'McKay Tower' },
      // 7. Fifth Third / Warner Building
      { x: 0.602, w: 0.044, h: 68, kind: 'modern', label: '' },
      // 8. Van Andel / Heartside / Medical Mile right rise
      { x: 0.875, w: 0.046, h: 62, kind: 'modern', label: '' },
    ];

    for (const b of towers) {
      const x = w * b.x;
      const bw = Math.max(18, w * b.w);
      const bh = S(b.h);
      const y = baseY - bh;

      ctx.fillStyle = fillMain;
      ctx.strokeStyle = edge;
      ctx.lineWidth = 1;

      if (b.kind === 'plaza') {
        // Angled crown
        ctx.beginPath();
        ctx.moveTo(x, baseY);
        ctx.lineTo(x, y + S(14));
        ctx.lineTo(x + bw * 0.68, y);
        ctx.lineTo(x + bw, y + S(8));
        ctx.lineTo(x + bw, baseY);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else if (b.kind === 'amway') {
        // Rounded glass crown
        ctx.beginPath();
        ctx.moveTo(x, baseY);
        ctx.lineTo(x, y + S(10));
        ctx.quadraticCurveTo(x + bw * 0.5, y - S(4), x + bw, y + S(10));
        ctx.lineTo(x + bw, baseY);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else if (b.kind === 'mckay') {
        // Classic Art Deco setback + beacon spire
        ctx.fillRect(x, y + S(18), bw, bh - S(18));
        ctx.strokeRect(x, y + S(18), bw, bh - S(18));
        ctx.fillRect(x + bw * 0.18, y + S(6), bw * 0.64, S(14));
        ctx.strokeRect(x + bw * 0.18, y + S(6), bw * 0.64, S(14));
        // Spire
        const sx = x + bw * 0.5;
        ctx.strokeStyle = 'rgba(200, 220, 255, 0.35)';
        ctx.beginPath();
        ctx.moveTo(sx, y + S(6));
        ctx.lineTo(sx, y - S(16));
        ctx.stroke();
        // Aviation red beacon on McKay spire
        const pulse = 0.4 + 0.6 * Math.sin(this.t * 2.2);
        ctx.fillStyle = `rgba(255, 69, 58, ${pulse.toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(sx, y - S(16), 2.1, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillRect(x, y, bw, bh);
        ctx.strokeRect(x, y, bw, bh);
      }

      // Subtle lit glass windows
      const cols = Math.max(2, Math.floor(bw / 8));
      const rows = Math.max(3, Math.floor(bh / 10));
      for (let r = 1; r < rows - 1; r++) {
        for (let c = 0; c < cols; c++) {
          const seed = Math.sin((b.x * 913 + r * 37 + c * 17) * 1.3);
          if (seed > (lit ? 0.15 : 0.68)) {
            const warm = seed > 0.72;
            ctx.fillStyle = warm
              ? `rgba(255, 214, 145, ${lit ? 0.34 : 0.11})`
              : `rgba(145, 205, 255, ${lit ? 0.24 : 0.1})`;
            ctx.fillRect(x + 4 + c * ((bw - 8) / cols), y + 10 + r * ((bh - 16) / rows), 3.2, 2.2);
          }
        }
      }
    }

    // Iconic Grand Rapids Blue Bridge (truss arch over the Grand River)
    const bx = w * 0.67;
    const bw = w * 0.21;
    const trussH = S(18);
    ctx.strokeStyle = 'rgba(64, 165, 255, 0.52)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(bx, baseY - 2);
    ctx.lineTo(bx + bw, baseY - 2);
    ctx.moveTo(bx + 10, baseY - trussH);
    ctx.lineTo(bx + bw - 10, baseY - trussH);
    ctx.moveTo(bx, baseY - 2);
    ctx.lineTo(bx + 10, baseY - trussH);
    ctx.moveTo(bx + bw, baseY - 2);
    ctx.lineTo(bx + bw - 10, baseY - trussH);
    const segs = 7;
    for (let i = 0; i < segs; i++) {
      const x1 = bx + 10 + (i / segs) * (bw - 20);
      const x2 = bx + 10 + ((i + 1) / segs) * (bw - 20);
      ctx.moveTo(x1, baseY - 2);
      ctx.lineTo(x1, baseY - trussH);
      ctx.moveTo(x1, baseY - 2);
      ctx.lineTo(x2, baseY - trussH);
    }
    ctx.stroke();

    // Riverbank hairline
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, baseY);
    ctx.lineTo(w, baseY);
    ctx.stroke();
  }

  drawCameraPins(ctx, w, baseY) {
    this.pinHits = [];
    const skyCams = (this.data.cameras || []).filter((c) => c.skyline).slice(0, 4);
    const slots = [0.18, 0.385, 0.56, 0.775];
    skyCams.forEach((cam, idx) => {
      const x = w * slots[idx];
      const y = baseY - 12;
      const isHover = this.hoveredPin === cam.id;
      this.pinHits.push({ id: cam.id, camId: cam.id, x, y, label: cam.title });

      ctx.fillStyle = isHover ? '#5ac8fa' : 'rgba(90, 200, 250, 0.8)';
      ctx.beginPath();
      ctx.arc(x, y, isHover ? 5.2 : 3.6, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = isHover ? 'rgba(255,255,255,0.9)' : 'rgba(90, 200, 250, 0.35)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(x, y, isHover ? 9 : 7, 0, Math.PI * 2);
      ctx.stroke();

      if (isHover) {
        const text = cam.title;
        ctx.font = '600 11px -apple-system, BlinkMacSystemFont, Inter, sans-serif';
        const tw = ctx.measureText(text).width + 16;
        const tx = Math.max(8, Math.min(w - tw - 8, x - tw / 2));
        const ty = y - 30;
        ctx.fillStyle = 'rgba(10, 12, 18, 0.92)';
        ctx.strokeStyle = 'rgba(90, 200, 250, 0.5)';
        ctx.beginPath();
        ctx.roundRect(tx, ty, tw, 22, 11);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#f5f5f7';
        ctx.fillText(text, tx + 8, ty + 14.5);
      }
    });
  }
}
