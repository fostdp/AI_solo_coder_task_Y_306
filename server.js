const express = require('express');
const cors = require('cors');
const path = require('path');
const db = require('./db');
const pyrolysis = require('./pyrolysisModel');
const { AncientFuelFramework, STAGES } = require('./ancientFuelFramework');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.post('/api/process', async (req, res) => {
  try {
    const { kiln_temp, carbonization_time } = req.body;
    
    if (!kiln_temp || !carbonization_time) {
      return res.status(400).json({ error: '窑温和闷窑时间不能为空' });
    }
    
    if (kiln_temp < 50 || kiln_temp > 800) {
      return res.status(400).json({ error: '窑温必须在50-800°C之间' });
    }
    
    if (carbonization_time < 1 || carbonization_time > 720) {
      return res.status(400).json({ error: '闷窑时间必须在1-720分钟之间' });
    }
    
    const processId = await db.saveProcessParams(kiln_temp, carbonization_time);
    
    const finalResults = pyrolysis.calculateFinalResults(kiln_temp, carbonization_time);
    
    res.json({
      success: true,
      process_id: processId,
      predicted_results: finalResults
    });
  } catch (error) {
    console.error('保存工艺参数错误:', error);
    res.status(500).json({ error: '服务器内部错误' });
  }
});

app.post('/api/framework/simulate', (req, res) => {
  try {
    const { kiln_temp, carbonization_time, initial_moisture } = req.body;
    
    if (!kiln_temp || !carbonization_time) {
      return res.status(400).json({ error: '窑温和闷窑时间不能为空' });
    }
    
    const framework = new AncientFuelFramework({
      initialMoisture: initial_moisture || 20
    });
    
    const finalState = framework.simulateToEnd(kiln_temp, carbonization_time);
    const timeSeries = framework.getTimeSeries();
    const summary = framework.getSummary();
    
    res.json({
      success: true,
      final_state: finalState,
      time_series: timeSeries,
      summary
    });
  } catch (error) {
    console.error('框架模拟错误:', error);
    res.status(500).json({ error: '服务器内部错误' });
  }
});

app.post('/api/framework/step', (req, res) => {
  try {
    const { kiln_temp, carbonization_time, elapsed_time, dt, initial_moisture } = req.body;
    
    const framework = new AncientFuelFramework({
      initialMoisture: initial_moisture || 20
    });
    
    const steps = Math.ceil(elapsed_time / dt);
    for (let i = 0; i < steps; i++) {
      framework.step(dt, kiln_temp, carbonization_time);
    }
    
    res.json({
      success: true,
      state: framework.getFullState(),
      time_series: framework.getTimeSeries()
    });
  } catch (error) {
    console.error('框架步进错误:', error);
    res.status(500).json({ error: '服务器内部错误' });
  }
});

app.post('/api/snapshot', async (req, res) => {
  try {
    const snapshotData = req.body;
    
    if (!snapshotData.process_id) {
      return res.status(400).json({ error: 'process_id不能为空' });
    }
    
    const snapshotId = await db.saveCharcoalSnapshot(snapshotData);
    
    res.json({
      success: true,
      snapshot_id: snapshotId
    });
  } catch (error) {
    console.error('保存快照错误:', error);
    res.status(500).json({ error: '服务器内部错误' });
  }
});

app.get('/api/calculate', (req, res) => {
  try {
    const { kiln_temp, carbonization_time, elapsed_time, initial_moisture } = req.query;
    
    if (!kiln_temp || !carbonization_time) {
      return res.status(400).json({ error: '窑温和闷窑时间不能为空' });
    }
    
    const temp = parseFloat(kiln_temp);
    const time = parseFloat(carbonization_time);
    const elapsed = elapsed_time ? parseFloat(elapsed_time) : 0;
    const moisture = initial_moisture ? parseFloat(initial_moisture) : 20;
    
    const results = pyrolysis.calculateWoodProperties(temp, time, elapsed, moisture);
    
    res.json({
      success: true,
      data: results
    });
  } catch (error) {
    console.error('计算错误:', error);
    res.status(500).json({ error: '服务器内部错误' });
  }
});

app.get('/api/processes', async (req, res) => {
  try {
    const limit = req.query.limit ? parseInt(req.query.limit) : 10;
    const processes = await db.getProcessParams(limit);
    res.json({
      success: true,
      data: processes
    });
  } catch (error) {
    console.error('获取工艺参数错误:', error);
    res.status(500).json({ error: '服务器内部错误' });
  }
});

app.get('/api/snapshots', async (req, res) => {
  try {
    const processId = req.query.process_id ? parseInt(req.query.process_id) : null;
    const limit = req.query.limit ? parseInt(req.query.limit) : 20;
    const snapshots = await db.getCharcoalSnapshots(processId, limit);
    res.json({
      success: true,
      data: snapshots
    });
  } catch (error) {
    console.error('获取快照错误:', error);
    res.status(500).json({ error: '服务器内部错误' });
  }
});

app.get('/api/snapshots-with-params', async (req, res) => {
  try {
    const limit = req.query.limit ? parseInt(req.query.limit) : 20;
    const snapshots = await db.getAllSnapshotsWithParams(limit);
    res.json({
      success: true,
      data: snapshots
    });
  } catch (error) {
    console.error('获取快照错误:', error);
    res.status(500).json({ error: '服务器内部错误' });
  }
});

app.get('/api/analysis/yield-vs-time', async (req, res) => {
  try {
    const { kiln_temp, min_time, max_time, time_steps, use_cache } = req.query;
    const kilnTemp = parseFloat(kiln_temp || 400);
    const minTime = parseFloat(min_time || 10);
    const maxTime = parseFloat(max_time || 360);
    const steps = parseInt(time_steps || 20);
    const cacheKey = `yield_time_${kilnTemp}_${minTime}_${maxTime}_${steps}`;
    
    if (use_cache !== 'false') {
      const cached = await db.getYieldAnalysis(cacheKey);
      if (cached) {
        return res.json({ success: true, data: cached.analysis_data, from_cache: true });
      }
    }
    
    const analysisData = { xAxis: [], charYield: [], fixedCarbon: [], ashContent: [] };
    for (let i = 0; i <= steps; i++) {
      const time = minTime + (maxTime - minTime) * (i / steps);
      const r = pyrolysis.calculateFinalResults(kilnTemp, time);
      analysisData.xAxis.push(time);
      analysisData.charYield.push(r.charYield);
      analysisData.fixedCarbon.push(r.fixedCarbon);
      analysisData.ashContent.push(r.ashContent);
    }
    
    await db.saveYieldAnalysis({
      analysis_key: cacheKey,
      min_temp: kilnTemp, max_temp: kilnTemp, temp_steps: 1,
      min_time: minTime, max_time: maxTime, time_steps: steps,
      analysis_data: analysisData
    });
    
    res.json({ success: true, data: analysisData, from_cache: false });
  } catch (error) {
    console.error('得率-时间分析错误:', error);
    res.status(500).json({ error: '服务器内部错误' });
  }
});

app.get('/api/analysis/yield-vs-temp', async (req, res) => {
  try {
    const { carbonization_time, min_temp, max_temp, temp_steps, use_cache } = req.query;
    const carbonizationTime = parseFloat(carbonization_time || 120);
    const minTemp = parseFloat(min_temp || 200);
    const maxTemp = parseFloat(max_temp || 800);
    const steps = parseInt(temp_steps || 20);
    const cacheKey = `yield_temp_${carbonizationTime}_${minTemp}_${maxTemp}_${steps}`;
    
    if (use_cache !== 'false') {
      const cached = await db.getYieldAnalysis(cacheKey);
      if (cached) {
        return res.json({ success: true, data: cached.analysis_data, from_cache: true });
      }
    }
    
    const analysisData = { xAxis: [], charYield: [], fixedCarbon: [], ashContent: [] };
    for (let i = 0; i <= steps; i++) {
      const temp = minTemp + (maxTemp - minTemp) * (i / steps);
      const r = pyrolysis.calculateFinalResults(temp, carbonizationTime);
      analysisData.xAxis.push(temp);
      analysisData.charYield.push(r.charYield);
      analysisData.fixedCarbon.push(r.fixedCarbon);
      analysisData.ashContent.push(r.ashContent);
    }
    
    await db.saveYieldAnalysis({
      analysis_key: cacheKey,
      min_temp: minTemp, max_temp: maxTemp, temp_steps: steps,
      min_time: carbonizationTime, max_time: carbonizationTime, time_steps: 1,
      analysis_data: analysisData
    });
    
    res.json({ success: true, data: analysisData, from_cache: false });
  } catch (error) {
    console.error('得率-温度分析错误:', error);
    res.status(500).json({ error: '服务器内部错误' });
  }
});

app.get('/api/analysis/compare', async (req, res) => {
  try {
    const { cases } = req.query;
    if (!cases) return res.status(400).json({ error: 'cases参数不能为空' });
    
    const caseList = Array.isArray(cases) ? cases : [cases];
    const comparisonData = caseList.map(c => {
      const [temp, time] = c.split(',').map(parseFloat);
      const r = pyrolysis.calculateFinalResults(temp, time);
      return {
        case: `${temp}°C / ${time}min`,
        temp, time,
        charYield: r.charYield,
        fixedCarbon: r.fixedCarbon,
        ashContent: r.ashContent,
        reactionCompleteness: r.reactionCompleteness
      };
    });
    
    res.json({ success: true, data: comparisonData });
  } catch (error) {
    console.error('多工况对比错误:', error);
    res.status(500).json({ error: '服务器内部错误' });
  }
});

app.get('/api/fuels', async (req, res) => {
  try {
    const fuels = await db.getAllFuels();
    res.json({ success: true, data: fuels });
  } catch (error) {
    console.error('获取燃料列表错误:', error);
    res.status(500).json({ error: '服务器内部错误' });
  }
});

app.get('/api/analysis/regression', async (req, res) => {
  try {
    const { param, min_val, max_val, target, steps } = req.query;
    const parameter = param || 'temp';
    const minVal = parseFloat(min_val || (parameter === 'temp' ? 200 : 30));
    const maxVal = parseFloat(max_val || (parameter === 'temp' ? 800 : 360));
    const targetVar = target || 'charYield';
    const numSteps = parseInt(steps || 20);
    
    const data = [];
    for (let i = 0; i <= numSteps; i++) {
      const val = minVal + (maxVal - minVal) * (i / numSteps);
      const result = parameter === 'temp' 
        ? pyrolysis.calculateFinalResults(val, 120)
        : pyrolysis.calculateFinalResults(400, val);
      data.push({ x: val, y: result[targetVar] });
    }
    
    const n = data.length;
    const sumX = data.reduce((s, p) => s + p.x, 0);
    const sumY = data.reduce((s, p) => s + p.y, 0);
    const sumXY = data.reduce((s, p) => s + p.x * p.y, 0);
    const sumX2 = data.reduce((s, p) => s + p.x * p.x, 0);
    const slope = (n * sumXY - sumX * sumY) / (n * sumX2 - sumX * sumX);
    const intercept = (sumY - slope * sumX) / n;
    
    res.json({
      success: true,
      data: { points: data, regression: { slope, intercept, formula: `y = ${slope.toFixed(6)}x + ${intercept.toFixed(2)}` } }
    });
  } catch (error) {
    console.error('回归分析错误:', error);
    res.status(500).json({ error: '服务器内部错误' });
  }
});

app.get('/api/stages', (req, res) => {
  res.json({
    success: true,
    data: pyrolysis.STAGES
  });
});

async function startServer() {
  try {
    await db.initDatabase();
    console.log('数据库初始化成功');
    
    app.listen(PORT, () => {
      console.log(`古代木炭烧制模拟服务器运行在 http://localhost:${PORT}`);
    });
  } catch (error) {
    console.error('启动服务器失败:', error);
    process.exit(1);
  }
}

startServer();
