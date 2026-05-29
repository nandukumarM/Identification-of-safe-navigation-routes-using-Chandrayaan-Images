/* ================================================================
   REAL-TIME ROVER PATH REPLANNING ENGINE
   Canvas-based simulation:
   - A* pathfinding on a lunar grid
   - Animated rover following current path
   - Dynamic obstacles spawn → trigger replanning
   - Live status log with timing
================================================================ */
'use strict';

/* ── Grid config ── */
const COLS = 40, ROWS = 26;
const CELL = 22;                  // px per cell
const START = [2, 13];
const GOAL  = [37, 13];

/* ── Terrain cost map (0=impassable, 1=safe, 2=moderate, 3=unsafe) ── */
let terrainMap = [];              // [row][col] → cost 1-3 or 99
let obstacles  = new Set();       // "col,row" of dynamic obstacles
let path       = [];              // current planned path [[c,r],…]
let visited    = new Set();       // cells explored in last A*

/* ── Rover animation ── */
let roverPos   = { x: START[0], y: START[1] };    // continuous float
let pathIdx    = 0;               // index into current path
let replanning = false;
let paused     = false;
let simRaf     = null;
let simSpeed   = 1.0;            // cells/second
let lastTime   = 0;
let planTime   = 0;              // ms for last A* run
let replanCount= 0;
let distTravelled = 0;

/* ── Log ── */
const LOG_MAX = 60;
let logLines = [];

/* ── Canvas refs ── */
let canvas, ctx, offCanvas, offCtx;
let canvasW, canvasH, offsetX, offsetY;

/* ── Colours ── */
const C = {
  bg:       '#06080f',
  gridLine: 'rgba(255,255,255,0.045)',
  safe:     '#1a3a1a',
  moderate: '#2a2010',
  unsafe:   '#2a0808',
  impass:   '#050508',
  path:     '#00d4ff',
  pathOld:  'rgba(0,212,255,0.18)',
  rover:    '#39ff14',
  roverGlow:'rgba(57,255,20,0.35)',
  goal:     '#ffd700',
  goalGlow: 'rgba(255,215,0,0.4)',
  obstacle: '#ff4444',
  obsGlow:  'rgba(255,68,68,0.35)',
  explored: 'rgba(100,180,255,0.06)',
  replan:   '#ff8800',
};

/* ═══════════════════════════════
   A* PATHFINDER
═══════════════════════════════ */
function heuristic([c1,r1],[c2,r2]) {
  return Math.abs(c1-c2)+Math.abs(r1-r2);
}

function neighbours(c,r) {
  return [[c+1,r],[c-1,r],[c,r+1],[c,r-1],
          [c+1,r+1],[c-1,r+1],[c+1,r-1],[c-1,r-1]]
    .filter(([nc,nr])=> nc>=0&&nc<COLS&&nr>=0&&nr<ROWS);
}

function cellCost(c,r) {
  if (obstacles.has(`${c},${r}`)) return Infinity;
  return terrainMap[r][c]; // 1,2,3 or 99
}

function astar(start, goal) {
  const t0 = performance.now();
  const key = ([c,r])=>`${c},${r}`;
  const open = new Map();
  const gScore = new Map();
  const cameFrom = new Map();
  const newVisited = new Set();

  const sk = key(start);
  gScore.set(sk, 0);
  open.set(sk, { pos:start, f: heuristic(start,goal) });

  while (open.size) {
    // pick lowest f
    let bestK=null, bestF=Infinity;
    for (const [k,v] of open) { if (v.f<bestF){bestF=v.f;bestK=k;} }
    const cur = open.get(bestK).pos;
    open.delete(bestK);
    newVisited.add(bestK);

    if (key(cur)===key(goal)) {
      // reconstruct
      const p=[]; let k=key(goal);
      while(cameFrom.has(k)){p.unshift(k.split(',').map(Number));k=cameFrom.get(k);}
      p.unshift(start);
      planTime = Math.round(performance.now()-t0);
      visited = newVisited;
      return p;
    }

    for (const nb of neighbours(...cur)) {
      const cost = cellCost(...nb);
      if (!isFinite(cost)||cost>=99) continue;
      const diag = (nb[0]!==cur[0]&&nb[1]!==cur[1]);
      const moveCost = cost * (diag?1.414:1);
      const ng = (gScore.get(key(cur))||0) + moveCost;
      const nk = key(nb);
      if (ng < (gScore.get(nk)??Infinity)) {
        gScore.set(nk, ng);
        cameFrom.set(nk, key(cur));
        open.set(nk, { pos:nb, f: ng + heuristic(nb,goal) });
      }
    }
  }
  planTime = Math.round(performance.now()-t0);
  visited = newVisited;
  return null; // no path
}

/* ═══════════════════════════════
   TERRAIN GENERATOR
═══════════════════════════════ */
function genTerrain(seed) {
  function rng(s){let v=s;return()=>{v=(v*16807)%2147483647;return(v-1)/2147483646;};}
  const R=rng(seed);
  terrainMap = Array.from({length:ROWS},()=>Array(COLS).fill(1));
  // Unsafe crater zones
  const craters=[[12,8,3],[25,16,4],[18,5,3],[30,10,3],[8,18,4],[22,20,3]];
  craters.forEach(([cc,cr,rad])=>{
    for(let r=0;r<ROWS;r++) for(let c=0;c<COLS;c++){
      const d=Math.hypot(c-cc,r-cr);
      if(d<rad) terrainMap[r][c]=99;
      else if(d<rad+1.5) terrainMap[r][c]=3;
    }
  });
  // Moderate highland strips
  for(let r=0;r<ROWS;r++) for(let c=0;c<COLS;c++){
    if(terrainMap[r][c]===1){
      const v=R();
      if(v<0.12) terrainMap[r][c]=3;
      else if(v<0.30) terrainMap[r][c]=2;
    }
  }
  // Ensure start+goal passable
  terrainMap[START[1]][START[0]]=1;
  terrainMap[GOAL[1]][GOAL[0]]=1;
}

/* ═══════════════════════════════
   CANVAS SETUP & DRAWING
═══════════════════════════════ */
function setupCanvas() {
  canvas = document.getElementById('rp-canvas');

  // Fixed pixel resolution — CSS scales to fit
  canvasW = 950;
  canvasH = 500;
  canvas.width  = canvasW;
  canvas.height = canvasH;
  ctx = canvas.getContext('2d');

  // Centre the grid within the fixed canvas
  const gridW = COLS * CELL, gridH = ROWS * CELL;
  offsetX = Math.floor((canvasW - gridW) / 2);
  offsetY = Math.floor((canvasH - gridH) / 2);

  // Off-screen canvas for terrain (static layer) — populated after genTerrain()
  offCanvas = document.createElement('canvas');
  offCanvas.width  = canvasW;
  offCanvas.height = canvasH;
  offCtx = offCanvas.getContext('2d');
  // NOTE: drawTerrain() is called separately after genTerrain()
}

function drawTerrain() {
  offCtx.fillStyle=C.bg; offCtx.fillRect(0,0,canvasW,canvasH);
  for(let r=0;r<ROWS;r++) for(let c=0;c<COLS;c++){
    const x=offsetX+c*CELL, y=offsetY+r*CELL;
    const cost=terrainMap[r][c];
    offCtx.fillStyle = cost>=99?C.impass:cost===3?C.unsafe:cost===2?C.moderate:C.safe;
    offCtx.fillRect(x+1,y+1,CELL-1,CELL-1);
  }
  // Grid lines
  offCtx.strokeStyle=C.gridLine; offCtx.lineWidth=0.5;
  for(let c=0;c<=COLS;c++){offCtx.beginPath();offCtx.moveTo(offsetX+c*CELL,offsetY);offCtx.lineTo(offsetX+c*CELL,offsetY+ROWS*CELL);offCtx.stroke();}
  for(let r=0;r<=ROWS;r++){offCtx.beginPath();offCtx.moveTo(offsetX,offsetY+r*CELL);offCtx.lineTo(offsetX+COLS*CELL,offsetY+r*CELL);offCtx.stroke();}
}

function draw(ts) {
  if (!ctx) { console.warn('[rp] ctx is null in draw()'); return; }
  ctx.clearRect(0, 0, canvasW, canvasH);
  ctx.drawImage(offCanvas, 0, 0);

  // Explored cells
  for(const k of visited){
    const [c,r]=k.split(',').map(Number);
    ctx.fillStyle=C.explored;
    ctx.fillRect(offsetX+c*CELL+1,offsetY+r*CELL+1,CELL-1,CELL-1);
  }

  // Obstacles
  for(const k of obstacles){
    const [c,r]=k.split(',').map(Number);
    ctx.fillStyle=C.obsGlow;
    ctx.fillRect(offsetX+c*CELL-2,offsetY+r*CELL-2,CELL+2,CELL+2);
    ctx.fillStyle=C.obstacle;
    ctx.fillRect(offsetX+c*CELL+1,offsetY+r*CELL+1,CELL-2,CELL-2);
    // ⚠ icon
    ctx.fillStyle='#fff'; ctx.font=`bold ${CELL*.55}px sans-serif`;
    ctx.textAlign='center'; ctx.textBaseline='middle';
    ctx.fillText('⚠',offsetX+c*CELL+CELL/2,offsetY+r*CELL+CELL/2);
  }

  // Path trail (already-visited portion dimmed)
  if(path.length>1){
    // Dim trail behind rover
    ctx.strokeStyle=C.pathOld; ctx.lineWidth=CELL*0.22;
    ctx.lineCap='round'; ctx.lineJoin='round';
    ctx.beginPath();
    path.slice(0,pathIdx+1).forEach(([c,r],i)=>{
      const px=offsetX+c*CELL+CELL/2, py=offsetY+r*CELL+CELL/2;
      i===0?ctx.moveTo(px,py):ctx.lineTo(px,py);
    });
    ctx.stroke();
    // Active path ahead
    ctx.strokeStyle=replanning?C.replan:C.path;
    ctx.lineWidth=CELL*0.3;
    ctx.setLineDash(replanning?[CELL*.4,CELL*.3]:[]);
    ctx.beginPath();
    path.slice(pathIdx).forEach(([c,r],i)=>{
      const px=offsetX+c*CELL+CELL/2, py=offsetY+r*CELL+CELL/2;
      i===0?ctx.moveTo(px,py):ctx.lineTo(px,py);
    });
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Goal
  const [gc,gr]=GOAL;
  const gx=offsetX+gc*CELL+CELL/2, gy=offsetY+gr*CELL+CELL/2;
  const gPulse=0.6+0.4*Math.sin(ts/400);
  ctx.beginPath(); ctx.arc(gx,gy,CELL*.6*gPulse,0,Math.PI*2);
  ctx.fillStyle=`rgba(255,215,0,${0.18*gPulse})`; ctx.fill();
  ctx.strokeStyle=C.goal; ctx.lineWidth=2; ctx.stroke();
  ctx.font=`bold ${CELL*.55}px Orbitron,sans-serif`;
  ctx.fillStyle=C.goal; ctx.textAlign='center'; ctx.textBaseline='middle';
  ctx.fillText('D',gx,gy);

  // Rover (continuous position)
  const rx=offsetX+roverPos.x*CELL+CELL/2;
  const ry=offsetY+roverPos.y*CELL+CELL/2;
  const rPulse=0.7+0.3*Math.sin(ts/300);
  // Glow
  const grd=ctx.createRadialGradient(rx,ry,0,rx,ry,CELL*1.4*rPulse);
  grd.addColorStop(0,replanning?'rgba(255,136,0,0.5)':'rgba(57,255,20,0.45)');
  grd.addColorStop(1,'rgba(0,0,0,0)');
  ctx.fillStyle=grd; ctx.beginPath(); ctx.arc(rx,ry,CELL*1.4,0,Math.PI*2); ctx.fill();
  // Body
  ctx.fillStyle=replanning?C.replan:C.rover;
  ctx.strokeStyle='#fff'; ctx.lineWidth=1.5;
  ctx.beginPath(); ctx.arc(rx,ry,CELL*.38,0,Math.PI*2); ctx.fill(); ctx.stroke();
  // Arrow pointing toward next waypoint
  if(path.length>pathIdx+1){
    const [nc,nr]=path[pathIdx+1];
    const nx=offsetX+nc*CELL+CELL/2, ny=offsetY+nr*CELL+CELL/2;
    const ang=Math.atan2(ny-ry,nx-rx);
    ctx.save(); ctx.translate(rx,ry); ctx.rotate(ang);
    ctx.fillStyle='#fff';
    ctx.beginPath(); ctx.moveTo(CELL*.38,0); ctx.lineTo(-CELL*.2,CELL*.18); ctx.lineTo(-CELL*.2,-CELL*.18); ctx.closePath(); ctx.fill();
    ctx.restore();
  }

  // Replanning flash overlay
  if(replanning){
    ctx.fillStyle='rgba(255,136,0,0.04)';
    ctx.fillRect(0,0,canvasW,canvasH);
    ctx.font='bold 13px Orbitron,sans-serif';
    ctx.fillStyle='#ff8800'; ctx.textAlign='center';
    ctx.fillText('⚡ RECALCULATING PATH…',canvasW/2,offsetY-8);
  }

  // Corner labels
  ctx.font='9px Orbitron,sans-serif'; ctx.fillStyle='rgba(0,212,255,0.4)'; ctx.textAlign='left';
  ctx.fillText(`LUNAR SOUTH POLE — NAVIGATION GRID ${COLS}×${ROWS}`,offsetX+2,offsetY-4);
  ctx.textAlign='right'; ctx.fillStyle='rgba(255,255,255,0.25)';
  ctx.fillText(`CELL SIZE: 200 m`,offsetX+COLS*CELL-2,offsetY-4);
}

/* ═══════════════════════════════
   SIMULATION LOOP
═══════════════════════════════ */
function simLoop(ts) {
  if(!lastTime) lastTime=ts;
  const dt=(ts-lastTime)/1000;
  lastTime=ts;

  if(!paused && path.length>0 && pathIdx<path.length-1) {
    // Move rover toward next waypoint
    const [tc,tr]=path[pathIdx+1];
    const tx=tc, ty=tr;
    const dx=tx-roverPos.x, dy=ty-roverPos.y;
    const dist=Math.hypot(dx,dy);
    const step=simSpeed*dt;
    if(dist<=step){
      roverPos.x=tx; roverPos.y=ty;
      distTravelled+=dist;
      pathIdx++;
    } else {
      roverPos.x+=dx/dist*step;
      roverPos.y+=dy/dist*step;
      distTravelled+=step;
    }
    updateStats();
  }

  draw(ts);
  simRaf=requestAnimationFrame(simLoop);
}

/* ═══════════════════════════════
   OBSTACLE & REPLANNING
═══════════════════════════════ */
function spawnObstacle() {
  // Pick a random cell on or near the remaining path
  if(!path || pathIdx>=path.length-2) return;
  const ahead=path.slice(pathIdx+2, pathIdx+12);
  if(!ahead.length) return;
  const [oc,or]=ahead[Math.floor(Math.random()*ahead.length)];
  const key=`${oc},${or}`;
  if(obstacles.has(key)||key===`${START[0]},${START[1]}`||key===`${GOAL[0]},${GOAL[1]}`) return;
  obstacles.add(key);
  addLog(`⚠ Obstacle detected at [${oc},${or}]!`, 'warn');
  triggerReplan();
}

function triggerReplan() {
  replanning=true;
  addLog('⚡ Replanning…','info');
  const start=[Math.round(roverPos.x),Math.round(roverPos.y)];
  setTimeout(()=>{
    const newPath=astar(start, GOAL);
    replanning=false;
    replanCount++;
    if(newPath){
      path=newPath; pathIdx=0;
      addLog(`✅ New path found in ${planTime}ms (${newPath.length} steps)`, 'ok');
    } else {
      addLog('❌ No path found — obstacles blocking all routes!','err');
    }
    updateStats();
    renderLog();
  }, 180+Math.random()*250); // realistic delay
}

function clearObstacles() {
  obstacles.clear();
  addLog('🧹 All obstacles cleared','ok');
  triggerReplan();
}

function resetSim() {
  try {
    console.log('[rp] resetSim start');
    cancelAnimationFrame(simRaf); simRaf=null;
    obstacles.clear(); path=[]; pathIdx=0;
    roverPos={x:START[0],y:START[1]};
    replanning=false; paused=false; distTravelled=0;
    replanCount=0; lastTime=0; logLines=[];
    console.log('[rp] calling setupCanvas');
    setupCanvas();
    console.log('[rp] setupCanvas done, canvasW='+canvasW+' canvasH='+canvasH);
    genTerrain(42);
    drawTerrain();
    console.log('[rp] terrain drawn');
    addLog('🚀 Simulation initialised','ok');
    const initPath=astar(START,GOAL);
    if(initPath){
      path=initPath;
      addLog(`✅ Initial path found: ${initPath.length} steps, ${planTime}ms`,'ok');
    } else {
      addLog('❌ No initial path found!','err');
    }
    updateStats(); renderLog();
    lastTime=0;
    console.log('[rp] starting animation loop');
    simRaf=requestAnimationFrame(simLoop);
  } catch(e) {
    console.error('[rp] resetSim ERROR:', e);
  }
}

/* ═══════════════════════════════
   UI HELPERS
═══════════════════════════════ */
function addLog(msg, type='info') {
  const now=new Date();
  const ts=`${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}:${String(now.getSeconds()).padStart(2,'0')}`;
  logLines.unshift({ts,msg,type});
  if(logLines.length>LOG_MAX) logLines.pop();
  renderLog();
}

function renderLog() {
  const el=document.getElementById('rp-log');
  if(!el) return;
  el.innerHTML=logLines.map(l=>{
    const col=l.type==='warn'?'#f59e0b':l.type==='err'?'#ef4444':l.type==='ok'?'#22c55e':'#7a9cbe';
    return `<div class="rp-log-line"><span class="rp-log-ts">${l.ts}</span><span style="color:${col}">${l.msg}</span></div>`;
  }).join('');
}

function updateStats() {
  const pathRem=path.length>pathIdx?path.length-pathIdx:0;
  const pct=GOAL[0]>START[0]?(roverPos.x-START[0])/(GOAL[0]-START[0])*100:0;
  setText('rp-stat-dist',   `${(distTravelled*0.2).toFixed(1)} km`);
  setText('rp-stat-remain', `${(pathRem*0.2).toFixed(1)} km`);
  setText('rp-stat-replan', `${replanCount}`);
  setText('rp-stat-plan',   `${planTime} ms`);
  setText('rp-stat-obs',    `${obstacles.size}`);
  setText('rp-stat-cells',  `${visited.size}`);
  const bar=document.getElementById('rp-progress-bar');
  if(bar) bar.style.width=Math.min(100,Math.max(0,pct)).toFixed(1)+'%';
  const pctEl=document.getElementById('rp-progress-pct');
  if(pctEl) pctEl.textContent=Math.min(100,Math.max(0,pct)).toFixed(0)+'%';
  // Phase label
  const phase=pct<5?'INIT':pct<30?'TRAVERSING':pct<70?'MID-ROUTE':pct<95?'APPROACH':'ARRIVED';
  setText('rp-phase', phase);
}

function setText(id,v){const e=document.getElementById(id);if(e)e.textContent=v;}

/* ── Speed control ── */
function setSpeed(v){simSpeed=parseFloat(v)||1;}

/* ── Pause/Resume ── */
function togglePause(){
  paused=!paused;
  const btn=document.getElementById('rp-btn-pause');
  if(btn) btn.textContent=paused?'▶ Resume':'⏸ Pause';
  addLog(paused?'⏸ Paused':'▶ Resumed','info');
}

/* ── Canvas click → place obstacle ── */
function onCanvasClick(e){
  const rect=canvas.getBoundingClientRect();
  const mx=e.clientX-rect.left, my=e.clientY-rect.top;
  const c=Math.floor((mx-offsetX)/CELL), r=Math.floor((my-offsetY)/CELL);
  if(c<0||c>=COLS||r<0||r>=ROWS) return;
  if(terrainMap[r][c]>=99) return;
  const key=`${c},${r}`;
  if(obstacles.has(key)){obstacles.delete(key);addLog(`🗑 Removed obstacle at [${c},${r}]`,'info');}
  else {obstacles.add(key);addLog(`⚠ Manual obstacle at [${c},${r}]`,'warn');}
  triggerReplan();
}

/* ═══════════════════════════════
   PUBLIC API
═══════════════════════════════ */
window.openReplan = function(){
  const overlay = document.getElementById('replan-overlay');
  overlay.classList.add('active');
  // 200ms delay ensures CSS display:flex is fully painted and canvas has real layout
  setTimeout(()=>{
    if(!simRaf) resetSim();
  }, 200);
};
window.closeReplan = function(){
  document.getElementById('replan-overlay').classList.remove('active');
  cancelAnimationFrame(simRaf); simRaf=null; lastTime=0;
};
window.rpSpawnObstacle = spawnObstacle;
window.rpClearObstacles = clearObstacles;
window.rpReset = resetSim;
window.rpTogglePause = togglePause;
window.rpSetSpeed = setSpeed;
window.rpOnCanvasClick = onCanvasClick;
window.rpCanvasMouseMove = function(e){
  const rect=canvas.getBoundingClientRect();
  const mx=e.clientX-rect.left, my=e.clientY-rect.top;
  const c=Math.floor((mx-offsetX)/CELL), r=Math.floor((my-offsetY)/CELL);
  const tip=document.getElementById('rp-cell-tip');
  if(!tip) return;
  if(c>=0&&c<COLS&&r>=0&&r<ROWS){
    const cost=terrainMap[r]?.[c];
    const label=cost>=99?'Impassable':cost===3?'Unsafe':cost===2?'Moderate':'Safe';
    const obs=obstacles.has(`${c},${r}`)?' [OBSTACLE]':'';
    tip.textContent=`[${c},${r}] ${label}${obs}`;
    tip.style.display='block';
    tip.style.left=(mx+12)+'px'; tip.style.top=(my-22)+'px';
  } else { tip.style.display='none'; }
};
window.rpCanvasMouseLeave = function(){
  const tip=document.getElementById('rp-cell-tip');
  if(tip) tip.style.display='none';
};

// Auto-spawn obstacles every N seconds
let autoSpawnInterval=null;
window.rpToggleAutoSpawn = function(btn){
  if(autoSpawnInterval){
    clearInterval(autoSpawnInterval); autoSpawnInterval=null;
    btn.textContent='🤖 Auto-Obstacles'; btn.classList.remove('active');
    addLog('🤖 Auto-spawn disabled','info');
  } else {
    autoSpawnInterval=setInterval(()=>{ if(!paused) spawnObstacle(); },3500);
    btn.textContent='🛑 Stop Auto'; btn.classList.add('active');
    addLog('🤖 Auto-spawn enabled (every 3.5s)','info');
  }
};
