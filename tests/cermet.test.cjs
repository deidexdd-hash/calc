// Run with: node --test tests/cermet.test.cjs
// Executes the actual inline calculator logic without external dependencies.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function loadCalculator(){
  class ClassList {
    constructor(){ this.names = new Set(); }
    toggle(name, force){
      const add = force === undefined ? !this.names.has(name) : !!force;
      if(add) this.names.add(name); else this.names.delete(name);
      return add;
    }
    add(...names){ names.forEach(n => this.names.add(n)); }
    remove(...names){ names.forEach(n => this.names.delete(n)); }
    contains(name){ return this.names.has(name); }
  }
  class Element {
    constructor(id){ this.id=id; this._value=''; this.children=[]; this.classList=new ClassList(); this.style={}; this.textContent=''; this.disabled=false; }
    set value(v){
      const str=String(v);
      this._value = this.children.length && !this.children.some(c => c.value === str) ? '' : str;
    }
    get value(){ return this._value; }
    replaceChildren(...children){ this.children=children; this._value=children[0]?.value || ''; }
    add(child){ this.children.push(child); }
    setAttribute(){}
    querySelector(){ return new Element('child'); }
  }
  class Option { constructor(text,value){ this.text=text; this.value=String(value); } }
  const elements = new Map();
  const get = id => { if(!elements.has(id)) elements.set(id,new Element(id)); return elements.get(id); };
  const tabEls = ['bimetal','carbide','circular','hss'].map(m => {
    const el = new Element('tab-'+m); el.dataset = {mode: m}; return el;
  });
  const document = {
    getElementById:get,
    addEventListener(){},
    querySelectorAll: sel => sel === '.tab' ? tabEls : [],
    documentElement:{classList:new ClassList()}
  };
  const matchMedia = () => ({matches:false});
  const ctx=vm.createContext({document,window:{matchMedia,addEventListener(){}},navigator:{maxTouchPoints:0},
    matchMedia,location:{protocol:'file:'},Option,console,setTimeout,clearTimeout});
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const script=html.match(/<script>([\s\S]*?)<\/script>/)[1];
  vm.runInContext(script,ctx,{filename:'index.html'});
  const api=vm.runInContext('({app, materialList, calcBand, calcDisk, diskGroupFor, allPitches, Z_PER_METER, formatTime, pluralMarks})',ctx);
  const app=api.app;
  app.mode='circular'; app.isPipe=false;
  app.render = d => { app.lastRendered=d; };
  app.showEmpty = msg => { app._last=null; app.emptyMessage=msg; };
  get('sizeInput').value='100'; get('wallInput').value='10'; get('bladeDiaInput').value='350';
  get('zManualInput').value=''; get('rpmManualInput').value=''; get('corrRange').value='0';
  get('corrTarget').value='both';
  function select(name){
    const mat=api.materialList.find(m => m.name === name);
    assert.ok(mat, `Material ${name} is absent`);
    app.selectedMat=mat;
    app.calculate();
    return app._last;
  }
  return {...api, get, select};
}

test('material list stays at clean 590 base grades without Excel CERMET entries', () => {
  const c = loadCalculator();
  assert.equal(c.materialList.length, 590);
  assert.ok(!c.materialList.some(m => /CERMET/i.test(m.group)));
  assert.equal(c.pluralMarks(590), 'марок');
  assert.equal(c.pluralMarks(591), 'марка');
  assert.equal(c.pluralMarks(592), 'марки');
});

test('TCT / CERMET merged mode calculates immediately for steel, aluminum and stainless grades', () => {
  const c = loadCalculator();
  const d45 = c.select('45');
  assert.equal(d45.series, 'TCT / CERMET');
  assert.equal(d45.vc, 110);
  assert.equal(d45.fz, 0.065);
  assert.equal(d45.toolParamVal, 40);
  assert.equal(d45.rpm, 100);
  assert.equal(d45.vf, 260);

  const d16 = c.select('Д16');
  assert.equal(d16.series, 'TCT / CERMET');
  assert.equal(d16.vc, 700);
  assert.equal(d16.fz, 0.1);
  assert.equal(d16.vf, 2548);

  const d304 = c.select('AISI 304');
  assert.equal(d304.series, 'TCT / CERMET');
  assert.equal(d304.vc, 48);
  assert.equal(d304.fz, 0.045);

  const d20x13 = c.select('20Х13');
  assert.equal(d20x13.vc, 65);
  assert.equal(d20x13.fz, 0.042);
});

test('individual corrections (both/fz/vc) work on both TCT and HSS disk saws, including fixed RPM', () => {
  const c = loadCalculator();
  c.get('corrRange').value = '20';
  for (const [target, vc, fz, vf] of [['fz', 110, 0.078, 312], ['vc', 132, 0.065, 312], ['both', 132, 0.078, 374.4]]){
    c.get('corrTarget').value = target;
    const d = c.select('45');
    assert.equal(d.vc, vc);
    assert.equal(d.fz, fz);
    assert.equal(d.vf, vf);
    assert.equal(c.app.snapshot().corrTarget, target);
  }

  c.get('corrTarget').value = 'vc';
  c.get('rpmManualInput').value = '100';
  const fixedRpm = c.select('45');
  assert.equal(fixedRpm.rpm, 100);
  assert.equal(fixedRpm.vc, 109.96);
  assert.equal(fixedRpm.vf, 260);
  assert.match(fixedRpm.correctionInfo, /Vf \+0%.*фиксированные обороты/);

  c.get('rpmManualInput').value = '';
  c.app.mode = 'hss';
  c.app.isPipe = true;
  c.get('corrRange').value = '10';
  c.get('corrTarget').value = 'fz';
  const hssThick = c.select('45');
  assert.equal(hssThick.vc, 65);
  assert.equal(hssThick.fz, 0.055);
  assert.equal(hssThick.vf, 181.72);

  c.get('corrTarget').value = 'vc';
  c.app.calculate();
  assert.equal(c.app._last.vc, 71.5);
  assert.equal(c.app._last.fz, 0.05);

  c.get('wallInput').value = '3';
  c.get('corrTarget').value = 'fz';
  c.app.calculate();
  assert.equal(c.app._last.vc, 65);
  assert.equal(c.app._last.fz, 0.055);
});

test('applyModeUI toggles corrTargetCard for disk modes only and migrates saved cermet snapshots', () => {
  const c = loadCalculator();
  c.app.setMode('bimetal');
  assert.ok(c.get('corrTargetCard').classList.contains('hidden'));
  c.app.setMode('circular');
  assert.ok(!c.get('corrTargetCard').classList.contains('hidden'));
  c.app.setMode('hss');
  assert.ok(!c.get('corrTargetCard').classList.contains('hidden'));
  c.app.setMode('carbide');
  assert.ok(c.get('corrTargetCard').classList.contains('hidden'));

  c.app.applySnapshot({mode: 'cermet', mat: '45', size: '100', dia: '350'});
  assert.equal(c.app.mode, 'circular');
});

test('band saw calculates accurately for large sections, 0.75/1.25 TPI, PROCUT custom pitch, and corrections', () => {
  const c = loadCalculator();
  c.app.mode = 'bimetal';
  c.app.isPipe = false;
  c.get('sizeInput').value = '600';
  const d16 = c.select('Д16');
  assert.equal(d16.series, 'AA');
  assert.equal(d16.toolParamVal, '1.0/1.5');
  assert.equal(d16.vc, 91);
  assert.equal(d16.vf, 49);
  assert.equal(Number(d16.fz).toFixed(4), '0.0110');

  // Verify 0.75/1.25 pitch TPI = 1.0 and Z_PER_METER = 39
  const p075 = c.allPitches.find(p => p.label === '0.75/1.25');
  assert.equal(p075.tpi, 1.0);
  assert.equal(p075.zMetr, 39);
  const res075 = c.calcBand({
    mat: c.materialList.find(m => m.name === 'Д16'),
    sawType: 'bimetal', isPipe: false, size: 1000, wall: 0,
    customPitch: '0.75/1.25', corrPercent: 0
  });
  assert.ok(Math.abs(res075.teethInCut - 1000 / 25.4) < 1e-6);

  // PROCUT-only pitch entered manually on solid stock reports PROCUT warning
  const procutSolid = c.calcBand({
    mat: c.materialList.find(m => m.name === '45'),
    sawType: 'bimetal', isPipe: false, size: 40, wall: 0,
    customPitch: '5/7', corrPercent: 10
  });
  assert.equal(procutSolid.series, '—');
  assert.ok(procutSolid.alerts.some(a => /только в серии PROCUT/.test(a.text)));
  assert.ok(procutSolid.alerts.some(a => /Коррекция \+10%/.test(a.text)));
});

test('input validity, time carry and unsupported wall thickness', () => {
  const c = loadCalculator();
  for(const bad of ['40,4','40x']){
    c.get('zManualInput').value=bad; assert.equal(c.select('45'),null); assert.match(c.app.emptyMessage,/целое/);
  }
  assert.equal(c.formatTime(59.6/60),'1:00');
  assert.equal(c.calcDisk('circular','Углеродистая',71,true,3,315,0,{}).error,true);
});
