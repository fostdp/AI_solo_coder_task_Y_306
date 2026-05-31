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
  constructor(maxPoints = 1000) {
    this.dataPoints = [];
    this.maxPoints = maxPoints;
  }

  addPoint(time, data) {
    this.dataPoints.push({
      timestamp: time,
      ...data
    });
    
    if (this.dataPoints.length > this.maxPoints) {
      this.dataPoints.shift();
    }
  }

  getLastPoint() {
    return this.dataPoints.length > 0 ? this.dataPoints[this.dataPoints.length - 1] : null;
  }

  getRange(startTime, endTime) {
    return this.dataPoints.filter(p => p.timestamp >= startTime && p.timestamp <= endTime);
  }

  getAll() {
    return [...this.dataPoints];
  }

  getAverage(key, windowSize = 10) {
    const recent = this.dataPoints.slice(-windowSize);
    if (recent.length === 0) return 0;
    return recent.reduce((sum, p) => sum + (p[key] || 0), 0) / recent.length;
  }

  getRateOfChange(key, windowSize = 5) {
    if (this.dataPoints.length < 2) return 0;
    const recent = this.dataPoints.slice(-windowSize);
    const first = recent[0];
    const last = recent[recent.length - 1];
    const dt = last.timestamp - first.timestamp;
    if (dt <= 0) return 0;
    return ((last[key] || 0) - (first[key] || 0)) / dt;
  }

  clear() {
    this.dataPoints = [];
  }
}

class HeatTransferModule {
  constructor() {
    this.woodTemperature = 25;
    this.surfaceTemperature = 25;
    this.coreTemperature = 25;
    this.thermalConductivity = 0.15;
    this.woodRadius = 0.05;
    this.density = 400;
    this.specificHeat = 1500;
  }

  update(kilnTemp, dt) {
    const h = 25;
    const surfaceTempChange = h * (kilnTemp - this.surfaceTemperature) * dt / (this.density * this.specificHeat * this.woodRadius);
    this.surfaceTemperature = Math.min(kilnTemp, this.surfaceTemperature + surfaceTempChange);
    
    const coreTempChange = this.thermalConductivity * (this.surfaceTemperature - this.coreTemperature) * dt / 
                          (this.density * this.specificHeat * this.woodRadius * this.woodRadius / 4);
    this.coreTemperature = Math.min(this.surfaceTemperature, this.coreTemperature + coreTempChange);
    
    this.woodTemperature = 0.6 * this.surfaceTemperature + 0.4 * this.coreTemperature;
    
    return {
      surfaceTemp: this.surfaceTemperature,
      coreTemp: this.coreTemperature,
      avgTemp: this.woodTemperature,
      temperatureGradient: this.surfaceTemperature - this.coreTemperature
    };
  }

  reset() {
    this.woodTemperature = 25;
    this.surfaceTemperature = 25;
    this.coreTemperature = 25;
  }

  getState() {
    return {
      surfaceTemp: this.surfaceTemperature,
      coreTemp: this.coreTemperature,
      avgTemp: this.woodTemperature,
      temperatureGradient: this.surfaceTemperature - this.coreTemperature
    };
  }
}

class PyrolysisModule {
  constructor() {
    this.reactionRates = { hemicellulose: 0, cellulose: 0, lignin: 0 };
    this.reactionProgress = { hemicellulose: 0, cellulose: 0, lignin: 0 };
    this.gasReleaseRate = 0;
    this.torrefactionLevel = 0;
  }

  getArrheniusRate(temp, Ea, A) {
    if (temp < 80) return 0;
    const tempK = temp + 273.15;
    return A * Math.exp(-Ea / (GAS_CONSTANT * tempK));
  }

  update(woodTemp, dt) {
    this.reactionRates.hemicellulose = this.getArrheniusRate(woodTemp, 30000, 0.3);
    this.reactionRates.cellulose = this.getArrheniusRate(woodTemp, 40000, 0.5);
    this.reactionRates.lignin = this.getArrheniusRate(woodTemp, 50000, 2.0);
    
    this.reactionProgress.hemicellulose = Math.min(1, this.reactionProgress.hemicellulose + this.reactionRates.hemicellulose * dt);
    this.reactionProgress.cellulose = Math.min(1, this.reactionProgress.cellulose + this.reactionRates.cellulose * dt);
    this.reactionProgress.lignin = Math.min(1, this.reactionProgress.lignin + this.reactionRates.lignin * dt);
    
    this.gasReleaseRate = this.reactionRates.hemicellulose * 0.4 + this.reactionRates.cellulose * 0.5 + this.reactionRates.lignin * 0.3;
    
    this.torrefactionLevel = (this.reactionProgress.hemicellulose * 0.3 + this.reactionProgress.cellulose * 0.5 + this.reactionProgress.lignin * 0.2);
    
    const overallProgress = (this.reactionProgress.hemicellulose + this.reactionProgress.cellulose + this.reactionProgress.lignin) / 3;
    
    return {
      reactionRates: { ...this.reactionRates },
      reactionProgress: { ...this.reactionProgress },
      gasReleaseRate: this.gasReleaseRate,
      torrefactionLevel: this.torrefactionLevel,
      overallProgress
    };
  }

  reset() {
    this.reactionProgress = { hemicellulose: 0, cellulose: 0, lignin: 0 };
    this.gasReleaseRate = 0;
    this.torrefactionLevel = 0;
  }

  getState() {
    return {
      reactionRates: { ...this.reactionRates },
      reactionProgress: { ...this.reactionProgress },
      gasReleaseRate: this.gasReleaseRate,
      torrefactionLevel: this.torrefactionLevel,
      overallProgress: (this.reactionProgress.hemicellulose + this.reactionProgress.cellulose + this.reactionProgress.lignin) / 3
    };
  }
}

class AshingModule {
  constructor() {
    this.ashingStart = false;
    this.ashingDuration = 0;
    this.ashLayerThickness = 0;
    this.oxidationRate = 0;
  }

  update(kilnTemp, pyrolysisProgress, dt) {
    if (kilnTemp > ASHING_THRESHOLD && pyrolysisProgress > 0.5) {
      this.ashingStart = true;
      this.ashingDuration += dt;
      
      const excessTemp = kilnTemp - ASHING_THRESHOLD;
      const tempFactor = Math.pow(excessTemp / 200, 1.5);
      this.oxidationRate = tempFactor * 0.001;
      
      this.ashLayerThickness = Math.min(1, this.ashLayerThickness + this.oxidationRate * dt);
    }
    
    const ashingFactor = this.ashLayerThickness * 0.6;
    
    return {
      ashingStart: this.ashingStart,
      ashingDuration: this.ashingDuration,
      ashLayerThickness: this.ashLayerThickness,
      oxidationRate: this.oxidationRate,
      ashingFactor
    };
  }

  reset() {
    this.ashingStart = false;
    this.ashingDuration = 0;
    this.ashLayerThickness = 0;
    this.oxidationRate = 0;
  }

  getState() {
    return {
      ashingStart: this.ashingStart,
      ashingDuration: this.ashingDuration,
      ashLayerThickness: this.ashLayerThickness,
      oxidationRate: this.oxidationRate,
      ashingFactor: this.ashLayerThickness * 0.6
    };
  }
}

class AncientFuelFramework {
  constructor(options = {}) {
    this.options = {
      initialMoisture: 20,
      initialMass: 100,
      maxHistoryPoints: 1000,
      ...options
    };
    
    this.heatTransfer = new HeatTransferModule();
    this.pyrolysis = new PyrolysisModule();
    this.ashing = new AshingModule();
    this.history = new TimeSeriesStorage(this.options.maxHistoryPoints);
    
    this.elapsedTime = 0;
    this.carbonizationTime = 120;
    this.kilnTemp = 400;
    
    this.state = {
      mass: this.options.initialMass,
      moisture: this.options.initialMoisture,
      charYield: 0,
      fixedCarbon: 20,
      volatileMatter: 60,
      ashContent: 3,
      calorificValue: 15,
      shrinkageRate: 0,
      reactionCompleteness: 0,
      stage: STAGES.DRYING
    };
  }

  calculateReactionCompleteness(carbonizationTime, kilnTemp) {
    const tempBoost = Math.max(0, Math.min(1, (kilnTemp - 200) / 400));
    const characteristicTime = 90 * (1 - tempBoost * 0.6);
    if (carbonizationTime <= 0) return 0;
    return Math.min(1, 1 - Math.exp(-carbonizationTime / characteristicTime));
  }

  calculateCharProperties(kilnTemp, pyrolysisProgress, ashingFactor, reactionCompleteness) {
    const tempFactor = Math.max(0, Math.min(1, (kilnTemp - 150) / 350));
    const effectiveProgress = pyrolysisProgress * reactionCompleteness;
    
    const baseMaxYield = 35 - tempFactor * 7;
    let charYield = baseMaxYield * effectiveProgress;
    const semiCharFraction = Math.max(0, 1 - effectiveProgress);
    charYield += semiCharFraction * 0.3 * (100 - this.options.initialMoisture - 40);
    charYield *= (1 - ashingFactor);
    charYield = Math.max(5, Math.min(40, charYield));
    
    const progressFactor = Math.pow(Math.min(1, pyrolysisProgress), 0.7);
    let volatileContent = Math.max(5, 40 * (1 - progressFactor) * (1 - tempFactor * 0.5));
    let ashContent = 3 + tempFactor * 2;
    
    if (kilnTemp > ASHING_THRESHOLD) {
      const excessTemp = kilnTemp - ASHING_THRESHOLD;
      const ashingBonus = Math.pow(excessTemp / 200, 1.3) * 10;
      ashContent = Math.min(40, ashContent + ashingBonus);
      volatileContent = Math.max(2, volatileContent - ashingBonus * 0.3);
    }
    
    const fixedCarbon = Math.max(20, Math.min(95, 100 - volatileContent - ashContent));
    const calorificValue = 29.0 + fixedCarbon * 0.33 + volatileContent * 0.15 - ashContent * 0.25;
    
    return {
      charYield,
      fixedCarbon,
      volatileMatter: volatileContent,
      ashContent,
      calorificValue
    };
  }

  getStage(kilnTemp, woodTemp, pyrolysisProgress, ashingStart) {
    if (pyrolysisProgress >= 0.95) return STAGES.COMPLETED;
    if (ashingStart && kilnTemp > ASHING_THRESHOLD) return STAGES.ASHING;
    if (woodTemp < 100) return STAGES.DRYING;
    if (woodTemp < 200 || pyrolysisProgress < 0.2) return STAGES.PRE_CARBONIZATION;
    if (woodTemp < 400 || pyrolysisProgress < 0.7) return STAGES.CARBONIZATION;
    return STAGES.CALCINATION;
  }

  step(dtSeconds, kilnTemp = null, carbonizationTime = null) {
    if (kilnTemp !== null) this.kilnTemp = kilnTemp;
    if (carbonizationTime !== null) this.carbonizationTime = carbonizationTime;
    
    this.elapsedTime += dtSeconds;
    
    const heatState = this.heatTransfer.update(this.kilnTemp, dtSeconds);
    const pyroState = this.pyrolysis.update(heatState.avgTemp, dtSeconds);
    const ashState = this.ashing.update(this.kilnTemp, pyroState.overallProgress, dtSeconds);
    
    const reactionCompleteness = this.calculateReactionCompleteness(
      this.carbonizationTime,
      this.kilnTemp
    );
    
    const charProps = this.calculateCharProperties(
      this.kilnTemp,
      pyroState.overallProgress,
      ashState.ashingFactor,
      reactionCompleteness
    );
    
    const totalTime = Math.max(60, this.carbonizationTime * 60);
    const progress = Math.min(1, this.elapsedTime / totalTime);
    const tempFactor = Math.max(0, Math.min(1, (this.kilnTemp - 150) / 300));
    const shrinkageRate = (20 + tempFactor * 15) * Math.pow(Math.min(1, pyroState.overallProgress), 1.2);
    
    const moisture = this.options.initialMoisture * (1 - Math.min(1, progress * 1.5));
    const stage = this.getStage(this.kilnTemp, heatState.avgTemp, pyroState.overallProgress, ashState.ashingStart);
    
    this.state = {
      mass: this.options.initialMass * (100 - charProps.charYield) / 100,
      moisture,
      ...charProps,
      shrinkageRate,
      reactionCompleteness: reactionCompleteness * 100,
      ashingFactor: ashState.ashingFactor * 100,
      stage
    };
    
    this.history.addPoint(this.elapsedTime, {
      ...heatState,
      ...pyroState,
      ...ashState,
      ...this.state,
      progress,
      kilnTemp: this.kilnTemp
    });
    
    return this.getFullState();
  }

  simulateToEnd(kilnTemp, carbonizationTime) {
    this.reset();
    const totalTime = carbonizationTime * 60;
    const stepSize = 5;
    
    for (let t = 0; t < totalTime; t += stepSize) {
      this.step(stepSize, kilnTemp, carbonizationTime);
    }
    
    return this.getFullState();
  }

  getFullState() {
    return {
      timestamp: this.elapsedTime,
      kilnTemp: this.kilnTemp,
      carbonizationTime: this.carbonizationTime,
      elapsedTime: this.elapsedTime,
      progress: Math.min(1, this.elapsedTime / Math.max(60, this.carbonizationTime * 60)),
      heatTransfer: this.heatTransfer.getState(),
      pyrolysis: this.pyrolysis.getState(),
      ashing: this.ashing.getState(),
      char: {
        charYield: this.state.charYield,
        fixedCarbon: this.state.fixedCarbon,
        volatileMatter: this.state.volatileMatter,
        ashContent: this.state.ashContent,
        calorificValue: this.state.calorificValue
      },
      shrinkageRate: this.state.shrinkageRate,
      moisture: this.state.moisture,
      reactionCompleteness: this.state.reactionCompleteness,
      ashingFactor: this.state.ashingFactor,
      stage: this.state.stage
    };
  }

  getTimeSeries() {
    return this.history.getAll();
  }

  getSummary() {
    const points = this.history.getAll();
    if (points.length === 0) return null;
    
    const first = points[0];
    const last = points[points.length - 1];
    
    return {
      duration: last.timestamp - first.timestamp,
      initialCharYield: first.charYield || 0,
      finalCharYield: last.charYield || 0,
      yieldRate: points.length > 1 ? ((last.charYield || 0) - (first.charYield || 0)) / (last.timestamp - first.timestamp) : 0,
      maxAshContent: Math.max(...points.map(p => p.ashContent || 0)),
      avgFixedCarbon: this.history.getAverage('fixedCarbon'),
      peakGasRelease: Math.max(...points.map(p => p.gasReleaseRate || 0)),
      finalStage: last.stage
    };
  }

  reset() {
    this.elapsedTime = 0;
    this.heatTransfer.reset();
    this.pyrolysis.reset();
    this.ashing.reset();
    this.history.clear();
    this.state = {
      mass: this.options.initialMass,
      moisture: this.options.initialMoisture,
      charYield: 0,
      fixedCarbon: 20,
      volatileMatter: 60,
      ashContent: 3,
      calorificValue: 15,
      shrinkageRate: 0,
      reactionCompleteness: 0,
      stage: STAGES.DRYING
    };
  }
}

function getReactionRate(temp) {
  const arrheniusA = 0.001;
  const activationEnergy = 5000;
  const tempKelvin = temp + 273.15;
  return arrheniusA * Math.exp(-activationEnergy / (GAS_CONSTANT * tempKelvin));
}

function calculateReactionCompleteness(carbonizationTime, kilnTemp) {
  const tempBoost = Math.max(0, Math.min(1, (kilnTemp - 200) / 400));
  const characteristicTime = 90 * (1 - tempBoost * 0.6);
  if (carbonizationTime <= 0) return 0;
  return Math.min(1, 1 - Math.exp(-carbonizationTime / characteristicTime));
}

function calculateAshingFactor(kilnTemp, progress) {
  if (kilnTemp <= ASHING_THRESHOLD) return 0;
  const excessTemp = kilnTemp - ASHING_THRESHOLD;
  const ashingIntensity = Math.pow(excessTemp / 200, 1.5);
  const exposureFactor = Math.min(1, progress * 1.2);
  return Math.min(0.6, ashingIntensity * exposureFactor * 0.15);
}

function calculateCharYield(kilnTemp, carbonizationTime, progress, initialMoisture = 20) {
  const tempFactor = Math.max(0, Math.min(1, (kilnTemp - 150) / 350));
  const reactionCompleteness = calculateReactionCompleteness(carbonizationTime, kilnTemp);
  const effectiveProgress = progress * reactionCompleteness;

  const moistureLoss = initialMoisture * Math.min(1, progress * 2);
  const baseMaxYield = 35 - tempFactor * 7;
  const maxCharYield = 100 - initialMoisture - (65 * (0.6 + tempFactor * 0.4));

  let charYield = baseMaxYield * effectiveProgress;

  const semiCharFraction = Math.max(0, 1 - effectiveProgress);
  charYield += semiCharFraction * maxCharYield * 0.3;

  const ashingFactor = calculateAshingFactor(kilnTemp, progress);
  charYield *= (1 - ashingFactor);

  return Math.max(5, Math.min(100 - initialMoisture, charYield));
}

function calculateFixedCarbon(charYield, kilnTemp, progress) {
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
}

function calculateVolatileMatter(kilnTemp, progress) {
  const tempFactor = Math.max(0, Math.min(1, (kilnTemp - 200) / 300));
  const progressFactor = Math.pow(Math.min(1, progress), 0.7);
  let volatileContent = Math.max(5, 40 * (1 - progressFactor) * (1 - tempFactor * 0.5));
  
  if (kilnTemp > ASHING_THRESHOLD) {
    const excessTemp = kilnTemp - ASHING_THRESHOLD;
    volatileContent = Math.max(2, volatileContent - Math.pow(excessTemp / 200, 1.3) * 3);
  }
  
  return Math.round(volatileContent * 10) / 10;
}

function calculateAshContent(kilnTemp, progress) {
  const tempFactor = Math.max(0, Math.min(1, (kilnTemp - 200) / 300));
  let ashContent = 3 + tempFactor * 2;
  
  if (kilnTemp > ASHING_THRESHOLD) {
    const excessTemp = kilnTemp - ASHING_THRESHOLD;
    const ashingBonus = Math.pow(excessTemp / 200, 1.3) * 10;
    ashContent = Math.min(40, ashContent + ashingBonus);
  }
  
  return Math.round(ashContent * 10) / 10;
}

function calculateCalorificValue(fixedCarbon, volatileMatter, ashContent) {
  const baseCV = 29.0;
  const fcContrib = fixedCarbon * 0.33;
  const vmContrib = volatileMatter * 0.15;
  const ashPenalty = ashContent * 0.25;
  return Math.round((baseCV + fcContrib + vmContrib - ashPenalty) * 10) / 10;
}

function calculateShrinkageRate(progress, kilnTemp) {
  const tempFactor = Math.max(0, Math.min(1, (kilnTemp - 150) / 300));
  const baseShrinkage = 20 + tempFactor * 15;
  const shrinkageProgress = Math.pow(Math.min(1, progress), 1.2);
  return baseShrinkage * shrinkageProgress;
}

function getPyrolysisStage(kilnTemp, progress) {
  if (progress >= 1) return STAGES.COMPLETED;
  if (kilnTemp > ASHING_THRESHOLD && progress > 0.5) return STAGES.ASHING;
  if (kilnTemp < 150) return STAGES.DRYING;
  if (kilnTemp < 275 || progress < 0.25) return STAGES.PRE_CARBONIZATION;
  if (kilnTemp < 475 || progress < 0.7) return STAGES.CARBONIZATION;
  return STAGES.CALCINATION;
}

function calculateWoodProperties(kilnTemp, carbonizationTime, elapsedTime, initialMoisture = 20) {
  const totalTime = Math.max(60, carbonizationTime * 60);
  const progress = Math.min(1, elapsedTime / totalTime);
  const charYield = calculateCharYield(kilnTemp, carbonizationTime, progress, initialMoisture);
  const fixedCarbon = calculateFixedCarbon(charYield, kilnTemp, progress);
  const shrinkageRate = calculateShrinkageRate(progress, kilnTemp);
  const stage = getPyrolysisStage(kilnTemp, progress);
  const moisture = initialMoisture * (1 - Math.min(1, progress * 1.5));
  const volatileMatter = calculateVolatileMatter(kilnTemp, progress);
  const ashContent = calculateAshContent(kilnTemp, progress);
  const calorificValue = calculateCalorificValue(fixedCarbon, volatileMatter, ashContent);
  const reactionCompleteness = calculateReactionCompleteness(carbonizationTime, kilnTemp);
  const ashingFactor = calculateAshingFactor(kilnTemp, progress);
  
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

function calculateFinalResults(kilnTemp, carbonizationTime, initialMoisture = 20) {
  const totalTime = carbonizationTime * 60;
  return calculateWoodProperties(kilnTemp, carbonizationTime, totalTime, initialMoisture);
}

module.exports = {
  STAGES,
  ASHING_THRESHOLD,
  TimeSeriesStorage,
  HeatTransferModule,
  PyrolysisModule,
  AshingModule,
  AncientFuelFramework,
  getReactionRate,
  calculateReactionCompleteness,
  calculateAshingFactor,
  calculateCharYield,
  calculateFixedCarbon,
  calculateVolatileMatter,
  calculateAshContent,
  calculateCalorificValue,
  calculateShrinkageRate,
  getPyrolysisStage,
  calculateWoodProperties,
  calculateFinalResults
};
