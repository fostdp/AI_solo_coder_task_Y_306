const sqlite3 = require('sqlite3').verbose();
const path = require('path');

const dbPath = path.join(__dirname, 'charcoal.db');
const db = new sqlite3.Database(dbPath);

function initDatabase() {
  return new Promise((resolve, reject) => {
    db.serialize(() => {
      db.run(`
        CREATE TABLE IF NOT EXISTS process_params (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          kiln_temp REAL NOT NULL,
          carbonization_time REAL NOT NULL,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `, (err) => {
        if (err) reject(err);
      });

      db.run(`
        CREATE TABLE IF NOT EXISTS charcoal_snapshots (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          process_id INTEGER,
          wood_moisture REAL,
          char_yield REAL,
          fixed_carbon REAL,
          volatile_matter REAL,
          ash_content REAL,
          calorific_value REAL,
          shrinkage_rate REAL,
          reaction_completeness REAL,
          ashing_factor REAL,
          progress REAL,
          stage TEXT,
          snapshot_data TEXT,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (process_id) REFERENCES process_params(id)
        )
      `, (err) => {
        if (err) reject(err);
      });

      db.run(`
        CREATE TABLE IF NOT EXISTS schema_version (
          key TEXT PRIMARY KEY,
          value TEXT
        )
      `, (err) => {
        if (err && !err.message.includes('already exists')) reject(err);
      });

      db.get("SELECT value FROM schema_version WHERE key = 'v3'", [], (err, row) => {
        if (err) { reject(err); return; }
        if (!row) {
          db.serialize(() => {
            db.run(`
              CREATE TABLE IF NOT EXISTS ancient_fuel_fuels (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                fuel_code TEXT UNIQUE NOT NULL,
                fuel_name TEXT NOT NULL,
                wood_type TEXT,
                origin TEXT,
                initial_moisture REAL DEFAULT 20,
                density REAL DEFAULT 500,
                hemicellulose_ratio REAL DEFAULT 0.3,
                cellulose_ratio REAL DEFAULT 0.45,
                lignin_ratio REAL DEFAULT 0.25,
                ash_basis REAL DEFAULT 1,
                description TEXT,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
              )
            `, (e) => { if (e) console.log('ancient_fuel_fuels:', e.message); });
            
            db.run(`
              CREATE TABLE IF NOT EXISTS char_yield_analysis (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                analysis_key TEXT UNIQUE NOT NULL,
                fuel_id INTEGER,
                min_temp REAL,
                max_temp REAL,
                temp_steps INTEGER,
                min_time REAL,
                max_time REAL,
                time_steps INTEGER,
                analysis_data TEXT,
                regression_coeffs TEXT,
                optimal_conditions TEXT,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (fuel_id) REFERENCES ancient_fuel_fuels(id)
              )
            `, (e) => { if (e) console.log('char_yield_analysis:', e.message); });
            
            db.run("INSERT OR IGNORE INTO schema_version (key, value) VALUES ('v3', 'fuel_db_and_analysis')", (e) => {
              if (e) console.log('schema v3 note:', e.message);
            });
            
            const insertFuels = db.prepare(`
              INSERT OR IGNORE INTO ancient_fuel_fuels 
              (fuel_code, fuel_name, wood_type, origin, initial_moisture, density, 
               hemicellulose_ratio, cellulose_ratio, lignin_ratio, ash_basis, description)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `);
            
            const defaultFuels = [
              ['PINUS_MASS', '马尾松', '软木', '中国南部', 18, 480, 0.28, 0.48, 0.24, 0.8, '古代烧炭优质原料，热解速度快'],
              ['QUERCUS_SERR', '麻栎', '硬木', '中国中部', 20, 650, 0.22, 0.45, 0.33, 1.2, '硬木烧炭，固定碳含量高，古代冶炼首选'],
              ['CUNNINGHAMIA', '杉木', '软木', '中国南方', 22, 420, 0.32, 0.46, 0.22, 0.6, '轻质木材，热解快但收缩大'],
              ['CASTANEA_MO', '板栗', '硬木', '中国北方', 19, 580, 0.25, 0.47, 0.28, 1.0, '传统木炭原料，综合性能优良']
            ];
            
            db.serialize(() => {
              defaultFuels.forEach(f => insertFuels.run(...f));
              insertFuels.finalize();
            });
            
            db.run("INSERT INTO schema_version (key, value) VALUES ('v2', 'composition_fields')", (e) => {
              if (e) console.log('schema v2 note:', e.message);
            });
            resolve();
          });
        } else {
          resolve();
        }
      });
    });
  });
}

function saveProcessParams(temp, time) {
  return new Promise((resolve, reject) => {
    const stmt = db.prepare('INSERT INTO process_params (kiln_temp, carbonization_time) VALUES (?, ?)');
    stmt.run(temp, time, function(err) {
      if (err) reject(err);
      else resolve(this.lastID);
    });
    stmt.finalize();
  });
}

function saveCharcoalSnapshot(data) {
  return new Promise((resolve, reject) => {
    const stmt = db.prepare(`
      INSERT INTO charcoal_snapshots 
      (process_id, wood_moisture, char_yield, fixed_carbon, volatile_matter, ash_content, calorific_value, shrinkage_rate, reaction_completeness, ashing_factor, progress, stage, snapshot_data)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      data.process_id,
      data.wood_moisture,
      data.char_yield,
      data.fixed_carbon,
      data.volatile_matter || null,
      data.ash_content || null,
      data.calorific_value || null,
      data.shrinkage_rate,
      data.reaction_completeness || null,
      data.ashing_factor || null,
      data.progress,
      data.stage,
      JSON.stringify(data.snapshot_data),
      function(err) {
        if (err) reject(err);
        else resolve(this.lastID);
      }
    );
    stmt.finalize();
  });
}

function getProcessParams(limit = 10) {
  return new Promise((resolve, reject) => {
    db.all('SELECT * FROM process_params ORDER BY created_at DESC LIMIT ?', [limit], (err, rows) => {
      if (err) reject(err);
      else resolve(rows);
    });
  });
}

function getCharcoalSnapshots(processId = null, limit = 20) {
  return new Promise((resolve, reject) => {
    if (processId) {
      db.all('SELECT * FROM charcoal_snapshots WHERE process_id = ? ORDER BY created_at DESC LIMIT ?', [processId, limit], (err, rows) => {
        if (err) reject(err);
        else resolve(rows);
      });
    } else {
      db.all('SELECT * FROM charcoal_snapshots ORDER BY created_at DESC LIMIT ?', [limit], (err, rows) => {
        if (err) reject(err);
        else resolve(rows);
      });
    }
  });
}

function getAllSnapshotsWithParams(limit = 20) {
  return new Promise((resolve, reject) => {
    db.all(`
      SELECT cs.*, pp.kiln_temp, pp.carbonization_time
      FROM charcoal_snapshots cs
      LEFT JOIN process_params pp ON cs.process_id = pp.id
      ORDER BY cs.created_at DESC
      LIMIT ?
    `, [limit], (err, rows) => {
      if (err) reject(err);
      else resolve(rows);
    });
  });
}

function getAllFuels() {
  return new Promise((resolve, reject) => {
    db.all('SELECT * FROM ancient_fuel_fuels ORDER BY id', [], (err, rows) => {
      if (err) reject(err);
      else resolve(rows);
    });
  });
}

function getFuelById(id) {
  return new Promise((resolve, reject) => {
    db.get('SELECT * FROM ancient_fuel_fuels WHERE id = ?', [id], (err, row) => {
      if (err) reject(err);
      else resolve(row);
    });
  });
}

function saveYieldAnalysis(data) {
  return new Promise((resolve, reject) => {
    const stmt = db.prepare(`
      INSERT OR REPLACE INTO char_yield_analysis
      (analysis_key, fuel_id, min_temp, max_temp, temp_steps, min_time, max_time, time_steps,
       analysis_data, regression_coeffs, optimal_conditions)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      data.analysis_key,
      data.fuel_id || null,
      data.min_temp,
      data.max_temp,
      data.temp_steps,
      data.min_time,
      data.max_time,
      data.time_steps,
      JSON.stringify(data.analysis_data),
      data.regression_coeffs ? JSON.stringify(data.regression_coeffs) : null,
      data.optimal_conditions ? JSON.stringify(data.optimal_conditions) : null,
      function(err) {
        if (err) reject(err);
        else resolve(this.lastID);
      }
    );
    stmt.finalize();
  });
}

function getYieldAnalysis(analysisKey) {
  return new Promise((resolve, reject) => {
    db.get('SELECT * FROM char_yield_analysis WHERE analysis_key = ?', [analysisKey], (err, row) => {
      if (err) reject(err);
      else resolve(row ? { ...row, analysis_data: JSON.parse(row.analysis_data || '{}'),
        regression_coeffs: row.regression_coeffs ? JSON.parse(row.regression_coeffs) : null,
        optimal_conditions: row.optimal_conditions ? JSON.parse(row.optimal_conditions) : null } : null);
    });
  });
}

function getAllYieldAnalyses(limit = 20) {
  return new Promise((resolve, reject) => {
    db.all('SELECT * FROM char_yield_analysis ORDER BY created_at DESC LIMIT ?', [limit], (err, rows) => {
      if (err) reject(err);
      else resolve(rows.map(r => ({ ...r, analysis_data: JSON.parse(r.analysis_data || '{}') })));
    });
  });
}

module.exports = {
  initDatabase,
  saveProcessParams,
  saveCharcoalSnapshot,
  getProcessParams,
  getCharcoalSnapshots,
  getAllSnapshotsWithParams,
  getAllFuels,
  getFuelById,
  saveYieldAnalysis,
  getYieldAnalysis,
  getAllYieldAnalyses
};
