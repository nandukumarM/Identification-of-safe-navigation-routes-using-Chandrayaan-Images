/* ================================================================
   CHANDRAYAAN 3D MOON GLOBE — Enhanced Engine
   Uses Three.js r165 ESM from CDN
   Real NASA moon texture + bump map + specular map
   Glowing pulsing safety zones, atmosphere rim, star field
================================================================ */
import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.165.0/build/three.module.js';

/* ── NASA / USGS public-domain moon textures ── */
const MOON_MAP_URL  = 'https://svs.gsfc.nasa.gov/vis/a000000/a004700/a004720/lroc_color_poles_1k.jpg';
const MOON_BUMP_URL = 'https://svs.gsfc.nasa.gov/vis/a000000/a004700/a004720/ldem_3_8bit.jpg';
/* fallback procedural if NASA CDN blocked */

/* ── Safety zone definitions (lunar south-pole region) ── */
const ZONES = [
  // SAFE
  { lat:-69.4, lon: 32.3, r:0.38, type:'safe',   name:'Vikram Landing Site',  desc:'Confirmed safe by Chandrayaan-3. Flat basalt mare, slope <3°.' },
  { lat:-72.0, lon:  0.0, r:0.42, type:'safe',   name:'Shackleton Plateau',   desc:'Smooth polar plain. Permanent shadow edge. Low slope terrain.' },
  { lat:-68.0, lon: 18.0, r:0.30, type:'safe',   name:'Leibnitz Beta Plain',  desc:'Highland-adjacent flat plain. Safe rover corridor identified.' },
  { lat:-75.0, lon: 45.0, r:0.28, type:'safe',   name:'Amundsen Basin S.',    desc:'Gentle basin floor. DTM shows <4° slope. Optimal path zone.' },
  { lat:-65.0, lon:-20.0, r:0.33, type:'safe',   name:'Boguslawsky Floor',    desc:'Ancient crater floor, now flat basalt. Suitable landing zone.' },
  // MODERATE
  { lat:-76.0, lon:-45.0, r:0.33, type:'medium', name:'Haworth Ridge',        desc:'Highland ridge 8–12° slopes. Cautious rover routing needed.' },
  { lat:-63.0, lon: 55.0, r:0.30, type:'medium', name:'Simpelius Hills',      desc:'Hilly highland terrain. Moderate boulders, uneven surface.' },
  { lat:-80.0, lon: 20.0, r:0.28, type:'medium', name:'Cabeus Rim Edge',      desc:'Crater rim approach. Variable slope 6–14°. Proceed slowly.' },
  { lat:-67.0, lon:-55.0, r:0.32, type:'medium', name:'Drygalski Zone',       desc:'Heavily weathered ancient terrain. Rocky & uneven.' },
  { lat:-71.0, lon: 70.0, r:0.25, type:'medium', name:'Bose Plateau',         desc:'Elevated plateau 7–10° slopes. Requires careful path planning.' },
  // UNSAFE
  { lat:-85.0, lon:  0.0, r:0.36, type:'unsafe', name:'Malapert Crater',      desc:'Deep impact crater. Walls >30°. Rover cannot traverse.' },
  { lat:-82.0, lon:-45.0, r:0.30, type:'unsafe', name:'Nobile Crater',        desc:'Large fresh crater with central peak. Extreme hazard zone.' },
  { lat:-78.0, lon: 60.0, r:0.27, type:'unsafe', name:'Faustini Crater',      desc:'Permanently shadowed. Unknown floor. Absolute no-go.' },
  { lat:-66.0, lon: 38.0, r:0.24, type:'unsafe', name:'Moretus Rille',        desc:'Deep rille >200 m. Impassable for any rover system.' },
  { lat:-73.0, lon:-30.0, r:0.28, type:'unsafe', name:'Schrödinger Ring',     desc:'Crater rim. Steep inner wall >25°. Navigation impossible.' },
];

const ZONE_COLOR = { safe:'#22c55e', medium:'#f59e0b', unsafe:'#ef4444' };
const ZONE_EMISSIVE = { safe:'#14532d', medium:'#78350f', unsafe:'#7f1d1d' };

/* ── Module state ── */
let scene, camera, renderer, moonMesh, atmoMesh;
let zoneGroup, gridGroup, glowGroup;
let autoRotate = false, showZones = true, showGrid = false;
let isDragging = false, prevMouse = { x:0, y:0 };
let rotX = -0.3, rotY = 0.4, zoom = 2.6;
let raf = null, clock, zoneMats = [];
let textureLoaded = false;

/* ── Seeded RNG ── */
function rng(seed){ let s=seed; return ()=>{ s=(s*16807)%2147483647; return (s-1)/2147483646; }; }

/* ── Init ── */
export function mgInit() {
  const canvas = document.getElementById('moon-globe-canvas');
  const wrap   = canvas.parentElement;
  const W = wrap.clientWidth || 900, H = wrap.clientHeight || 680;

  /* Renderer */
  renderer = new THREE.WebGLRenderer({ canvas, antialias:true, alpha:true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(W, H);
  renderer.setClearColor(0x000000, 0);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;

  scene = new THREE.Scene();
  clock = new THREE.Clock();

  /* Camera */
  camera = new THREE.PerspectiveCamera(40, W/H, 0.05, 200);
  camera.position.set(0, 0, zoom);

  /* ── Lighting ── */
  // Sunlight
  const sun = new THREE.DirectionalLight(0xfff4d6, 2.8);
  sun.position.set(5, 2, 4);
  scene.add(sun);
  // Earth-shine fill
  const earthshine = new THREE.DirectionalLight(0x2244aa, 0.35);
  earthshine.position.set(-4, 0, -3);
  scene.add(earthshine);
  // Ambient
  scene.add(new THREE.AmbientLight(0x111122, 1.0));
  // Warm rim from below
  const rimLight = new THREE.DirectionalLight(0xff8833, 0.18);
  rimLight.position.set(0, -3, 2);
  scene.add(rimLight);

  /* ── Star field ── */
  scene.add(buildStars());

  /* ── Moon sphere ── */
  const moonGeo = new THREE.SphereGeometry(1, 128, 128);

  // Build procedural texture immediately (shown while NASA loads)
  const procTex = buildProceduralMoon();
  const moonMat = new THREE.MeshStandardMaterial({
    map: procTex, roughness: 0.92, metalness: 0.02,
    bumpScale: 0.04,
  });
  moonMesh = new THREE.Mesh(moonGeo, moonMat);
  scene.add(moonMesh);

  // Attempt to load NASA textures
  const loader = new THREE.TextureLoader();
  loader.load(MOON_MAP_URL,
    tex => {
      tex.colorSpace = THREE.SRGBColorSpace;
      moonMat.map = tex;
      moonMat.needsUpdate = true;
      textureLoaded = true;
    },
    undefined,
    () => { /* keep procedural on fail */ }
  );
  loader.load(MOON_BUMP_URL,
    tex => { moonMat.bumpMap = tex; moonMat.bumpScale = 0.06; moonMat.needsUpdate = true; },
    undefined, () => {}
  );

  /* ── Safety zone glowing overlays ── */
  zoneGroup = buildZones();
  moonMesh.add(zoneGroup);

  /* ── Lat/lon grid ── */
  gridGroup = buildGrid();
  gridGroup.visible = false;
  moonMesh.add(gridGroup);

  /* ── Atmosphere / rim glow ── */
  atmoMesh = buildAtmosphere();
  scene.add(atmoMesh);

  /* ── Outer corona ── */
  scene.add(buildCorona());

  /* ── Lens flare particles ── */
  glowGroup = buildLensParticles();
  scene.add(glowGroup);

  /* ── Events ── */
  canvas.addEventListener('mousedown', onDown);
  canvas.addEventListener('mousemove', onMove);
  canvas.addEventListener('mouseup',   () => isDragging = false);
  canvas.addEventListener('mouseleave',() => { isDragging = false; hideTip(); });
  canvas.addEventListener('wheel',     onWheel, { passive:true });
  canvas.addEventListener('touchstart',onTouchStart, { passive:true });
  canvas.addEventListener('touchmove', onTouchMove,  { passive:true });
  canvas.addEventListener('touchend',  () => isDragging = false);
  window.addEventListener('resize', onResize);

  animate();
}

/* ── Procedural moon texture (crater-rich grey surface) ── */
function buildProceduralMoon() {
  const SZ = 1024;
  const c  = document.createElement('canvas');
  c.width  = c.height = SZ;
  const ctx = c.getContext('2d');
  const R = rng(17);

  // Base — multi-tone grey
  const bg = ctx.createRadialGradient(SZ*.5,SZ*.5,0,SZ*.5,SZ*.5,SZ*.8);
  bg.addColorStop(0,   '#9a9a9e');
  bg.addColorStop(0.5, '#7c7c82');
  bg.addColorStop(1,   '#5a5a60');
  ctx.fillStyle = bg; ctx.fillRect(0,0,SZ,SZ);

  // Large mare dark patches
  const patches = [[200,300,180,'rgba(55,55,58,.6)'],[700,200,150,'rgba(48,48,52,.5)'],
    [400,700,200,'rgba(60,58,62,.55)'],[150,600,120,'rgba(52,52,56,.5)']];
  patches.forEach(([px,py,pr,col]) => {
    const g = ctx.createRadialGradient(px,py,0,px,py,pr);
    g.addColorStop(0, col); g.addColorStop(1,'rgba(0,0,0,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(px,py,pr,0,Math.PI*2); ctx.fill();
  });

  // Craters — 3 sizes
  for (let i=0;i<12;i++) {   // large
    drawCrater(ctx, R()*SZ, R()*SZ, 18+R()*45, R);
  }
  for (let i=0;i<35;i++) {   // medium
    drawCrater(ctx, R()*SZ, R()*SZ, 6+R()*18, R);
  }
  for (let i=0;i<200;i++) {  // small
    const x=R()*SZ, y=R()*SZ, r=1+R()*5;
    const g=ctx.createRadialGradient(x,y,0,x,y,r);
    g.addColorStop(0,`rgba(40,40,42,${.3+R()*.4})`);
    g.addColorStop(1,'rgba(0,0,0,0)');
    ctx.fillStyle=g; ctx.beginPath(); ctx.arc(x,y,r,0,Math.PI*2); ctx.fill();
  }

  // Noise grain
  const id = ctx.getImageData(0,0,SZ,SZ);
  for (let i=0;i<id.data.length;i+=4) {
    const n=(R()-.5)*28; id.data[i]+=n; id.data[i+1]+=n; id.data[i+2]+=n;
  }
  ctx.putImageData(id,0,0);

  // Ejecta rays from a major crater
  ctx.save();
  ctx.globalAlpha = 0.07;
  ctx.strokeStyle = '#c0c0c4';
  ctx.lineWidth = 2;
  const cx=680, cy=250;
  for (let i=0;i<16;i++) {
    const angle = i/16*Math.PI*2;
    ctx.beginPath(); ctx.moveTo(cx,cy);
    ctx.lineTo(cx+Math.cos(angle)*300, cy+Math.sin(angle)*300);
    ctx.stroke();
  }
  ctx.restore();

  return new THREE.CanvasTexture(c);
}

function drawCrater(ctx, x, y, r, R) {
  // Shadow interior
  const g1 = ctx.createRadialGradient(x,y,r*.1,x,y,r);
  g1.addColorStop(0, `rgba(30,30,32,${.45+R()*.25})`);
  g1.addColorStop(0.7,`rgba(70,70,74,${.15+R()*.15})`);
  g1.addColorStop(1,  'rgba(0,0,0,0)');
  ctx.fillStyle=g1; ctx.beginPath(); ctx.arc(x,y,r,0,Math.PI*2); ctx.fill();
  // Bright rim
  const g2 = ctx.createRadialGradient(x,y,r*.82,x,y,r*1.06);
  g2.addColorStop(0,  'rgba(0,0,0,0)');
  g2.addColorStop(0.5,`rgba(175,175,178,${.2+R()*.2})`);
  g2.addColorStop(1,  'rgba(0,0,0,0)');
  ctx.fillStyle=g2; ctx.beginPath(); ctx.arc(x,y,r*1.06,0,Math.PI*2); ctx.fill();
  // Central peak on large craters
  if (r > 20) {
    const g3 = ctx.createRadialGradient(x,y,0,x,y,r*.18);
    g3.addColorStop(0,`rgba(165,165,168,${.5+R()*.3})`);
    g3.addColorStop(1,'rgba(0,0,0,0)');
    ctx.fillStyle=g3; ctx.beginPath(); ctx.arc(x,y,r*.18,0,Math.PI*2); ctx.fill();
  }
}

/* ── Glowing zone overlays ── */
function buildZones() {
  const group = new THREE.Group();
  zoneMats = [];
  ZONES.forEach(z => {
    const col   = new THREE.Color(ZONE_COLOR[z.type]);
    const emCol = new THREE.Color(ZONE_EMISSIVE[z.type]);
    const latR  = z.lat * Math.PI / 180;
    const lonR  = z.lon * Math.PI / 180;

    // Outer glow ring
    const geoOuter = new THREE.SphereGeometry(1.008, 48, 48,
      lonR - z.r*1.3, z.r*2.6,
      Math.PI/2 - latR - z.r*1.3, z.r*2.6);
    const matOuter = new THREE.MeshBasicMaterial({
      color: col, transparent:true, opacity:0.15,
      depthWrite:false, side: THREE.FrontSide,
    });
    group.add(new THREE.Mesh(geoOuter, matOuter));
    zoneMats.push({ mat:matOuter, base:0.15, isOuter:true });

    // Solid inner patch
    const geoInner = new THREE.SphereGeometry(1.005, 48, 48,
      lonR - z.r, z.r*2,
      Math.PI/2 - latR - z.r, z.r*2);
    const matInner = new THREE.MeshStandardMaterial({
      color: col, emissive: emCol, emissiveIntensity: 0.6,
      transparent:true, opacity:0.52,
      depthWrite:false, side: THREE.FrontSide,
      roughness:0.8, metalness:0,
    });
    const mesh = new THREE.Mesh(geoInner, matInner);
    mesh.userData = { type:z.type, name:z.name, desc:z.desc };
    group.add(mesh);
    zoneMats.push({ mat:matInner, base:0.52, isOuter:false });
  });
  return group;
}

/* ── Lat/lon grid ── */
function buildGrid() {
  const group = new THREE.Group();
  const mat   = new THREE.LineBasicMaterial({ color:0x4488aa, transparent:true, opacity:0.35 });
  // Parallels
  for (let lat=-80; lat<=80; lat+=20) {
    const pts=[], y=Math.sin(lat*Math.PI/180), r=Math.cos(lat*Math.PI/180)*1.008;
    for (let i=0;i<=72;i++) { const a=i/72*Math.PI*2; pts.push(new THREE.Vector3(Math.cos(a)*r,y,Math.sin(a)*r)); }
    group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), mat));
  }
  // Meridians
  for (let lon=0; lon<360; lon+=30) {
    const pts=[], lonR=lon*Math.PI/180;
    for (let i=0;i<=72;i++) { const phi=(i/72-0.5)*Math.PI; pts.push(new THREE.Vector3(Math.cos(phi)*Math.cos(lonR)*1.008,Math.sin(phi),Math.cos(phi)*Math.sin(lonR)*1.008)); }
    group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), mat));
  }
  return group;
}

/* ── Atmosphere glow ── */
function buildAtmosphere() {
  const geo = new THREE.SphereGeometry(1.08, 64, 64);
  const mat = new THREE.ShaderMaterial({
    uniforms: { c:{ value:0.4 }, p:{ value:4.5 }, glowColor:{ value:new THREE.Color(0x3355aa) }, viewVector:{ value:camera.position } },
    vertexShader:`
      uniform vec3 viewVector;
      uniform float c, p;
      varying float intensity;
      void main(){
        vec3 vNormal=normalize(normalMatrix*normal);
        vec3 vNormel=normalize(normalMatrix*viewVector);
        intensity=pow(c-dot(vNormal,vNormel),p);
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);
      }`,
    fragmentShader:`
      uniform vec3 glowColor;
      varying float intensity;
      void main(){
        vec3 glow=glowColor*intensity;
        gl_FragColor=vec4(glow,intensity*0.6);
      }`,
    side: THREE.BackSide, blending: THREE.AdditiveBlending,
    transparent:true, depthWrite:false,
  });
  return new THREE.Mesh(geo, mat);
}

/* ── Outer corona halo ── */
function buildCorona() {
  const geo = new THREE.SphereGeometry(1.25, 32, 32);
  const mat = new THREE.MeshBasicMaterial({
    color: 0x112244, transparent:true, opacity:0.08,
    side:THREE.BackSide, depthWrite:false, blending:THREE.AdditiveBlending,
  });
  return new THREE.Mesh(geo, mat);
}

/* ── Lens flare / sparkle particles ── */
function buildLensParticles() {
  const group = new THREE.Group();
  const R = rng(99);
  const positions = [];
  for (let i=0;i<400;i++) {
    const th=R()*Math.PI*2, ph=Math.acos(2*R()-1), r=1.5+R()*0.5;
    positions.push(Math.sin(ph)*Math.cos(th)*r, Math.cos(ph)*r, Math.sin(ph)*Math.sin(th)*r);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions,3));
  const mat = new THREE.PointsMaterial({ color:0xaabbff, size:0.018, transparent:true, opacity:0.25, blending:THREE.AdditiveBlending, depthWrite:false });
  group.add(new THREE.Points(geo, mat));
  return group;
}

/* ── Star field ── */
function buildStars() {
  const R=rng(3); const positions=[];
  for (let i=0;i<3000;i++) {
    const th=R()*Math.PI*2, ph=Math.acos(2*R()-1), r=55+R()*30;
    positions.push(Math.sin(ph)*Math.cos(th)*r, Math.cos(ph)*r, Math.sin(ph)*Math.sin(th)*r);
  }
  const geo=new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions,3));
  // Colour variety
  const colors=[];
  const palette=[0xffffff,0xffe8d0,0xd0e8ff,0xffd0d0,0xd0ffd0];
  const R2=rng(5);
  for (let i=0;i<3000;i++) { const c=new THREE.Color(palette[Math.floor(R2()*palette.length)]); colors.push(c.r,c.g,c.b); }
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors,3));
  return new THREE.Points(geo, new THREE.PointsMaterial({ size:0.22, vertexColors:true, transparent:true, opacity:0.85 }));
}

/* ── Animate ── */
function animate() {
  raf = requestAnimationFrame(animate);
  const t = clock.getElapsedTime();

  if (autoRotate) { rotY += 0.004; }

  moonMesh.rotation.x = rotX;
  moonMesh.rotation.y = rotY;

  // Pulse zone glow
  const pulse = 0.5 + 0.5 * Math.sin(t * 1.8);
  zoneMats.forEach(({ mat, base, isOuter }) => {
    if (isOuter) mat.opacity = base * (0.5 + 0.5 * pulse);
    else if (mat.emissiveIntensity !== undefined) {
      mat.emissiveIntensity = 0.4 + 0.4 * pulse;
    }
  });

  // Slow atmosphere shimmer
  if (atmoMesh && atmoMesh.material.uniforms) {
    atmoMesh.material.uniforms.viewVector.value = camera.position;
    atmoMesh.material.uniforms.c.value = 0.38 + 0.04 * Math.sin(t * 0.7);
  }

  // Gentle lens particle spin
  if (glowGroup) { glowGroup.rotation.y = t * 0.05; }

  camera.position.z = zoom;
  renderer.render(scene, camera);
}

/* ── Mouse / touch ── */
function onDown(e) { isDragging=true; prevMouse={x:e.clientX,y:e.clientY}; }
function onTouchStart(e) { isDragging=true; prevMouse={x:e.touches[0].clientX,y:e.touches[0].clientY}; }

function onMove(e) {
  if (isDragging) {
    const dx=(e.clientX-prevMouse.x)*0.005, dy=(e.clientY-prevMouse.y)*0.005;
    rotY+=dx; rotX=Math.max(-1.5,Math.min(1.5,rotX+dy));
    prevMouse={x:e.clientX,y:e.clientY};
  }
  doRaycast(e.clientX, e.clientY);
}
function onTouchMove(e) {
  if (!isDragging) return;
  const dx=(e.touches[0].clientX-prevMouse.x)*0.005, dy=(e.touches[0].clientY-prevMouse.y)*0.005;
  rotY+=dx; rotX=Math.max(-1.5,Math.min(1.5,rotX+dy));
  prevMouse={x:e.touches[0].clientX,y:e.touches[0].clientY};
}
function onWheel(e) { zoom=Math.max(1.4,Math.min(6,zoom+e.deltaY*0.003)); }
function onResize() {
  const c=document.getElementById('moon-globe-canvas');
  const w=c.parentElement.clientWidth||900, h=c.parentElement.clientHeight||680;
  camera.aspect=w/h; camera.updateProjectionMatrix(); renderer.setSize(w,h);
}

/* ── Tooltip raycasting ── */
const raycaster = new THREE.Raycaster();
function doRaycast(cx, cy) {
  if (!zoneGroup || !showZones) { hideTip(); return; }
  const canvas=document.getElementById('moon-globe-canvas');
  const rect=canvas.getBoundingClientRect();
  const mx=((cx-rect.left)/rect.width)*2-1;
  const my=-((cy-rect.top)/rect.height)*2+1;
  raycaster.setFromCamera(new THREE.Vector2(mx,my), camera);
  // Only hit solid zone meshes (every other child)
  const targets = zoneGroup.children.filter(c=>c.userData&&c.userData.name);
  const hits = raycaster.intersectObjects(targets);
  const tip = document.getElementById('mg-tooltip');
  if (hits.length) {
    const ud = hits[0].object.userData;
    document.getElementById('tt-zone-label').textContent = ud.name;
    document.getElementById('tt-zone-label').className   = 'tt-zone '+ud.type;
    document.getElementById('tt-zone-info').textContent  = ud.desc;
    tip.style.display='block';
    tip.style.left=(cx-rect.left+16)+'px';
    tip.style.top=(cy-rect.top-14)+'px';
    // Lat/lon
    const pt=hits[0].point.clone(); moonMesh.worldToLocal(pt);
    const lat=(Math.asin(Math.max(-1,Math.min(1,pt.y)))*180/Math.PI).toFixed(2);
    const lon=(Math.atan2(pt.z,pt.x)*180/Math.PI).toFixed(2);
    document.getElementById('mg-coord-display').textContent=`LAT: ${lat}° · LON: ${lon}°`;
  } else {
    hideTip();
  }
}
function hideTip() {
  const tip=document.getElementById('mg-tooltip');
  if (tip) tip.style.display='none';
}

/* ── Public API (called from HTML onclick) ── */
window.openMoonGlobe = function() {
  document.getElementById('moon-globe-overlay').classList.add('active');
  if (!renderer) { setTimeout(mgInit, 50); }
  else if (!raf)  { animate(); }
};
window.closeMoonGlobe = function() {
  document.getElementById('moon-globe-overlay').classList.remove('active');
  if (raf) { cancelAnimationFrame(raf); raf=null; }
};
window.mgToggleZones = function(btn) {
  showZones=!showZones; zoneGroup.visible=showZones;
  btn.classList.toggle('active',showZones);
};
window.mgToggleGrid = function(btn) {
  showGrid=!showGrid; gridGroup.visible=showGrid;
  btn.classList.toggle('active',showGrid);
};
window.mgToggleAuto = function(btn) {
  autoRotate=!autoRotate;
  btn.textContent=autoRotate?'⏸ Auto-Rotate':'▶ Auto-Rotate';
  btn.classList.toggle('active',autoRotate);
};
window.mgFocusSouthPole = function() {
  rotX=-1.1; rotY=0;
};
window.mgResetView = function() {
  rotX=-0.3; rotY=0.4; zoom=2.6;
};
