/* Renderização e edição em lote do Carimbo técnico */

import { state, emit, getActivePrancha, pushUndo, setDirty } from "./estado.js";
import { CARIMBO, PT_TO_MM, elSvg, buildFontStack, measureTextMM, wrapTextLinesReg } from "./utils.js";
import { resolveImgUrl } from "./api.js";

export function renderCarimbo(svgRoot, p, interactive = true) {
  const gCarimbo = svgRoot.querySelector("#layer-carimbo");
  gCarimbo.innerHTML = "";
  if (!p) return;

  const bgLogo = (state.projeto.logo && state.projeto.logo.bgColor) || "#545454";
  gCarimbo.appendChild(elSvg("rect", {
    x: CARIMBO.x, y: CARIMBO.y, width: CARIMBO.wLogo, height: CARIMBO.h, fill: bgLogo
  }));

  if (state.projeto.logo && state.projeto.logo.src) {
    gCarimbo.appendChild(elSvg("image", {
      href: resolveImgUrl(state.projeto.logo.src, "orig"),
      x: CARIMBO.x + 2, y: CARIMBO.y + 1.5, width: CARIMBO.wLogo - 4, height: CARIMBO.h - 3,
      preserveAspectRatio: "xMidYMid meet", "pointer-events": "none"
    }));
  } else {
    const lt = elSvg("text", {
      x: CARIMBO.x + CARIMBO.wLogo / 2, y: CARIMBO.y + CARIMBO.h / 2 + 1.2,
      "text-anchor": "middle", fill: "#cbd5e1",
      "font-family": "Arial, sans-serif", "font-size": 3.0, "pointer-events": "none"
    });
    lt.textContent = "LOGO (opcional)";
    gCarimbo.appendChild(lt);
  }

  const car = p.carimbo || {};
  const carFont = car.fontFamily || "Arial";
  const carStack = buildFontStack(carFont);
  const infoPt = Number(car.infoFontPt || 10.0);
  const infoMm = infoPt * PT_TO_MM;

  const xMid = CARIMBO.x + CARIMBO.wLogo;
  const midBox = elSvg("rect", {
    x: xMid, y: CARIMBO.y, width: CARIMBO.wMid, height: CARIMBO.h,
    fill: "#ffffff", stroke: "#000000", "stroke-width": 0.28, style: "cursor:pointer;"
  });
  if (interactive) {
    midBox.addEventListener("click", () => {
      emit("openAccordion", "prancha");
      document.getElementById("inp-ambiente")?.focus();
    });
  }
  gCarimbo.appendChild(midBox);

  const yCli = CARIMBO.y + 11.2;
  const yAmb = CARIMBO.y + 18.0;
  const cliLblW = measureTextMM("Cliente:", infoMm, false, carFont);
  const ambLblW = measureTextMM("Ambiente:", infoMm, false, carFont);

  const cliLbl = elSvg("text", {
    x: xMid + 3, y: yCli, fill: "#000000",
    "font-family": carStack, "font-size": infoMm, "text-decoration": "underline", "pointer-events": "none"
  });
  cliLbl.textContent = "Cliente:";
  gCarimbo.appendChild(cliLbl);

  const cliValX = xMid + 3 + cliLblW + 2.2;
  const cliVal = elSvg("text", {
    x: cliValX, y: yCli, fill: "#000000",
    "font-family": carStack, "font-size": infoMm, "pointer-events": "none"
  });
  cliVal.textContent = (wrapTextLinesReg(car.cliente || "", Math.max(20, (xMid + CARIMBO.wMid - 2.5) - cliValX), infoMm, false, carFont)[0] || "");
  gCarimbo.appendChild(cliVal);

  const ambLbl = elSvg("text", {
    x: xMid + 3, y: yAmb, fill: "#000000",
    "font-family": carStack, "font-size": infoMm, "text-decoration": "underline", "pointer-events": "none"
  });
  ambLbl.textContent = "Ambiente:";
  gCarimbo.appendChild(ambLbl);

  const ambValX = xMid + 3 + ambLblW + 2.2;
  const ambLines = wrapTextLinesReg(car.ambiente || "", Math.max(20, (xMid + CARIMBO.wMid - 2.5) - ambValX), infoMm, false, carFont).slice(0, 2);
  ambLines.forEach((aln, i) => {
    const t = elSvg("text", {
      x: ambValX, y: yAmb + i * (infoMm * 1.24), fill: "#000000",
      "font-family": carStack, "font-size": infoMm, "pointer-events": "none"
    });
    t.textContent = aln;
    gCarimbo.appendChild(t);
  });

  // Bloco OBS (10.5pt padrão, reduz suavemente só se exceder a caixa)
  const xObs = xMid + CARIMBO.wMid;
  const obsBox = elSvg("rect", {
    x: xObs, y: CARIMBO.y, width: CARIMBO.wObs, height: CARIMBO.h,
    fill: "#ffffff", stroke: "#000000", "stroke-width": 0.28, style: "cursor:pointer;"
  });
  if (interactive) {
    obsBox.addEventListener("click", () => {
      emit("openAccordion", "prancha");
      document.getElementById("inp-obs")?.focus();
    });
  }
  gCarimbo.appendChild(obsBox);

  const obsTxt = car.obs || "";
  let obsPt = Number(car.obsFontPt || 10.5);
  let obsMm = obsPt * PT_TO_MM;
  let obsLines = wrapTextLinesReg(obsTxt, CARIMBO.wObs - 5.0, obsMm, false, carFont);
  while (obsLines.length * (obsMm * 1.22) > CARIMBO.h - 4.0 && obsPt > 6.0) {
    obsPt = Math.max(6.0, obsPt - 0.35);
    obsMm = obsPt * PT_TO_MM;
    obsLines = wrapTextLinesReg(obsTxt, CARIMBO.wObs - 5.0, obsMm, false, carFont);
  }
  obsLines.forEach((oln, i) => {
    const t = elSvg("text", {
      x: xObs + 2.6, y: CARIMBO.y + 5.6 + i * (obsMm * 1.22), fill: "#000000",
      "font-family": carStack, "font-size": obsMm, "pointer-events": "none"
    });
    t.textContent = oln;
    gCarimbo.appendChild(t);
  });
}

export function updateCarimboProp(key, val) {
  const p = getActivePrancha();
  if (!p) return;
  p.carimbo = p.carimbo || {};
  p.carimbo[key] = val;
  if (key === "ambiente") {
    p.ambiente = val;
    emit("renderSidebar");
  }
  setDirty(true);
  emit("renderStage");
  if (key === "cliente") emit("statusChanged");
}

export function updateCarimboStyle(key, val) {
  const p = getActivePrancha();
  if (!p) return;
  p.carimbo = p.carimbo || {};
  if (key === "infoFontPt") p.carimbo[key] = Math.max(6, Math.min(18, val || 10));
  else if (key === "obsFontPt") p.carimbo[key] = Math.max(6, Math.min(16, val || 10.5));
  else p.carimbo[key] = val;
  setDirty(true);
  emit("renderStage");
}

export function updateLogoBg(hex) {
  state.projeto.logo = state.projeto.logo || { src: "", bgColor: "#545454" };
  state.projeto.logo.bgColor = hex;
  setDirty(true);
  emit("renderStage");
}

export function aplicarObsEmLote() {
  const p = getActivePrancha();
  if (!p) return;
  pushUndo();
  const amb = p.ambiente;
  const obs = p.carimbo?.obs || "";
  let n = 0;
  state.projeto.pranchas.forEach(item => {
    if (item.ambiente === amb) {
      item.carimbo = item.carimbo || {};
      item.carimbo.obs = obs;
      n++;
    }
  });
  emit("renderAll");
  emit("toast", { msg: `OBS aplicado em ${n} prancha(s) de "${amb}".`, type: "ok" });
}

export function aplicarClienteEmTodas() {
  const p = getActivePrancha();
  if (!p) return;
  pushUndo();
  const cli = p.carimbo?.cliente || "";
  state.projeto.cliente = cli;
  state.projeto.pranchas.forEach(item => {
    item.carimbo = item.carimbo || {};
    item.carimbo.cliente = cli;
  });
  emit("renderAll");
  emit("toast", { msg: `Cliente atualizado em todas as ${state.projeto.pranchas.length} pranchas.`, type: "ok" });
}

export function aplicarEstiloCarimboEmTodas() {
  const p = getActivePrancha();
  if (!p) return;
  pushUndo();
  const src = p.carimbo || {};
  const ff = src.fontFamily || "Arial";
  const infoPt = Number(src.infoFontPt || 10);
  const obsPt = Number(src.obsFontPt || 10.5);
  state.projeto.pranchas.forEach(item => {
    item.carimbo = item.carimbo || {};
    item.carimbo.fontFamily = ff;
    item.carimbo.infoFontPt = infoPt;
    item.carimbo.obsFontPt = obsPt;
  });
  emit("renderAll");
  emit("toast", {
    msg: `Estilo "${ff}" (${infoPt}pt / OBS ${obsPt}pt) aplicado em ${state.projeto.pranchas.length} pranchas.`,
    type: "ok"
  });
}
