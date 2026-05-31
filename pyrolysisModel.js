const STAGES = {
  DRYING: '干燥',
  PRE_CARBONIZATION: '预热解',
  CARBONIZATION: '热解',
  CALCINATION: '煅烧',
  ASHING: '灰化',
  COMPLETED: '完成'
};

const ASHING_THRESHOLD = 600;

function getReactionRate(temp) {
  const arrheniusA = 0.001;
  const activationEnergy = 5000;
  const gasConstant = 8.314;
  const tempKelvin = temp + 273.15;
  return arrheniusA * Math.exp(-activationEnergy / (gasConstant * tempKelvin));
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
