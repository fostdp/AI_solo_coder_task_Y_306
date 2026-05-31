const STAGES = {
  DRYING: '干燥',
  PRE_CARBONIZATION: '预热解',
  CARBONIZATION: '热解',
  CALCINATION: '煅烧',
  ASHING: '灰化',
  COMPLETED: '完成'
};

const ASHING_THRESHOLD = 600;
const GAS_CONSTANT = 8.314;

class TimeSeriesStorage {
  constructor(maxPoints = 500) {
    this.dataPoints = [];
    this.maxPoints = maxPoints;
  }

  addPoint(time, data) {
    this.dataPoints.push({ timestamp: time, ...data });
    if (this.dataPoints.length > this.maxPoints) {
      this.dataPoints.shift();
    }
  }

  getAll() { return [...this.dataPoints]; }
  getLast() { return this.dataPoints.length > 0 ? this.dataPoints[this.dataPoints.length - 1] : null; }
  clear() { this.dataPoints = []; }
}

class HeatTransferModule {
  constructor() {
    this.surfaceTemp = 25;
    this.coreTemp = 25;
    this.avgTemp = 25;
  }
  update(kilnTemp, dt) {
    const h = 25, density = 400, cp = 1500, radius = 0.05, k = 0.15;
    this.surfaceTemp = Math.min(kilnTemp, this.surfaceTemp + h * (kilnTemp - this.surfaceTemp) * dt / (density * cp * radius));
    this.coreTemp = Math.min(this.surfaceTemp, this.coreTemp + k * (this.surfaceTemp - this.coreTemp) * dt / (density * cp * radius * radius / 4));
    this.avgTemp = 0.6 * this.surfaceTemp + 0.4 * this.coreTemp;
    return { surfaceTemp: this.surfaceTemp, coreTemp: this.coreTemp, avgTemp: this.avgTemp, temperatureGradient: this.surfaceTemp - this.coreTemp };
  }
  reset() { this.surfaceTemp = this.coreTemp = this.avgTemp = 25; }
  getState() { return { surfaceTemp: this.surfaceTemp, coreTemp: this.coreTemp, avgTemp: this.avgTemp }; }
}

class PyrolysisModule {
  constructor() {
    this.progress = { hemicellulose: 0, cellulose: 0, lignin: 0 };
    this.gasReleaseRate = 0;
    this.overallProgress = 0;
  }
  getArrheniusRate(temp, Ea, A) { if (temp < 80) return 0; return A * Math.exp(-Ea / (GAS_CONSTANT * (temp + 273.15))); }
  update(woodTemp, dt) {
    const rates = {
      hemicellulose: this.getArrheniusRate(woodTemp, 30000, 0.3),
      cellulose: this.getArrheniusRate(woodTemp, 40000, 0.5),
      lignin: this.getArrheniusRate(woodTemp, 50000, 2.0)
    };
    this.progress.hemicellulose = Math.min(1, this.progress.hemicellulose + rates.hemicellulose * dt);
    this.progress.cellulose = Math.min(1, this.progress.cellulose + rates.cellulose * dt);
    this.progress.lignin = Math.min(1, this.progress.lignin + rates.lignin * dt);
    this.gasReleaseRate = rates.hemicellulose * 0.4 + rates.cellulose * 0.5 + rates.lignin * 0.3;
    this.overallProgress = (this.progress.hemicellulose + this.progress.cellulose + this.progress.lignin) / 3;
    return { reactionProgress: { ...this.progress }, gasReleaseRate: this.gasReleaseRate, overallProgress: this.overallProgress };
  }
  reset() { this.progress = { hemicellulose: 0, cellulose: 0, lignin: 0 }; this.gasReleaseRate = 0; this.overallProgress = 0; }
  getState() { return { reactionProgress: { ...this.progress }, overallProgress: this.overallProgress }; }
}

class AshingModule {
  constructor() {
    this.ashLayerThickness = 0;
    this.ashingStart = false;
  }
  update(kilnTemp, pyroProgress, dt) {
    if (kilnTemp > ASHING_THRESHOLD && pyroProgress > 0.5) {
      this.ashingStart = true;
      const excess = kilnTemp - ASHING_THRESHOLD;
      this.ashLayerThickness = Math.min(1, this.ashLayerThickness + Math.pow(excess / 200, 1.5) * 0.001 * dt);
    }
    return { ashingStart: this.ashingStart, ashLayerThickness: this.ashLayerThickness, ashingFactor: this.ashLayerThickness * 0.6 };
  }
  reset() { this.ashLayerThickness = 0; this.ashingStart = false; }
  getState() { return { ashingStart: this.ashingStart, ashLayerThickness: this.ashLayerThickness, ashingFactor: this.ashLayerThickness * 0.6 }; }
}

class AncientFuelFramework {
  constructor(options = {}) {
    this.options = { initialMoisture: 20, ...options };
    this.heatTransfer = new HeatTransferModule();
    this.pyrolysis = new PyrolysisModule();
    this.ashing = new AshingModule();
    this.history = new TimeSeriesStorage();
    this.elapsedTime = 0;
    this.carbonizationTime = 120;
    this.kilnTemp = 400;
    this.state = { charYield: 0, fixedCarbon: 20, volatileMatter: 60, ashContent: 3, stage: STAGES.DRYING };
  }

  calculateReactionCompleteness(time, temp) {
    const tau = 90 * (1 - Math.max(0, Math.min(1, (temp - 200) / 400)) * 0.6);
    return Math.min(1, 1 - Math.exp(-time / tau));
  }

  step(dt, kilnTemp = null, carbonizationTime = null) {
    if (kilnTemp !== null) this.kilnTemp = kilnTemp;
    if (carbonizationTime !== null) this.carbonizationTime = carbonizationTime;
    this.elapsedTime += dt;

    const heat = this.heatTransfer.update(this.kilnTemp, dt);
    const pyro = this.pyrolysis.update(heat.avgTemp, dt);
    const ash = this.ashing.update(this.kilnTemp, pyro.overallProgress, dt);

    const completeness = this.calculateReactionCompleteness(this.carbonizationTime, this.kilnTemp);
    const effectiveProgress = pyro.overallProgress * completeness;
    const tempFactor = Math.max(0, Math.min(1, (this.kilnTemp - 150) / 350));

    let charYield = (35 - tempFactor * 7) * effectiveProgress + Math.max(0, 1 - effectiveProgress) * 0.3 * (100 - this.options.initialMoisture - 40);
    charYield *= (1 - ash.ashingFactor);
    charYield = Math.max(5, Math.min(40, charYield));

    const progressFactor = Math.pow(Math.min(1, pyro.overallProgress), 0.7);
    let vm = Math.max(5, 40 * (1 - progressFactor) * (1 - tempFactor * 0.5));
    let ashContent = 3 + tempFactor * 2;
    if (this.kilnTemp > ASHING_THRESHOLD) {
      const bonus = Math.pow((this.kilnTemp - ASHING_THRESHOLD) / 200, 1.3) * 10;
      ashContent = Math.min(40, ashContent + bonus);
      vm = Math.max(2, vm - bonus * 0.3);
    }
    const fc = Math.max(20, Math.min(95, 100 - vm - ashContent));

    this.state = { charYield, fixedCarbon: fc, volatileMatter: vm, ashContent, calorificValue: 29 + fc * 0.33 + vm * 0.15 - ashContent * 0.25, reactionCompleteness: completeness * 100, ashingFactor: ash.ashingFactor * 100 };

    const totalTime = Math.max(60, this.carbonizationTime * 60);
    const stageProgress = Math.min(1, this.elapsedTime / totalTime);
    this.state.stage = pyro.overallProgress >= 0.95 ? STAGES.COMPLETED : 
      ash.ashingStart && this.kilnTemp > ASHING_THRESHOLD ? STAGES.ASHING :
      heat.avgTemp < 100 ? STAGES.DRYING :
      heat.avgTemp < 200 || pyro.overallProgress < 0.2 ? STAGES.PRE_CARBONIZATION :
      heat.avgTemp < 400 || pyro.overallProgress < 0.7 ? STAGES.CARBONIZATION : STAGES.CALCINATION;

    this.history.addPoint(this.elapsedTime, {
      ...heat, ...pyro, ...ash, ...this.state,
      progress: stageProgress, kilnTemp: this.kilnTemp
    });
    return this.getState();
  }

  getState() { return { timestamp: this.elapsedTime, char: this.state, heatTransfer: this.heatTransfer.getState(), pyrolysis: this.pyrolysis.getState(), ashing: this.ashing.getState(), progress: Math.min(1, this.elapsedTime / Math.max(60, this.carbonizationTime * 60)) }; }
  getTimeSeries() { return this.history.getAll(); }
  reset() { this.elapsedTime = 0; this.heatTransfer.reset(); this.pyrolysis.reset(); this.ashing.reset(); this.history.clear(); }
}

class TimeSeriesChart {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.width = canvas.width;
    this.height = canvas.height;
    this.padding = { top: 20, right: 20, bottom: 30, left: 50 };
    this.colors = { charYield: '#e74c3c', fixedCarbon: '#3498db', woodTemp: '#f39c12' };
  }

  render(data) {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.width, this.height);
    
    if (data.length < 2) {
      ctx.fillStyle = '#95a5a6';
      ctx.font = '14px Arial';
      ctx.textAlign = 'center';
      ctx.fillText('等待数据...', this.width / 2, this.height / 2);
      return;
    }

    const plotWidth = this.width - this.padding.left - this.padding.right;
    const plotHeight = this.height - this.padding.top - this.padding.bottom;
    
    const maxTime = Math.max(...data.map(d => d.timestamp)) || 1;
    
    ctx.strokeStyle = '#e0e0e0';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 5; i++) {
      const y = this.padding.top + (plotHeight / 5) * i;
      ctx.beginPath();
      ctx.moveTo(this.padding.left, y);
      ctx.lineTo(this.width - this.padding.right, y);
      ctx.stroke();
    }
    
    const drawLine = (key, maxValue, color) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      data.forEach((d, i) => {
        const x = this.padding.left + (d.timestamp / maxTime) * plotWidth;
        const y = this.padding.top + plotHeight - (d[key] / maxValue) * plotHeight;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    };

    drawLine('charYield', 40, this.colors.charYield);
    drawLine('fixedCarbon', 100, this.colors.fixedCarbon);
    drawLine('avgTemp', 800, this.colors.woodTemp);
    
    ctx.fillStyle = '#7f8c8d';
    ctx.font = '10px Arial';
    ctx.textAlign = 'right';
    [0, 20, 40].forEach(v => {
      const y = this.padding.top + plotHeight - (v / 40) * plotHeight;
      ctx.fillText(v + '%', this.padding.left - 5, y + 3);
    });
    
    ctx.textAlign = 'center';
    ctx.fillText('时间 (s)', this.width / 2, this.height - 8);
  }
}

class AnalysisChart {
  constructor(canvas, xLabel, yLabel, colors = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.width = canvas.width;
    this.height = canvas.height;
    this.padding = { top: 15, right: 10, bottom: 25, left: 38 };
    this.xLabel = xLabel;
    this.yLabel = yLabel;
    this.colors = {
      charYield: '#e74c3c',
      fixedCarbon: '#3498db',
      ashContent: '#95a5a6',
      ...colors
    };
  }

  render(xAxis, dataSeries, seriesConfigs) {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.width, this.height);
    
    if (!xAxis || xAxis.length < 2) {
      ctx.fillStyle = '#95a5a6';
      ctx.font = '12px Arial';
      ctx.textAlign = 'center';
      ctx.fillText('点击"分析"按钮生成曲线', this.width / 2, this.height / 2);
      return;
    }

    const plotWidth = this.width - this.padding.left - this.padding.right;
    const plotHeight = this.height - this.padding.top - this.padding.bottom;
    
    const allValues = seriesConfigs.flatMap(c => dataSeries[c.key] || []);
    const maxY = Math.max(...allValues, 1) * 1.1;
    const minX = Math.min(...xAxis);
    const maxX = Math.max(...xAxis);
    const xRange = maxX - minX || 1;
    
    ctx.strokeStyle = 'rgba(255,255,255,0.1)';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const y = this.padding.top + (plotHeight / 4) * i;
      ctx.beginPath();
      ctx.moveTo(this.padding.left, y);
      ctx.lineTo(this.width - this.padding.right, y);
      ctx.stroke();
    }
    
    seriesConfigs.forEach(config => {
      const data = dataSeries[config.key];
      if (!data || data.length !== xAxis.length) return;
      
      ctx.strokeStyle = this.colors[config.key] || config.color || '#ffaa00';
      ctx.lineWidth = 2;
      ctx.beginPath();
      xAxis.forEach((x, i) => {
        const px = this.padding.left + ((x - minX) / xRange) * plotWidth;
        const py = this.padding.top + plotHeight - (data[i] / maxY) * plotHeight;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
      
      if (config.showPoints) {
        ctx.fillStyle = this.colors[config.key] || config.color || '#ffaa00';
        xAxis.forEach((x, i) => {
          const px = this.padding.left + ((x - minX) / xRange) * plotWidth;
          const py = this.padding.top + plotHeight - (data[i] / maxY) * plotHeight;
          ctx.beginPath();
          ctx.arc(px, py, 2.5, 0, Math.PI * 2);
          ctx.fill();
        });
      }
    });
    
    ctx.fillStyle = '#7f8c8d';
    ctx.font = '9px Arial';
    ctx.textAlign = 'right';
    [0, 1, 2, 3, 4].forEach(i => {
      const y = this.padding.top + plotHeight - (i / 4) * plotHeight;
      ctx.fillText(Math.round(maxY * i / 4), this.padding.left - 3, y + 3);
    });
    
    ctx.textAlign = 'center';
    ctx.font = '10px Arial';
    ctx.fillStyle = '#a0a0a0';
    [0, 2, 4].forEach(i => {
      const idx = Math.floor((xAxis.length - 1) * i / 4);
      const x = xAxis[idx];
      const px = this.padding.left + ((x - minX) / xRange) * plotWidth;
      ctx.fillText(x, px, this.height - 8);
    });
    ctx.fillText(this.xLabel, this.width / 2, this.height - 3);

    ctx.font = '10px Arial';
    seriesConfigs.forEach((c, i) => {
      const x = this.padding.left + 5 + i * 70;
      const y = this.padding.top + 12;
      ctx.fillStyle = this.colors[c.key] || c.color || '#ffaa00';
      ctx.fillRect(x, y - 7, 10, 3);
      ctx.fillStyle = '#a0a0a0';
      ctx.fillText(c.label, x + 14, y - 3);
    });
  }
}

const PyrolysisModel = {
  ASHING_THRESHOLD,

  calculateReactionCompleteness(carbonizationTime, kilnTemp) {
    const tempBoost = Math.max(0, Math.min(1, (kilnTemp - 200) / 400));
    const characteristicTime = 90 * (1 - tempBoost * 0.6);
    if (carbonizationTime <= 0) return 0;
    return Math.min(1, 1 - Math.exp(-carbonizationTime / characteristicTime));
  },

  calculateAshingFactor(kilnTemp, progress) {
    if (kilnTemp <= ASHING_THRESHOLD) return 0;
    const excessTemp = kilnTemp - ASHING_THRESHOLD;
    const ashingIntensity = Math.pow(excessTemp / 200, 1.5);
    const exposureFactor = Math.min(1, progress * 1.2);
    return Math.min(0.6, ashingIntensity * exposureFactor * 0.15);
  },

  calculateCharYield(kilnTemp, carbonizationTime, progress, initialMoisture = 20) {
    const tempFactor = Math.max(0, Math.min(1, (kilnTemp - 150) / 350));
    const reactionCompleteness = this.calculateReactionCompleteness(carbonizationTime, kilnTemp);
    const effectiveProgress = progress * reactionCompleteness;

    const moistureLoss = initialMoisture * Math.min(1, progress * 2);
    const baseMaxYield = 35 - tempFactor * 7;
    const maxCharYield = 100 - initialMoisture - (65 * (0.6 + tempFactor * 0.4));

    let charYield = baseMaxYield * effectiveProgress;

    const semiCharFraction = Math.max(0, 1 - effectiveProgress);
    charYield += semiCharFraction * maxCharYield * 0.3;

    const ashingFactor = this.calculateAshingFactor(kilnTemp, progress);
    charYield *= (1 - ashingFactor);

    return Math.max(5, Math.min(100 - initialMoisture, charYield));
  },

  calculateFixedCarbon(charYield, kilnTemp, progress) {
    const tempFactor = Math.max(0, Math.min(1, (kilnTemp - 200) / 300));
    const progressFactor = Math.pow(Math.min(1, progress), 0.7);
    let volatileContent = Math.max(5, 40 * (1 - progressFactor) * (1 - tempFactor * 0.5));
    let ashContent = 3 + tempFactor * 2;

    if (kilnTemp > ASHING_THRESHOLD) {
      const excessTemp = kilnTemp - ASHING_THRESHOLD;
      const ashingBonus = Math.pow(excessTemp / 200, 1.3) * 10;
      ashContent = Math.min(40, ashContent + ashingBonus);
      volatileContent = Math.max(2, volatileContent - ashingBonus * 0.3);
    }

    const fixedCarbon = 100 - volatileContent - ashContent;
    return Math.max(20, Math.min(95, fixedCarbon));
  },

  calculateVolatileMatter(kilnTemp, progress) {
    const tempFactor = Math.max(0, Math.min(1, (kilnTemp - 200) / 300));
    const progressFactor = Math.pow(Math.min(1, progress), 0.7);
    let volatileContent = Math.max(5, 40 * (1 - progressFactor) * (1 - tempFactor * 0.5));

    if (kilnTemp > ASHING_THRESHOLD) {
      const excessTemp = kilnTemp - ASHING_THRESHOLD;
      volatileContent = Math.max(2, volatileContent - Math.pow(excessTemp / 200, 1.3) * 3);
    }

    return Math.round(volatileContent * 10) / 10;
  },

  calculateAshContent(kilnTemp, progress) {
    const tempFactor = Math.max(0, Math.min(1, (kilnTemp - 200) / 300));
    let ashContent = 3 + tempFactor * 2;

    if (kilnTemp > ASHING_THRESHOLD) {
      const excessTemp = kilnTemp - ASHING_THRESHOLD;
      const ashingBonus = Math.pow(excessTemp / 200, 1.3) * 10;
      ashContent = Math.min(40, ashContent + ashingBonus);
    }

    return Math.round(ashContent * 10) / 10;
  },

  calculateCalorificValue(fixedCarbon, volatileMatter, ashContent) {
    const baseCV = 29.0;
    const fcContrib = fixedCarbon * 0.33;
    const vmContrib = volatileMatter * 0.15;
    const ashPenalty = ashContent * 0.25;
    return Math.round((baseCV + fcContrib + vmContrib - ashPenalty) * 10) / 10;
  },

  calculateShrinkageRate(progress, kilnTemp) {
    const tempFactor = Math.max(0, Math.min(1, (kilnTemp - 150) / 300));
    const baseShrinkage = 20 + tempFactor * 15;
    const shrinkageProgress = Math.pow(Math.min(1, progress), 1.2);
    return baseShrinkage * shrinkageProgress;
  },

  getPyrolysisStage(kilnTemp, progress) {
    if (progress >= 1) return STAGES.COMPLETED;
    if (kilnTemp > ASHING_THRESHOLD && progress > 0.5) return STAGES.ASHING;
    if (kilnTemp < 150) return STAGES.DRYING;
    if (kilnTemp < 275 || progress < 0.25) return STAGES.PRE_CARBONIZATION;
    if (kilnTemp < 475 || progress < 0.7) return STAGES.CARBONIZATION;
    return STAGES.CALCINATION;
  },

  calculateWoodProperties(kilnTemp, carbonizationTime, elapsedTime, initialMoisture = 20) {
    const totalTime = Math.max(60, carbonizationTime * 60);
    const progress = Math.min(1, elapsedTime / totalTime);
    const charYield = this.calculateCharYield(kilnTemp, carbonizationTime, progress, initialMoisture);
    const fixedCarbon = this.calculateFixedCarbon(charYield, kilnTemp, progress);
    const shrinkageRate = this.calculateShrinkageRate(progress, kilnTemp);
    const stage = this.getPyrolysisStage(kilnTemp, progress);
    const moisture = initialMoisture * (1 - Math.min(1, progress * 1.5));
    const volatileMatter = this.calculateVolatileMatter(kilnTemp, progress);
    const ashContent = this.calculateAshContent(kilnTemp, progress);
    const calorificValue = this.calculateCalorificValue(fixedCarbon, volatileMatter, ashContent);
    const reactionCompleteness = this.calculateReactionCompleteness(carbonizationTime, kilnTemp);
    const ashingFactor = this.calculateAshingFactor(kilnTemp, progress);

    return {
      progress,
      charYield: Math.round(charYield * 10) / 10,
      fixedCarbon: Math.round(fixedCarbon * 10) / 10,
      shrinkageRate: Math.round(shrinkageRate * 10) / 10,
      moisture: Math.round(moisture * 10) / 10,
      volatileMatter,
      ashContent,
      calorificValue,
      reactionCompleteness: Math.round(reactionCompleteness * 1000) / 10,
      ashingFactor: Math.round(ashingFactor * 1000) / 10,
      stage,
      kilnTemp,
      carbonizationTime,
      elapsedTime
    };
  }
};

class KilnRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.width = canvas.width;
    this.height = canvas.height;
    this.particles = [];
    this.flames = [];
    this.smokeParticles = [];
    this.woodPieces = [];
    this.sparks = [];
    this.stars = [];
    this.time = 0;
    this.initStars();
    this.initWoodPieces();
    this.initFlames();
  }

  initStars() {
    this.stars = [];
    for (let i = 0; i < 60; i++) {
      this.stars.push({
        x: Math.random() * this.width,
        y: Math.random() * (this.height * 0.5),
        size: 0.5 + Math.random() * 2,
        twinklePhase: Math.random() * Math.PI * 2,
        twinkleSpeed: 0.02 + Math.random() * 0.03
      });
    }
  }

  initWoodPieces() {
    this.woodPieces = [];
    const kilnCenterX = this.width / 2;
    const kilnBottomY = this.height - 180;
    const woodColors = ['#8B4513', '#A0522D', '#6B3510', '#7A3D12'];
    
    for (let row = 0; row < 4; row++) {
      for (let col = 0; col < 5; col++) {
        const piece = {
          x: kilnCenterX - 150 + col * 65 + (row % 2) * 30,
          y: kilnBottomY - 30 - row * 25,
          width: 50 + Math.random() * 10,
          height: 18 + Math.random() * 6,
          originalWidth: 50 + Math.random() * 10,
          originalHeight: 18 + Math.random() * 6,
          color: woodColors[Math.floor(Math.random() * woodColors.length)],
          rotation: (Math.random() - 0.5) * 0.2,
          cracks: [],
          charLevel: 0
        };
        
        for (let i = 0; i < 3; i++) {
          piece.cracks.push({
            startX: Math.random() * piece.width,
            depth: 0,
            direction: Math.random() * Math.PI
          });
        }
        
        this.woodPieces.push(piece);
      }
    }
  }

  initFlames() {
    this.flames = [];
    const kilnCenterX = this.width / 2;
    const kilnBottomY = this.height - 180;
    
    for (let i = 0; i < 5; i++) {
      this.flames.push({
        x: kilnCenterX - 120 + i * 60,
        y: kilnBottomY + 10,
        baseHeight: 30 + Math.random() * 20,
        height: 30 + Math.random() * 20,
        phase: Math.random() * Math.PI * 2,
        speed: 0.1 + Math.random() * 0.05
      });
    }
  }

  addParticle(x, y, type, kilnTemp) {
    const particle = {
      x,
      y,
      vx: (Math.random() - 0.5) * 2,
      vy: -1 - Math.random() * 3,
      life: 1,
      decay: 0.01 + Math.random() * 0.02,
      type,
      size: 3 + Math.random() * 5,
      color: this.getParticleColor(type, kilnTemp)
    };
    this.particles.push(particle);
  }

  addSmoke(x, y, kilnTemp) {
    const smoke = {
      x: x + (Math.random() - 0.5) * 20,
      y: y,
      vx: (Math.random() - 0.5) * 0.5,
      vy: -0.5 - Math.random() * 1,
      life: 1,
      decay: 0.003 + Math.random() * 0.002,
      size: 15 + Math.random() * 20,
      opacity: 0.3 + (kilnTemp / 800) * 0.4
    };
    this.smokeParticles.push(smoke);
  }

  getParticleColor(type, kilnTemp) {
    const tempRatio = Math.min(1, kilnTemp / 800);
    if (type === 'spark') {
      if (tempRatio > 0.7) return `hsl(${60 - tempRatio * 40}, 100%, ${50 + tempRatio * 30}%)`;
      return `hsl(${40 + tempRatio * 20}, 100%, ${50 + tempRatio * 20}%)`;
    }
    if (type === 'gas') {
      return `rgba(150, 150, 150, 0.6)`;
    }
    return '#ffaa00';
  }

  updateParticles() {
    this.time += 0.016;

    this.stars.forEach(s => {
      s.twinklePhase += s.twinkleSpeed;
    });

    this.particles = this.particles.filter(p => {
      p.x += p.vx;
      p.y += p.vy;
      p.vy += 0.05;
      p.life -= p.decay;
      p.size *= 0.98;
      return p.life > 0;
    });

    this.smokeParticles = this.smokeParticles.filter(s => {
      s.x += s.vx;
      s.y += s.vy;
      s.size *= 1.01;
      s.life -= s.decay;
      s.opacity *= 0.995;
      return s.life > 0;
    });

    this.flames.forEach(f => {
      f.phase += f.speed;
      f.height = f.baseHeight + Math.sin(f.phase) * 10 + Math.sin(f.phase * 3) * 5;
    });
  }

  drawKiln(kilnTemp, isRunning) {
    const ctx = this.ctx;
    const centerX = this.width / 2;
    const baseY = this.height - 100;
    const kilnWidth = 450;
    const kilnHeight = 350;

    const gradient = ctx.createRadialGradient(
      centerX, baseY - kilnHeight / 2, 0,
      centerX, baseY - kilnHeight / 2, kilnWidth
    );
    
    const tempGlow = Math.min(1, kilnTemp / 500);
    gradient.addColorStop(0, `rgba(255, ${100 + tempGlow * 100}, 0, ${0.1 * tempGlow})`);
    gradient.addColorStop(1, 'rgba(0, 0, 0, 0)');
    
    if (isRunning) {
      ctx.fillStyle = gradient;
      ctx.fillRect(centerX - kilnWidth / 2 - 50, baseY - kilnHeight - 50, kilnWidth + 100, kilnHeight + 100);
    }

    ctx.fillStyle = '#2c1810';
    ctx.beginPath();
    ctx.ellipse(centerX, baseY, kilnWidth / 2, 30, 0, 0, Math.PI * 2);
    ctx.fill();

    const brickGradient = ctx.createLinearGradient(
      centerX - kilnWidth / 2, baseY - kilnHeight,
      centerX + kilnWidth / 2, baseY
    );
    brickGradient.addColorStop(0, '#5c3317');
    brickGradient.addColorStop(0.5, '#7a4221');
    brickGradient.addColorStop(1, '#4a2810');

    ctx.fillStyle = brickGradient;
    ctx.beginPath();
    ctx.moveTo(centerX - kilnWidth / 2, baseY);
    ctx.lineTo(centerX - kilnWidth / 2 + 30, baseY - kilnHeight + 50);
    ctx.quadraticCurveTo(centerX, baseY - kilnHeight - 30, centerX + kilnWidth / 2 - 30, baseY - kilnHeight + 50);
    ctx.lineTo(centerX + kilnWidth / 2, baseY);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = 'rgba(0, 0, 0, 0.3)';
    ctx.lineWidth = 1;
    for (let row = 0; row < 8; row++) {
      const yRatio = row / 8;
      const y = baseY - yRatio * (kilnHeight - 30);
      const widthAtY = kilnWidth * (1 - yRatio * 0.3);
      const xStart = centerX - widthAtY / 2 + yRatio * 20;
      
      ctx.beginPath();
      ctx.moveTo(xStart, y);
      ctx.lineTo(xStart + widthAtY, y);
      ctx.stroke();

      if (row < 7) {
        for (let col = 0; col < 6; col++) {
          const brickX = xStart + col * (widthAtY / 6) + (row % 2) * (widthAtY / 12);
          ctx.beginPath();
          ctx.moveTo(brickX, y);
          ctx.lineTo(brickX, y - (kilnHeight - 30) / 8);
          ctx.stroke();
        }
      }
    }

    const openingWidth = 200;
    const openingHeight = 150;
    const openingY = baseY - 30;

    const innerGlow = ctx.createRadialGradient(
      centerX, openingY - openingHeight / 2, 0,
      centerX, openingY - openingHeight / 2, openingWidth
    );
    
    if (isRunning) {
      const innerTemp = Math.min(1, kilnTemp / 400);
      innerGlow.addColorStop(0, `rgba(255, ${200 - innerTemp * 100}, ${50 - innerTemp * 50}, ${0.8 + innerTemp * 0.2})`);
      innerGlow.addColorStop(0.5, `rgba(255, ${100 + innerTemp * 50}, 0, ${0.5 + innerTemp * 0.3})`);
      innerGlow.addColorStop(1, 'rgba(50, 20, 0, 0.9)');
    } else {
      innerGlow.addColorStop(0, '#1a0a00');
      innerGlow.addColorStop(1, '#0a0500');
    }

    ctx.fillStyle = innerGlow;
    ctx.beginPath();
    ctx.ellipse(centerX, openingY - openingHeight / 2, openingWidth / 2, openingHeight / 2, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = '#3d2010';
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.ellipse(centerX, openingY - openingHeight / 2, openingWidth / 2 + 4, openingHeight / 2 + 4, 0, 0, Math.PI * 2);
    ctx.stroke();

    const chimneyX = centerX + 120;
    const chimneyY = baseY - kilnHeight + 20;
    const chimneyWidth = 50;
    const chimneyHeight = 120;

    ctx.fillStyle = '#4a2810';
    ctx.fillRect(chimneyX - chimneyWidth / 2, chimneyY - chimneyHeight, chimneyWidth, chimneyHeight);

    ctx.strokeStyle = '#3d2010';
    ctx.lineWidth = 3;
    for (let i = 0; i < 4; i++) {
      ctx.beginPath();
      ctx.moveTo(chimneyX - chimneyWidth / 2, chimneyY - chimneyHeight / 4 * i);
      ctx.lineTo(chimneyX + chimneyWidth / 2, chimneyY - chimneyHeight / 4 * i);
      ctx.stroke();
    }

    if (isRunning && kilnTemp > 100) {
      for (let i = 0; i < 3; i++) {
        this.addSmoke(chimneyX, chimneyY - chimneyHeight, kilnTemp);
      }
    }

    const tempDisplayY = baseY - kilnHeight - 20;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.7)';
    ctx.fillRect(centerX - 60, tempDisplayY - 15, 120, 30);
    ctx.strokeStyle = kilnTemp > 400 ? '#ff4444' : '#ffaa00';
    ctx.lineWidth = 2;
    ctx.strokeRect(centerX - 60, tempDisplayY - 15, 120, 30);
    
    ctx.fillStyle = kilnTemp > 400 ? '#ff4444' : '#ffaa00';
    ctx.font = 'bold 16px monospace';
    ctx.textAlign = 'center';
    ctx.fillText(`${Math.round(kilnTemp)}°C`, centerX, tempDisplayY + 5);
  }

  drawWood(simulationData) {
    const ctx = this.ctx;
    const shrinkage = simulationData.shrinkageRate / 100;
    const charLevel = simulationData.progress;
    const kilnTemp = simulationData.kilnTemp;

    this.woodPieces.forEach(piece => {
      const newWidth = piece.originalWidth * (1 - shrinkage);
      const newHeight = piece.originalHeight * (1 - shrinkage);
      const offsetX = (piece.originalWidth - newWidth) / 2;
      const offsetY = (piece.originalHeight - newHeight) / 2;

      piece.width = newWidth;
      piece.height = newHeight;
      piece.charLevel = charLevel;

      ctx.save();
      ctx.translate(piece.x + piece.originalWidth / 2, piece.y + piece.originalHeight / 2);
      ctx.rotate(piece.rotation);

      const woodColor = this.getCharredColor(piece.color, charLevel, kilnTemp);
      
      ctx.fillStyle = woodColor;
      ctx.beginPath();
      ctx.roundRect(-newWidth / 2 + offsetX, -newHeight / 2 + offsetY, newWidth, newHeight, 3);
      ctx.fill();

      ctx.strokeStyle = this.getCharredColor('#3d2010', charLevel, kilnTemp);
      ctx.lineWidth = 1;
      ctx.stroke();

      if (charLevel > 0.3) {
        ctx.strokeStyle = `rgba(20, 20, 20, ${charLevel * 0.8})`;
        ctx.lineWidth = 1;
        piece.cracks.forEach(crack => {
          const crackDepth = crack.depth * charLevel * 2;
          ctx.beginPath();
          ctx.moveTo(-newWidth / 2 + crack.startX * (1 - shrinkage), -newHeight / 2 + offsetY);
          ctx.lineTo(
            -newWidth / 2 + crack.startX * (1 - shrinkage) + Math.sin(crack.direction) * crackDepth * 10,
            -newHeight / 2 + offsetY + crackDepth * newHeight
          );
          ctx.stroke();
          
          if (crack.depth < 1) {
            crack.depth += 0.002;
          }
        });
      }

      const grainCount = 3;
      for (let i = 0; i < grainCount; i++) {
        const grainY = -newHeight / 2 + offsetY + (i + 1) * (newHeight / (grainCount + 1));
        ctx.strokeStyle = this.getCharredColor(this.adjustColor(piece.color, -30), charLevel, kilnTemp);
        ctx.lineWidth = 0.5;
        ctx.beginPath();
        ctx.moveTo(-newWidth / 2 + offsetX + 3, grainY);
        ctx.lineTo(newWidth / 2 - offsetX - 3, grainY);
        ctx.stroke();
      }

      if (charLevel > 0.5 && kilnTemp > 300) {
        const glowIntensity = (charLevel - 0.5) * 2 * Math.min(1, (kilnTemp - 300) / 300);
        const pulse = 0.7 + 0.3 * Math.sin(this.time * 2 + piece.x * 0.01);
        const finalGlow = glowIntensity * pulse;
        
        ctx.shadowColor = `rgba(255, 100, 0, ${finalGlow * 0.6})`;
        ctx.shadowBlur = 15 * finalGlow;
        ctx.fillStyle = `rgba(255, 80, 0, ${finalGlow * 0.4})`;
        ctx.beginPath();
        ctx.roundRect(-newWidth / 2 + offsetX, -newHeight / 2 + offsetY, newWidth, newHeight, 3);
        ctx.fill();
        ctx.shadowBlur = 0;
      }

      ctx.restore();
    });
  }

  adjustColor(color, amount) {
    const hex = color.replace('#', '');
    const r = Math.max(0, Math.min(255, parseInt(hex.substr(0, 2), 16) + amount));
    const g = Math.max(0, Math.min(255, parseInt(hex.substr(2, 2), 16) + amount));
    const b = Math.max(0, Math.min(255, parseInt(hex.substr(4, 2), 16) + amount));
    return `rgb(${r}, ${g}, ${b})`;
  }

  getCharredColor(originalColor, charLevel, kilnTemp) {
    if (charLevel <= 0) return originalColor;
    
    const hex = originalColor.replace('#', '');
    let r = parseInt(hex.substr(0, 2), 16);
    let g = parseInt(hex.substr(2, 2), 16);
    let b = parseInt(hex.substr(4, 2), 16);

    const charFactor = Math.min(1, charLevel * 1.5);
    r = Math.round(r * (1 - charFactor * 0.8));
    g = Math.round(g * (1 - charFactor * 0.85));
    b = Math.round(b * (1 - charFactor * 0.9));

    if (kilnTemp > ASHING_THRESHOLD && charLevel > 0.5) {
      const ashFactor = Math.min(1, (kilnTemp - ASHING_THRESHOLD) / 200 * charLevel);
      r = Math.round(r + (180 - r) * ashFactor * 0.5);
      g = Math.round(g + (175 - g) * ashFactor * 0.5);
      b = Math.round(b + (170 - b) * ashFactor * 0.5);
    } else if (charLevel > 0.7 && kilnTemp > 400) {
      const glowFactor = (charLevel - 0.7) * 3.33;
      const tempGlow = Math.min(1, (kilnTemp - 400) / 200);
      r = Math.min(255, r + 50 * glowFactor * tempGlow);
      g = Math.min(255, g + 20 * glowFactor * tempGlow);
    }

    return `rgb(${r}, ${g}, ${b})`;
  }

  drawFlames(kilnTemp, isRunning) {
    const ctx = this.ctx;
    if (!isRunning || kilnTemp < 100) return;

    const tempRatio = Math.min(1, kilnTemp / 500);

    this.flames.forEach((flame, index) => {
      const flameHeight = flame.height * tempRatio;
      if (flameHeight < 5) return;

      const pulseIntensity = 0.7 + 0.3 * Math.sin(this.time * 3 + index);

      const gradient = ctx.createLinearGradient(
        flame.x, flame.y,
        flame.x, flame.y - flameHeight
      );
      
      gradient.addColorStop(0, `rgba(255, 255, 220, ${0.95 * tempRatio * pulseIntensity})`);
      gradient.addColorStop(0.2, `rgba(255, 220, 100, ${0.9 * tempRatio * pulseIntensity})`);
      gradient.addColorStop(0.4, `rgba(255, 150, 30, ${0.8 * tempRatio * pulseIntensity})`);
      gradient.addColorStop(0.7, `rgba(255, 80, 0, ${0.5 * tempRatio})`);
      gradient.addColorStop(1, 'rgba(255, 50, 0, 0)');

      ctx.fillStyle = gradient;
      ctx.beginPath();
      
      const baseWidth = 20 * tempRatio;
      const wobble = Math.sin(flame.phase * 2 + index) * 5;
      
      ctx.moveTo(flame.x - baseWidth, flame.y);
      ctx.quadraticCurveTo(flame.x - baseWidth / 2 + wobble, flame.y - flameHeight / 2, flame.x + wobble, flame.y - flameHeight);
      ctx.quadraticCurveTo(flame.x + baseWidth / 2 + wobble, flame.y - flameHeight / 2, flame.x + baseWidth, flame.y);
      ctx.closePath();
      ctx.fill();

      if (Math.random() < 0.3 * tempRatio) {
        this.addParticle(
          flame.x + (Math.random() - 0.5) * 20,
          flame.y - Math.random() * flameHeight,
          'spark',
          kilnTemp
        );
      }
    });

    if (kilnTemp > 200 && Math.random() < 0.1 * tempRatio) {
      const centerX = this.width / 2;
      const kilnBottomY = this.height - 180;
      this.addParticle(
        centerX + (Math.random() - 0.5) * 150,
        kilnBottomY,
        'gas',
        kilnTemp
      );
    }
  }

  drawParticles() {
    const ctx = this.ctx;
    
    this.smokeParticles.forEach(s => {
      const gradient = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, s.size);
      gradient.addColorStop(0, `rgba(100, 100, 100, ${s.opacity * s.life})`);
      gradient.addColorStop(1, 'rgba(100, 100, 100, 0)');
      
      ctx.fillStyle = gradient;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.size, 0, Math.PI * 2);
      ctx.fill();
    });

    this.particles.forEach(p => {
      ctx.globalAlpha = p.life;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fill();
    });
    ctx.globalAlpha = 1;
  }

  drawBackground() {
    const ctx = this.ctx;
    const gradient = ctx.createLinearGradient(0, 0, 0, this.height);
    gradient.addColorStop(0, '#0f0f1a');
    gradient.addColorStop(0.5, '#1a1a2e');
    gradient.addColorStop(1, '#3d2817');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, this.width, this.height);

    this.stars.forEach(star => {
      const brightness = 0.3 + 0.7 * Math.abs(Math.sin(star.twinklePhase));
      ctx.fillStyle = `rgba(255, 255, 255, ${brightness})`;
      ctx.beginPath();
      ctx.arc(star.x, star.y, star.size, 0, Math.PI * 2);
      ctx.fill();
    });

    ctx.fillStyle = '#2a1810';
    ctx.beginPath();
    ctx.moveTo(0, this.height - 80);
    ctx.quadraticCurveTo(200, this.height - 120, 400, this.height - 90);
    ctx.quadraticCurveTo(600, this.height - 130, this.width, this.height - 80);
    ctx.lineTo(this.width, this.height);
    ctx.lineTo(0, this.height);
    ctx.closePath();
    ctx.fill();

    for (let i = 0; i < 30; i++) {
      const x = Math.random() * this.width;
      const y = this.height - 50 - Math.random() * 40;
      ctx.fillStyle = `rgba(${100 + Math.random() * 50}, ${60 + Math.random() * 30}, ${30 + Math.random() * 20}, 0.5)`;
      ctx.beginPath();
      ctx.arc(x, y, 2 + Math.random() * 4, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  render(simulationData, isRunning) {
    this.ctx.clearRect(0, 0, this.width, this.height);
    
    this.drawBackground();
    this.drawKiln(simulationData.kilnTemp, isRunning);
    this.drawFlames(simulationData.kilnTemp, isRunning);
    this.drawWood(simulationData);
    this.updateParticles();
    this.drawParticles();
  }

  reset() {
    this.particles = [];
    this.smokeParticles = [];
    this.initWoodPieces();
    this.initFlames();
  }
}

class CharcoalSimulation {
  constructor() {
    this.canvas = document.getElementById('kilnCanvas');
    this.renderer = new KilnRenderer(this.canvas);
    
    this.timeSeriesCanvas = document.getElementById('timeSeriesCanvas');
    this.timeSeriesChart = new TimeSeriesChart(this.timeSeriesCanvas);
    
    this.yieldTimeChart = new AnalysisChart(
      document.getElementById('yieldTimeCanvas'),
      '时间 (min)',
      '得率 (%)'
    );
    this.yieldTempChart = new AnalysisChart(
      document.getElementById('yieldTempCanvas'),
      '温度 (°C)',
      '得率 (%)'
    );
    this.compareChart = new AnalysisChart(
      document.getElementById('compareCanvas'),
      '工况',
      '得率 (%)'
    );
    
    this.framework = new AncientFuelFramework();
    
    this.state = {
      isRunning: false,
      isPaused: false,
      kilnTemp: 400,
      carbonizationTime: 120,
      speed: 100,
      initialMoisture: 20,
      elapsedTime: 0,
      processId: null,
      currentData: null,
      animationId: null,
      lastUpdateTime: 0,
      lastSaveTime: 0
    };

    this.initElements();
    this.initEventListeners();
    this.updatePrediction();
    this.render();
  }

  initElements() {
    this.elements = {
      tempSlider: document.getElementById('tempSlider'),
      tempValue: document.getElementById('tempValue'),
      timeSlider: document.getElementById('timeSlider'),
      timeValue: document.getElementById('timeValue'),
      speedSlider: document.getElementById('speedSlider'),
      speedValue: document.getElementById('speedValue'),
      moistureSlider: document.getElementById('moistureSlider'),
      moistureValue: document.getElementById('moistureValue'),
      startBtn: document.getElementById('startBtn'),
      pauseBtn: document.getElementById('pauseBtn'),
      resetBtn: document.getElementById('resetBtn'),
      saveBtn: document.getElementById('saveBtn'),
      loadHistoryBtn: document.getElementById('loadHistoryBtn'),
      currentStage: document.getElementById('currentStage'),
      progressFill: document.getElementById('progressFill'),
      progressText: document.getElementById('progressText'),
      charYield: document.getElementById('charYield'),
      fixedCarbon: document.getElementById('fixedCarbon'),
      shrinkage: document.getElementById('shrinkage'),
      moisture: document.getElementById('moisture'),
      elapsedTime: document.getElementById('elapsedTime'),
      remainingTime: document.getElementById('remainingTime'),
      predYield: document.getElementById('predYield'),
      predFixedCarbon: document.getElementById('predFixedCarbon'),
      canvasOverlay: document.getElementById('canvasOverlay'),
      historyList: document.getElementById('historyList'),
      stageItems: document.querySelectorAll('.stage-item'),
      quickTimeBtns: document.querySelectorAll('.quick-time-btn'),
      tabBtns: document.querySelectorAll('.tab-btn'),
      tabContents: document.querySelectorAll('.tab-content'),
      analyzeTimeBtn: document.getElementById('analyzeTimeBtn'),
      analyzeTempBtn: document.getElementById('analyzeTempBtn'),
      compareBtn: document.getElementById('compareBtn'),
      fixedTempInput: document.getElementById('fixedTemp'),
      timeMinInput: document.getElementById('timeMin'),
      timeMaxInput: document.getElementById('timeMax'),
      fixedTimeInput: document.getElementById('fixedTime'),
      tempMinInput: document.getElementById('tempMin'),
      tempMaxInput: document.getElementById('tempMax')
    };
  }

  initEventListeners() {
    this.elements.tempSlider.addEventListener('input', (e) => {
      this.state.kilnTemp = parseInt(e.target.value);
      this.elements.tempValue.textContent = this.state.kilnTemp;
      if (!this.state.isRunning) {
        this.updatePrediction();
      }
    });

    this.elements.timeSlider.addEventListener('input', (e) => {
      this.state.carbonizationTime = parseInt(e.target.value);
      this.elements.timeValue.textContent = this.state.carbonizationTime;
      if (!this.state.isRunning) {
        this.updatePrediction();
      }
    });

    this.elements.speedSlider.addEventListener('input', (e) => {
      this.state.speed = parseInt(e.target.value);
      this.elements.speedValue.textContent = this.state.speed;
    });

    this.elements.moistureSlider.addEventListener('input', (e) => {
      this.state.initialMoisture = parseInt(e.target.value);
      this.elements.moistureValue.textContent = this.state.initialMoisture;
      if (!this.state.isRunning) {
        this.updatePrediction();
      }
    });

    this.elements.startBtn.addEventListener('click', () => this.start());
    this.elements.pauseBtn.addEventListener('click', () => this.togglePause());
    this.elements.resetBtn.addEventListener('click', () => this.reset());
    this.elements.saveBtn.addEventListener('click', () => this.saveRecord());
    this.elements.loadHistoryBtn.addEventListener('click', () => this.loadHistory());

    this.elements.quickTimeBtns.forEach(btn => {
      btn.addEventListener('click', () => {
        const time = parseInt(btn.dataset.time);
        this.state.carbonizationTime = time;
        this.elements.timeSlider.value = time;
        this.elements.timeValue.textContent = time;
        this.elements.quickTimeBtns.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        if (!this.state.isRunning) {
          this.updatePrediction();
        }
      });
    });

    this.elements.tabBtns.forEach(btn => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab;
        this.elements.tabBtns.forEach(b => b.classList.remove('active'));
        this.elements.tabContents.forEach(c => c.classList.remove('active'));
        btn.classList.add('active');
        document.getElementById(tab).classList.add('active');
      });
    });

    this.elements.analyzeTimeBtn.addEventListener('click', () => this.analyzeYieldVsTime());
    this.elements.analyzeTempBtn.addEventListener('click', () => this.analyzeYieldVsTemp());
    this.elements.compareBtn.addEventListener('click', () => this.analyzeComparison());
  }

  async analyzeYieldVsTime() {
    try {
      const temp = parseInt(this.elements.fixedTempInput.value);
      const minT = parseInt(this.elements.timeMinInput.value);
      const maxT = parseInt(this.elements.timeMaxInput.value);
      this.elements.analyzeTimeBtn.disabled = true;
      this.elements.analyzeTimeBtn.textContent = '分析中...';
      const res = await fetch(`/api/analysis/yield-vs-time?kiln_temp=${temp}&min_time=${minT}&max_time=${maxT}&time_steps=30`);
      const data = await res.json();
      if (data.success) {
        this.yieldTimeChart.render(
          data.data.xAxis, data.data,
          [
            { key: 'charYield', label: '得率', showPoints: true },
            { key: 'fixedCarbon', label: '固定碳' },
            { key: 'ashContent', label: '灰分' }
          ]
        );
      }
    } catch (e) {
      console.error('分析失败:', e);
    } finally {
      this.elements.analyzeTimeBtn.disabled = false;
      this.elements.analyzeTimeBtn.textContent = '分析得率-时间曲线';
    }
  }

  async analyzeYieldVsTemp() {
    try {
      const time = parseInt(this.elements.fixedTimeInput.value);
      const minT = parseInt(this.elements.tempMinInput.value);
      const maxT = parseInt(this.elements.tempMaxInput.value);
      this.elements.analyzeTempBtn.disabled = true;
      this.elements.analyzeTempBtn.textContent = '分析中...';
      const res = await fetch(`/api/analysis/yield-vs-temp?carbonization_time=${time}&min_temp=${minT}&max_temp=${maxT}&temp_steps=30`);
      const data = await res.json();
      if (data.success) {
        this.yieldTempChart.render(
          data.data.xAxis, data.data,
          [
            { key: 'charYield', label: '得率', showPoints: true },
            { key: 'fixedCarbon', label: '固定碳' },
            { key: 'ashContent', label: '灰分' }
          ]
        );
      }
    } catch (e) {
      console.error('分析失败:', e);
    } finally {
      this.elements.analyzeTempBtn.disabled = false;
      this.elements.analyzeTempBtn.textContent = '分析得率-温度曲线';
    }
  }

  async analyzeComparison() {
    try {
      this.elements.compareBtn.disabled = true;
      this.elements.compareBtn.textContent = '分析中...';
      const cases = ['300,60', '400,120', '500,120', '600,240', '700,120', '800,60'];
      const res = await fetch(`/api/analysis/compare?${cases.map(c => `cases=${c}`).join('&')}`);
      const data = await res.json();
      if (data.success) {
        const xAxis = data.data.map(d => d.case);
        const series = {
          charYield: data.data.map(d => d.charYield),
          fixedCarbon: data.data.map(d => d.fixedCarbon),
          ashContent: data.data.map(d => d.ashContent)
        };
        this.compareChart.render(
          xAxis, series,
          [
            { key: 'charYield', label: '得率', showPoints: true },
            { key: 'fixedCarbon', label: '固定碳' },
            { key: 'ashContent', label: '灰分' }
          ]
        );
      }
    } catch (e) {
      console.error('对比分析失败:', e);
    } finally {
      this.elements.compareBtn.disabled = false;
      this.elements.compareBtn.textContent = '运行多工况对比';
    }
  }

  async updatePrediction() {
    try {
      const response = await fetch(`/api/calculate?kiln_temp=${this.state.kilnTemp}&carbonization_time=${this.state.carbonizationTime}&elapsed_time=${this.state.carbonizationTime * 60}&initial_moisture=${this.state.initialMoisture}`);
      const data = await response.json();
      
      if (data.success) {
        this.elements.predYield.textContent = `${data.data.charYield}%`;
        this.elements.predFixedCarbon.textContent = `${data.data.fixedCarbon}%`;
      }
    } catch (error) {
      console.error('获取预测结果失败:', error);
    }
  }

  async start() {
    try {
      const response = await fetch('/api/process', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kiln_temp: this.state.kilnTemp,
          carbonization_time: this.state.carbonizationTime
        })
      });
      
      const data = await response.json();
      
      if (data.success) {
        this.state.processId = data.process_id;
        this.state.isRunning = true;
        this.state.isPaused = false;
        this.state.elapsedTime = 0;
        this.state.lastUpdateTime = performance.now();
        this.state.lastSaveTime = 0;

        this.framework = new AncientFuelFramework({
          initialMoisture: this.state.initialMoisture
        });

        this.elements.startBtn.disabled = true;
        this.elements.pauseBtn.disabled = false;
        this.elements.saveBtn.disabled = true;
        this.elements.tempSlider.disabled = true;
        this.elements.timeSlider.disabled = true;
        this.elements.moistureSlider.disabled = true;
        this.elements.canvasOverlay.classList.add('hidden');

        this.animate();
      }
    } catch (error) {
      console.error('开始烧制失败:', error);
      alert('开始烧制失败，请检查服务器连接');
    }
  }

  togglePause() {
    this.state.isPaused = !this.state.isPaused;
    this.elements.pauseBtn.textContent = this.state.isPaused ? '▶ 继续' : '⏸ 暂停';
    
    if (!this.state.isPaused) {
      this.state.lastUpdateTime = performance.now();
      this.animate();
    }
  }

  reset() {
    this.state.isRunning = false;
    this.state.isPaused = false;
    this.state.elapsedTime = 0;
    this.state.processId = null;

    if (this.state.animationId) {
      cancelAnimationFrame(this.state.animationId);
    }

    this.framework = new AncientFuelFramework();

    this.elements.startBtn.disabled = false;
    this.elements.pauseBtn.disabled = true;
    this.elements.pauseBtn.textContent = '⏸ 暂停';
    this.elements.saveBtn.disabled = true;
    this.elements.tempSlider.disabled = false;
    this.elements.timeSlider.disabled = false;
    this.elements.moistureSlider.disabled = false;
    this.elements.canvasOverlay.classList.remove('hidden');

    this.elements.progressFill.style.width = '0%';
    this.elements.progressText.textContent = '0%';
    this.elements.charYield.textContent = '--';
    this.elements.fixedCarbon.textContent = '--';
    this.elements.shrinkage.textContent = '--';
    this.elements.moisture.textContent = '--';
    this.elements.currentStage.textContent = '准备中';
    this.elements.currentStage.removeAttribute('data-stage');
    this.elements.elapsedTime.textContent = '00:00';
    this.elements.remainingTime.textContent = '--:--';

    this.elements.stageItems.forEach(item => item.classList.remove('active'));

    this.renderer.reset();
    this.timeSeriesChart.render([]);
    this.yieldTimeChart.render(null, {}, []);
    this.yieldTempChart.render(null, {}, []);
    this.compareChart.render(null, {}, []);
    this.updatePrediction();
    this.render();
  }

  async saveSnapshot() {
    if (!this.state.processId || !this.state.currentData) return;

    try {
      await fetch('/api/snapshot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          process_id: this.state.processId,
          wood_moisture: this.state.currentData.moisture,
          char_yield: this.state.currentData.charYield,
          fixed_carbon: this.state.currentData.fixedCarbon,
          volatile_matter: this.state.currentData.volatileMatter,
          ash_content: this.state.currentData.ashContent,
          calorific_value: this.state.currentData.calorificValue,
          shrinkage_rate: this.state.currentData.shrinkageRate,
          reaction_completeness: this.state.currentData.reactionCompleteness,
          ashing_factor: this.state.currentData.ashingFactor,
          progress: this.state.currentData.progress,
          stage: this.state.currentData.stage,
          snapshot_data: {
            kiln_temp: this.state.kilnTemp,
            carbonization_time: this.state.carbonizationTime,
            elapsed_time: this.state.elapsedTime,
            speed: this.state.speed,
            composition: {
              fixed_carbon: this.state.currentData.fixedCarbon,
              volatile_matter: this.state.currentData.volatileMatter,
              ash_content: this.state.currentData.ashContent,
              calorific_value: this.state.currentData.calorificValue,
              char_yield: this.state.currentData.charYield,
              reaction_completeness: this.state.currentData.reactionCompleteness,
              ashing_factor: this.state.currentData.ashingFactor
            }
          }
        })
      });
    } catch (error) {
      console.error('保存快照失败:', error);
    }
  }

  async saveRecord() {
    if (!this.state.currentData || this.state.currentData.progress < 1) return;

    try {
      await this.saveSnapshot();
      alert('烧制记录已保存！');
      this.elements.saveBtn.disabled = true;
      this.loadHistory();
    } catch (error) {
      console.error('保存记录失败:', error);
      alert('保存记录失败');
    }
  }

  async loadHistory() {
    try {
      const response = await fetch('/api/snapshots-with-params?limit=20');
      const data = await response.json();
      
      if (data.success && data.data.length > 0) {
        this.elements.historyList.innerHTML = data.data.map(item => {
          const fc = item.fixed_carbon != null ? item.fixed_carbon : '--';
          const vm = item.volatile_matter != null ? item.volatile_matter : '--';
          const ash = item.ash_content != null ? item.ash_content : '--';
          const cv = item.calorific_value != null ? item.calorific_value : '--';
          const rc = item.reaction_completeness != null ? item.reaction_completeness : '--';
          return `
          <div class="history-item" data-id="${item.id}">
            <div class="history-date">${new Date(item.created_at).toLocaleString('zh-CN')}</div>
            <div class="history-params">
              <span>🌡️ ${item.kiln_temp}°C</span>
              <span>⏱️ ${item.carbonization_time}min</span>
            </div>
            <div class="history-result">
              得率: ${item.char_yield}% | 固定碳: ${fc}%
            </div>
            <div class="history-composition">
              挥发分: ${vm}% | 灰分: ${ash}% | 热值: ${cv}MJ/kg
            </div>
            <div class="history-completeness">
              碳化度: ${rc}% | 灰化系数: ${item.ashing_factor != null ? item.ashing_factor : '--'}
            </div>
          </div>
        `}).join('');
      } else {
        this.elements.historyList.innerHTML = '<div class="history-empty">暂无记录</div>';
      }
    } catch (error) {
      console.error('加载历史记录失败:', error);
    }
  }

  updateUI(simulationData) {
    this.state.currentData = simulationData;

    this.elements.currentStage.textContent = simulationData.stage;
    this.elements.currentStage.setAttribute('data-stage', simulationData.stage);

    const progressPercent = Math.round(simulationData.progress * 100);
    this.elements.progressFill.style.width = `${progressPercent}%`;
    this.elements.progressText.textContent = `${progressPercent}%`;

    this.elements.charYield.textContent = simulationData.charYield;
    this.elements.fixedCarbon.textContent = simulationData.fixedCarbon;
    this.elements.shrinkage.textContent = simulationData.shrinkageRate;
    this.elements.moisture.textContent = simulationData.moisture;

    this.elements.elapsedTime.textContent = this.formatTime(simulationData.elapsedTime);
    
    const totalTime = this.state.carbonizationTime * 60;
    const remainingTime = Math.max(0, totalTime - simulationData.elapsedTime);
    this.elements.remainingTime.textContent = this.formatTime(remainingTime);

    this.elements.stageItems.forEach(item => item.classList.remove('active'));
    const stageClass = this.getStageClass(simulationData.stage);
    if (stageClass) {
      document.querySelector(stageClass)?.classList.add('active');
    }

    if (simulationData.progress >= 1) {
      this.state.isRunning = false;
      this.elements.startBtn.disabled = false;
      this.elements.pauseBtn.disabled = true;
      this.elements.saveBtn.disabled = false;
      this.elements.tempSlider.disabled = false;
      this.elements.timeSlider.disabled = false;
      this.elements.moistureSlider.disabled = false;
    }
  }

  getStageClass(stage) {
    const map = {
      [STAGES.DRYING]: '.stage-drying',
      [STAGES.PRE_CARBONIZATION]: '.stage-pre',
      [STAGES.CARBONIZATION]: '.stage-carbon',
      [STAGES.CALCINATION]: '.stage-calcine',
      [STAGES.ASHING]: '.stage-calcine',
      [STAGES.COMPLETED]: '.stage-calcine'
    };
    return map[stage] || null;
  }

  formatTime(seconds) {
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }

  animate() {
    if (!this.state.isRunning || this.state.isPaused) return;

    const now = performance.now();
    const deltaTime = (now - this.state.lastUpdateTime) / 1000;
    this.state.lastUpdateTime = now;

    const simDeltaTime = deltaTime * this.state.speed;
    this.state.elapsedTime += simDeltaTime;

    const frameworkState = this.framework.step(
      simDeltaTime,
      this.state.kilnTemp,
      this.state.carbonizationTime
    );

    const shrinkageRate = PyrolysisModel.calculateShrinkageRate(
      frameworkState.progress,
      this.state.kilnTemp
    );

    const simulationData = {
      progress: frameworkState.progress,
      charYield: Math.round(frameworkState.char.charYield * 10) / 10,
      fixedCarbon: Math.round(frameworkState.char.fixedCarbon * 10) / 10,
      shrinkageRate: Math.round(shrinkageRate * 10) / 10,
      moisture: this.state.initialMoisture * (1 - Math.min(1, frameworkState.progress * 1.5)),
      volatileMatter: Math.round(frameworkState.char.volatileMatter * 10) / 10,
      ashContent: Math.round(frameworkState.char.ashContent * 10) / 10,
      calorificValue: Math.round(frameworkState.char.calorificValue * 10) / 10,
      reactionCompleteness: frameworkState.char.reactionCompleteness,
      ashingFactor: frameworkState.char.ashingFactor,
      stage: frameworkState.char.stage,
      kilnTemp: this.state.kilnTemp,
      carbonizationTime: this.state.carbonizationTime,
      elapsedTime: this.state.elapsedTime
    };

    this.updateUI(simulationData);
    this.render(simulationData);
    this.timeSeriesChart.render(this.framework.getTimeSeries());

    this.state.lastSaveTime += deltaTime;
    if (this.state.lastSaveTime >= 5) {
      this.state.lastSaveTime = 0;
      this.saveSnapshot();
    }

    if (this.state.isRunning && !this.state.isPaused) {
      this.state.animationId = requestAnimationFrame(() => this.animate());
    }
  }

  render(simulationData = null) {
    if (!simulationData) {
      simulationData = {
        kilnTemp: this.state.kilnTemp,
        shrinkageRate: 0,
        progress: 0
      };
    }
    this.renderer.render(simulationData, this.state.isRunning);
  }
}

document.addEventListener('DOMContentLoaded', () => {
  window.simulation = new CharcoalSimulation();
  window.simulation.loadHistory();
});
